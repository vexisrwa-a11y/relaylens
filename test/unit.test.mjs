// 单元测试：编码器、SSE 解析、型号识别、指纹算法、评分、封印、内网防护、参数校验、报告转义。
//   node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Canvas } from '../server/media/canvas.mjs';
import { encodePNG, encodeAPNG } from '../server/media/png.mjs';
import { encodeJPEG } from '../server/media/jpeg.mjs';
import { encodeGIF } from '../server/media/gif.mjs';
import { encodeWebP, encodeAnimatedWebP } from '../server/media/webp.mjs';
import { encodePDF } from '../server/media/pdf.mjs';
import { imageInfo } from '../server/media/inspect.mjs';
import { SSEParser } from '../server/upstream/sse.mjs';
import { resolveFamily, sameModel, normalizeModelName } from '../server/engine/families.mjs';
import { loadBank, orderedBlockFeature, robustScoreNumbers, parseNumbers, fingerprintState, claimedProbability, bankModelOf, INCONCLUSIVE_FLOOR } from '../server/lib/fingerprint.mjs';
import { buildScore, applyControl } from '../server/engine/scoring.mjs';
import { loadSecret, sealReport, verifySeal } from '../server/engine/seal.mjs';
import { isPrivateAddress, assertSafeUrl } from '../server/upstream/http.mjs';
import { analyzeBaseUrl } from '../server/upstream/endpoints.mjs';
import { hashToken, tokenMatches } from '../server/store.mjs';
import { parseJobInput } from '../server/jobs.mjs';
import { inspectSignature, tamperSignature } from '../server/lib/signature.mjs';
import { hasSyntheticMarker, crossProbeSignals } from '../server/engine/anticheat.mjs';
import { clientIp, ipKey } from '../server/web/http.mjs';
import { renderReport } from '../web/assets/report-view.mjs';
import { html, raw } from '../web/assets/util.mjs';

const frame = (color) => {
  const c = new Canvas(64, 48, [255, 255, 255]);
  c.fillRect(8, 8, 30, 20, color);
  return c;
};

test('图片编码器：格式、尺寸、帧数都能被解析出来', () => {
  const c = frame([200, 30, 30]);
  assert.deepEqual(imageInfo(encodePNG(c)), { format: 'png', width: 64, height: 48, frames: 1, animated: false });
  const jpg = imageInfo(encodeJPEG(c, 80));
  assert.equal(jpg.format, 'jpeg');
  assert.deepEqual([jpg.width, jpg.height], [64, 48]);
  const frames = [frame([200, 30, 30]), frame([30, 200, 30]), frame([30, 30, 200])];
  const gif = imageInfo(encodeGIF(frames));
  assert.deepEqual([gif.format, gif.frames, gif.animated], ['gif', 3, true]);
  assert.equal(imageInfo(encodeGIF([frames[0]])).animated, false);
  const apng = imageInfo(encodeAPNG(frames));
  assert.deepEqual([apng.format, apng.frames, apng.animated], ['apng', 3, true]);
  const webp = imageInfo(encodeWebP(c));
  assert.deepEqual([webp.format, webp.width, webp.height, webp.animated], ['webp', 64, 48, false]);
  const awebp = imageInfo(encodeAnimatedWebP(frames));
  assert.deepEqual([awebp.format, awebp.frames, awebp.animated], ['webp', 3, true]);
});

test('PDF：文件头、页数', () => {
  const pdf = encodePDF([[{ text: 'page one', size: 20 }], [{ text: 'page two', size: 20 }]]).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.'));
  assert.ok(pdf.trimEnd().endsWith('%%EOF'));
  assert.match(pdf, /\/Count 2\b/);
});

test('SSE 解析：跨块拆分、CRLF、注释、多行 data、末尾无空行', () => {
  const p = new SSEParser();
  const text = ': ping\r\nevent: a\r\ndata: {"x":1}\r\n\r\ndata: line1\ndata: line2\n\nevent: last\ndata: {"y":2}';
  const bytes = Buffer.from(text);
  // 每 3 个字节喂一次，模拟任意的网络分块
  for (let i = 0; i < bytes.length; i += 3) p.feed(bytes.subarray(i, i + 3), i);
  p.end(999);
  assert.equal(p.comments, 1);
  assert.equal(p.events.length, 3);
  assert.deepEqual([p.events[0].event, p.events[0].json], ['a', { x: 1 }]);
  assert.equal(p.events[1].data, 'line1\nline2');
  assert.deepEqual([p.events[2].event, p.events[2].json], ['last', { y: 2 }]);
});

test('SSE 解析：多字节字符被拆在两个数据块之间不会变成乱码', () => {
  const p = new SSEParser();
  const bytes = Buffer.from('data: {"t":"中文👩‍👩‍👧"}\n\n');
  for (let i = 0; i < bytes.length; i++) p.feed(bytes.subarray(i, i + 1), i);
  assert.equal(p.events[0].json.t, '中文👩‍👩‍👧');
});

test('型号识别：厂商、原生协议、写法归一', () => {
  const a = resolveFamily('claude-opus-5-5');
  assert.deepEqual([a.vendor, a.nativeProtocol, a.known], ['anthropic', 'anthropic', true]);
  assert.equal(resolveFamily('gpt-5.5').vendor, 'openai');
  assert.equal(resolveFamily('gemini-3.5-flash').nativeProtocol, 'gemini');
  assert.equal(resolveFamily('deepseek-v4-flash').vendor, 'deepseek');
  assert.equal(resolveFamily('some-unknown-model').known, false);
  assert.equal(normalizeModelName('Claude-Opus-5.5-20261101'), normalizeModelName('claude-opus-5-5'));
  assert.equal(sameModel('claude-opus-5-5', 'claude-opus-5-5-20261101').same, true);
  assert.equal(sameModel('claude-opus-5-5', 'claude-sonnet-4-6').same, false);
  assert.equal(sameModel('claude-opus-5-5', 'gpt-4o').sameVendor, false);
});

test('数字指纹：与参考实现的结果逐位一致', () => {
  const bank = loadBank();
  assert.ok(bank, '指纹库应当随项目分发');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/fingerprint-oracle.json', import.meta.url), 'utf8'));
  for (const c of fixture.cases) {
    const feature = orderedBlockFeature(c.numbers);
    const scores = robustScoreNumbers(c.numbers, bank);
    assert.equal(feature.length, c.feature.length);
    for (let i = 0; i < feature.length; i++) assert.ok(Math.abs(feature[i] - c.feature[i]) < 1e-9);
    for (let i = 0; i < scores.length; i++) assert.ok(Math.abs(scores[i] - c.scores[i]) < 1e-9);
  }
  assert.deepEqual(parseNumbers('here: 12, 300, 7 and then text 5'), [12, 300, 7]);
});

const probe = (id, group, status, extra = {}) => ({ id, group, title: id, weight: 2, severity: 'hard', status, summary: '', score: null, ...extra });

test('评分：全部通过是 100 分；未完成只降覆盖率不扣分', () => {
  const ok = buildScore([probe('a', 'identity', 'pass'), probe('b', 'vision', 'pass')]);
  assert.deepEqual([ok.score.total, ok.score.grade, ok.verdict.level], [100, 'S', 'trusted']);
  const withError = buildScore([probe('a', 'identity', 'pass'), probe('b', 'identity', 'error'), probe('c', 'vision', 'info')]);
  assert.equal(withError.score.total, 100);
  assert.equal(withError.score.coverage, 50);
  assert.equal(withError.verdict.level, 'unknown');
});

test('评分：确凿证据封顶，疑点越多上限越低', () => {
  const many = [...Array.from({ length: 30 }, (_, i) => probe(`p${i}`, 'capability', 'pass')), ...Array.from({ length: 10 }, (_, i) => probe(`i${i}`, 'identity', 'pass'))];
  const one = buildScore([...many, probe('x', 'identity', 'fail', { critical: true, finding: { tone: 'bad', text: '换模型' } })]);
  assert.deepEqual([one.score.total, one.verdict.level], [59, 'risky']);
  assert.ok(one.score.capped);
  const two = buildScore([...many, probe('x', 'identity', 'fail', { critical: true, finding: { tone: 'bad', text: '换模型' } }), probe('y', 'vision', 'fail', { critical: true, finding: { tone: 'bad', text: '假识图' } })]);
  assert.equal(two.score.total, 39);
  const warn = buildScore([...many, probe('w', 'capability', 'warn', { finding: { tone: 'warn', text: '小疑点' } })]);
  assert.deepEqual([warn.score.total, warn.verdict.level], [94, 'caution']);
  // 同一条证据被两个探针各报一次，只算一次
  const dup = buildScore([...many, probe('x', 'identity', 'fail', { critical: true, finding: { tone: 'bad', text: '同一件事' } }), probe('y', 'billing', 'fail', { critical: true, finding: { tone: 'bad', text: '同一件事' } })]);
  assert.equal(dup.findings.filter((f) => f.critical).length, 1);
  assert.equal(dup.score.total, 59);
});

test('评分：检测没能进行时结论是 failed，没有分数', () => {
  const r = buildScore([], [], { failed: '密钥无效' });
  assert.deepEqual([r.verdict.level, r.score.total, r.verdict.headline], ['failed', null, '密钥无效']);
});

test('对照组：官方接口同样没通过的项目被豁免', () => {
  const target = [probe('a', 'identity', 'fail', { score: 0.2 }), probe('b', 'vision', 'fail', { score: 0 })];
  const control = [probe('a', 'identity', 'fail', { score: 0.2 }), probe('b', 'vision', 'pass', { score: 1 })];
  const cmp = applyControl(target, control);
  assert.equal(target[0].excused, true);
  assert.equal(target[1].excused, undefined);
  assert.equal(cmp.worse, 1);
  const scored = buildScore(target);
  assert.equal(scored.dimensions.find((d) => d.id === 'identity').score, null);
});

test('封印：原样可验，改分即失效', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rl-seal-'));
  try {
    const key = loadSecret(dir);
    const report = { id: 'abc', version: '1', scoringVersion: 'v', createdAt: 'now', suite: 'quick', target: { host: 'h', model: 'm', protocol: 'anthropic' }, status: 'done', verdict: { level: 'trusted' }, score: { total: 100, raw: 100, coverage: 100 }, dimensions: [{ id: 'identity', score: 100 }], probes: [{ id: 'a', status: 'pass', score: 1 }], findings: [] };
    report.seal = sealReport(report, key);
    assert.equal(verifySeal(report, key).valid, true);
    assert.equal(verifySeal({ ...report, score: { ...report.score, total: 99 } }, key).valid, false);
    assert.equal(verifySeal({ ...report, probes: [{ id: 'a', status: 'fail', score: 0 }] }, key).valid, false);
    assert.equal(verifySeal({ ...report, seal: undefined }, key).valid, false);
    assert.equal(verifySeal({ ...report, seal: { mac: 'zz' } }, key).valid, false);
    // 同一个目录再读一次，拿到的是同一把密钥
    assert.ok(loadSecret(dir).equals(key));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('内网防护：内网、回环、保留地址和云元数据地址都被拦截', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', 'not-an-ip']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
  for (const url of ['http://127.0.0.1:3000/v1', 'http://localhost/v1', 'http://[::1]/v1', 'http://169.254.169.254/latest', 'ftp://example.com', 'https://user:pw@example.com/v1', 'http://foo.internal/v1', 'javascript:alert(1)']) assert.throws(() => assertSafeUrl(url), url);
  assert.equal(assertSafeUrl('https://api.example.com/v1').hostname, 'api.example.com');
  assert.equal(assertSafeUrl('http://127.0.0.1:3000/v1', { allowPrivate: true }).port, '3000');
});

test('接口地址解析：各种写法归一到同一个根地址', () => {
  assert.equal(analyzeBaseUrl('https://relay.example/v1/chat/completions').base, 'https://relay.example/v1');
  assert.equal(analyzeBaseUrl('relay.example').base, 'https://relay.example');
  assert.equal(analyzeBaseUrl('https://relay.example/v1/messages').hint, 'anthropic');
  assert.throws(() => analyzeBaseUrl(''));
});

test('任务参数校验', () => {
  const opt = { allowPrivate: false, demoPersonas: { honest: 'x' } };
  const good = parseJobInput({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-abc', model: 'claude-opus-5-5' }, opt);
  assert.deepEqual([good.suite, good.protocol, good.publish, good.groups], ['standard', 'auto', false, null]);
  const bad = [
    { apiKey: 'k', model: 'm' },
    { baseUrl: 'http://127.0.0.1:8080', apiKey: 'k', model: 'm' },
    { baseUrl: 'https://a.example', apiKey: 'has space', model: 'm' },
    { baseUrl: 'https://a.example', apiKey: 'k', model: 'bad\nmodel' },
    { baseUrl: 'https://a.example', apiKey: 'k', model: 'm', suite: 'huge' },
    { baseUrl: 'https://a.example', apiKey: 'k', model: 'm', protocol: 'smtp' },
    { baseUrl: 'https://a.example', apiKey: 'k', model: 'm', groups: ['nope'] },
    { baseUrl: 'https://a.example', apiKey: 'k', model: 'm', control: { baseUrl: 'http://10.0.0.1', apiKey: 'k' } },
    { demo: 'no-such-persona' },
    { baseUrl: 'https://a.example', apiKey: 'k'.repeat(600), model: 'm' },
  ];
  for (const b of bad) assert.throws(() => parseJobInput(b, opt), (e) => e.status === 400, JSON.stringify(b).slice(0, 80));
  const demo = parseJobInput({ demo: 'honest', suite: 'quick', publish: true }, opt);
  assert.deepEqual([demo.demo, demo.publish, demo.apiKey], ['honest', false, undefined]);
});

test('所有者令牌', () => {
  assert.equal(tokenMatches('tok', hashToken('tok')), true);
  assert.equal(tokenMatches('other', hashToken('tok')), false);
  assert.equal(tokenMatches(undefined, hashToken('tok')), false);
});

test('客户端 IP：代理头要配置后才信任；IPv6 按 /64 归并成一个限流键', () => {
  const req = (headers, peer = '10.0.0.9') => ({ headers, socket: { remoteAddress: peer } });
  const spoof = { 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': '8.8.8.8', 'x-forwarded-for': '6.6.6.6, 7.7.7.7' };
  assert.equal(clientIp(req(spoof), false), '10.0.0.9');
  assert.equal(clientIp(req(spoof), 'proxy'), '9.9.9.9');
  assert.equal(clientIp(req(spoof), 'cloudflare'), '8.8.8.8');
  assert.equal(clientIp(req({ 'x-forwarded-for': '6.6.6.6, 7.7.7.7' }), 'proxy'), '7.7.7.7');
  assert.equal(clientIp(req({ 'x-real-ip': '999.1.1.1' }), 'proxy'), '10.0.0.9');
  assert.equal(clientIp(req({}, '::ffff:1.2.3.4'), false), '1.2.3.4');
  for (const [ip, key] of [['1.2.3.4', '1.2.3.4'], ['::ffff:1.2.3.4', '1.2.3.4'], ['::ffff:102:304', '1.2.3.4'], ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'], ['2001:db8:1:2::9', '2001:db8:1:2::/64'], ['2001:db8::1', '2001:db8:0:0::/64'], ['fe80::1%eth0', 'fe80:0:0:0::/64'], ['unknown', 'unknown']]) assert.equal(ipKey(ip), key, ip);
});

test('思维链签名：识别伪造标记，篡改只改一个字符', () => {
  assert.equal(inspectSignature('thinking_local_abcdef0123456789').forged, true);
  const sig = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 73 + 11) % 256)).toString('base64');
  assert.equal(inspectSignature(sig).forged, false);
  const t = tamperSignature(sig);
  assert.equal(t.length, sig.length);
  assert.equal([...t].filter((ch, i) => ch !== sig[i]).length, 1);
});

test('思维链签名：解析 protobuf ch.f21 时间戳，区分现签 / 历史签 / v4 伪造信封', () => {
  const varint = (n) => {
    const out = [];
    let x = n;
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x) b |= 128;
      out.push(b);
    } while (x);
    return Buffer.from(out);
  };
  const fv = (num, n) => Buffer.concat([varint(num * 8), varint(n)]);
  const fb = (num, b) => Buffer.concat([varint(num * 8 + 2), varint(b.length), b]);
  const build = (version, ts, channelTs = true) => {
    const channel = Buffer.concat([fv(2, 1), channelTs ? fv(21, ts) : Buffer.alloc(0), fb(5, Buffer.alloc(64, 7)), fb(11, Buffer.alloc(16, 9))]);
    const middle = Buffer.concat([fb(1, channel), fb(2, Buffer.alloc(12, 1)), fb(3, Buffer.alloc(12, 2)), fb(4, Buffer.alloc(48, 3)), fb(5, Buffer.alloc(200, 4))]);
    return Buffer.concat([fv(1, version), fb(2, middle)]).toString('base64');
  };
  const now = Math.floor(Date.now() / 1000);
  const stale = inspectSignature(build(2, now - 3600));
  assert.equal(stale.forged, false);
  assert.equal(stale.version, 2);
  assert.equal(stale.hasTimestamp, true);
  assert.equal(stale.stale, true);
  assert.equal(stale.fresh, false);
  assert.ok(stale.ageSeconds >= 3500 && stale.ageSeconds <= 3700, String(stale.ageSeconds));
  const fresh = inspectSignature(build(2, now - 10));
  assert.equal(fresh.hasTimestamp, true);
  assert.equal(fresh.fresh, true);
  assert.equal(fresh.stale, false);
  // 真实 v4 信封不内嵌明文时间戳；v4 + f21 是仿 protobuf 的伪造结构
  const forged = inspectSignature(build(4, now - 10));
  assert.equal(forged.forged, true);
  assert.match(forged.reason, /v4/);
  // 无时间戳的旧信封不因为缺 f21 被当成伪造
  const old = inspectSignature(build(2, now, false));
  assert.equal(old.forged, false);
  assert.equal(old.hasTimestamp, false);
});

test('反作弊：伪造标记只认被分隔符隔开的一整段，随机 ID 里碰巧拼出的片段不算', () => {
  for (const id of ['msg_local_abc123', 'chatcmpl-mock-1', 'fake.123', 'toolu_replay_x9', 'MOCK-123', 'resp:dummy', 'local-0001']) assert.equal(hasSyntheticMarker(id), true, id);
  for (const id of ['msg_01MOckR4Cs7O8l8G6hk15T03', 'msg_01fakeXyz8l8G6hk15T03aa', 'chatcmpl-AbCmockDeF123', 'msg_bdrk_01XFDUDYJgAACzvnptvVoYEL', 'toolu_01A09q90qw90lq917835lq9', 'a1b2-Mock_c3', '', null, undefined]) assert.equal(hasSyntheticMarker(id), false, String(id));
  // 固定种子的随机 ID：base62（Anthropic / OpenAI 风格）和 base64url（Gemini 风格）各 10 万个，一个都不能误报
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let seed = 20261207;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const mk = (alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
  let hits = 0;
  for (let i = 0; i < 100_000; i++) hits += hasSyntheticMarker(`msg_01${mk(A, 22)}`) + hasSyntheticMarker(mk(`${A}-_`, 22));
  assert.equal(hits, 0);
  const call = (extra) => ({ ok: true, usagePresent: true, input: 10, output: 10, textLen: 20, ms: 900, probe: 'p', toolIds: [], ...extra });
  assert.deepEqual(crossProbeSignals([call({ id: 'msg_01MOckR4Cs7O8l8G6hk15T03' }), call({ id: 'msg_01fAkEr4Cs7O8l8G6hk15T03' })]), []);
  assert.deepEqual(crossProbeSignals([call({ id: 'msg_local_1' }), call({ id: 'msg_01abc', toolIds: ['toolu_mock_2'] })]).map((x) => x.code), ['synthetic_id']);
  assert.deepEqual(crossProbeSignals([call({ id: 'same' }), call({ id: 'same' })]).map((x) => x.code), ['duplicate_response_id']);
  assert.deepEqual(crossProbeSignals([call({ id: 'a', input: 0, output: 0 }), call({ id: 'b', input: 0, output: 0 })]).map((x) => x.code), ['zero_token_replay']);
  assert.deepEqual(crossProbeSignals([call({ id: 'a', textLen: 900, ms: 40 }), call({ id: 'b', textLen: 700, ms: 90 })]).map((x) => x.code), ['impossible_speed']);
});

test('报告渲染：网关和模型返回的内容一律转义', () => {
  const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const report = {
    id: 'a'.repeat(24), version: '0', scoringVersion: 'v', createdAt: '2026-12-07T00:00:00Z', suite: 'quick', seed: 1, durationMs: 1000, status: 'done',
    target: { host: evil, baseUrl: `https://x/${evil}`, model: evil, protocolLabel: evil, family: { known: false } },
    control: null, failure: null, comparison: null, signals: [],
    score: { total: 50, raw: 50, grade: 'D', coverage: 100, capped: null },
    verdict: { level: 'risky', label: '高风险', tone: 'bad', headline: evil },
    findings: [{ tone: 'bad', text: evil, probe: 'x.y', critical: true }],
    dimensions: [{ id: 'identity', title: '模型真实性', desc: evil, weight: 24, score: 50, coverage: 100, counts: { pass: 0, warn: 0, fail: 1, info: 0, skip: 0, error: 0 }, probes: ['x.y'] }],
    probes: [{ id: 'x.y', group: 'identity', title: evil, desc: evil, weight: 1, severity: 'hard', status: 'fail', score: 0, summary: evil, critical: true, expected: evil, observed: evil, kv: { [evil]: evil }, table: { head: [evil], rows: [[evil]] }, details: [evil], images: ['m'], requests: [{ label: evil, ok: false, status: 500, error: evil, text: evil, request: `{"a":"${'<'}/pre>${evil}"}`, path: evil, protocol: 'anthropic' }], omittedRequests: 0, tokens: { input: 1, output: 1 }, requestCount: 1, durationMs: 5, evidence: { title: evil, events: [{ t: 1, event: evil, data: evil }] } }],
    media: { m: { label: evil, mime: 'image/png', data: 'AAAA', sentBytes: 3, width: 1, height: 1, frames: 1, format: 'png', truth: evil } },
    usage: { requests: 1, retries: 0, inputTokens: 1, outputTokens: 1, rateLimited: 0, serverErrors: 0, timeouts: 0, netErrors: 0, byStatus: { 500: 1 } },
    performance: { latencyP50: 1, latencyP95: 1, ttftP50: null, samples: 1 },
    gateway: { signatures: [{ id: 'x', label: evil }], quirks: [{ protocol: 'anthropic', label: evil, trigger: evil }], authMode: evil, tls: null, remote: { address: evil, port: 1 } },
    seal: { alg: 'HMAC-SHA256', keyId: 'k', mac: 'm' },
  };
  const out = renderReport(report, { siteName: evil });
  assert.ok(!/<script/i.test(out), '不能出现未转义的 <script>');
  assert.ok(!/<img src=x/i.test(out), '不能出现未转义的 <img>');
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  // 不合规的图片数据（mime 不在白名单 / 不是 base64）不会被渲染成 <img>
  report.media.m = { ...report.media.m, mime: 'image/svg+xml' };
  assert.ok(!renderReport(report).includes('data:image/svg+xml'));
  report.media.m = { ...report.media.m, mime: 'image/png', data: '"><script>' };
  assert.ok(!/src="data:image\/png;base64,"/.test(renderReport(report)));
  // 模板本身：默认转义，raw() 才原样输出
  assert.equal(String(html`<p>${'<b>'}${raw('<i>')}${[html`<u>`, '<s>']}${null}${false}</p>`), '<p>&lt;b&gt;<i><u>&lt;s&gt;</p>');
});

test('数字指纹的结论：排第一的就是声称的型号时算一致；"不够明确"只在声称的型号还占着概率时成立', () => {
  const bank = loadBank();
  const own = bankModelOf('claude-opus-5-5', bank);
  const others = bank.models.filter((m) => m.family !== own.family).slice(0, 3);
  const sibling = bank.models.find((m) => m.family === own.family && m.id !== own.id && /sonnet/.test(m.id));
  const row = (m, prob) => ({ id: m.id, family: m.family, prob });
  // 别家三个模型合计 0.6，"概率之和最大的家族"是别家 —— 但排第一的仍是声称的型号：一致
  const split = { results: [row(own, 0.4), ...others.map((m) => row(m, 0.2))], topModel: own.id, topProb: 0.4, family: others[0].family };
  assert.equal(fingerprintState('claude-opus-5-5', split, bank), 'match');
  assert.equal(claimedProbability('claude-opus-5-5', split, bank), 0.4);
  // 排第一的是别家的模型：不符。声称的型号还占多少概率，决定它是"不够明确"还是"存疑"
  const leaning = { results: [row(others[0], 0.64), row(own, 0.2), row(others[1], 0.16)], topModel: others[0].id, topProb: 0.64, family: others[0].family };
  assert.equal(fingerprintState('claude-opus-5-5', leaning, bank), 'fake');
  assert.ok(claimedProbability('claude-opus-5-5', leaning, bank) >= INCONCLUSIVE_FLOOR);
  const excluded = { results: [row(others[0], 0.93), row(others[1], 0.06), row(own, 0.01)], topModel: others[0].id, topProb: 0.93, family: others[0].family };
  assert.ok(claimedProbability('claude-opus-5-5', excluded, bank) < INCONCLUSIVE_FLOOR);
  // 同家族、档位不同（opus ≠ sonnet）：不符；库里没有独立基线的型号按整个家族算概率
  const downshift = { results: [row(sibling, 0.9), row(own, 0.1)], topModel: sibling.id, topProb: 0.9, family: own.family };
  assert.equal(fingerprintState('claude-opus-5-5', downshift, bank), 'fake');
  assert.equal(bankModelOf('claude-opus-9-9', bank), null);
  assert.equal(Math.round(claimedProbability('claude-opus-9-9', downshift, bank) * 100), 100);
  assert.equal(claimedProbability('some-unknown-model', downshift, bank), 0);
});

test('数字指纹：同家族、不同型号在 99.9% 置信度下也判假；低于 99.9% 只标存疑', () => {
  const bank = loadBank();
  const own = bankModelOf('gpt-5.5', bank);
  assert.ok(own, 'gpt-5.5 应在基线库里');
  const sibling = bank.models.find((m) => m.family === own.family && m.id !== own.id && !/opus|sonnet|haiku/.test(m.id));
  assert.ok(sibling, '需要一个同家族、同档位的其它型号');
  const row = (m, prob) => ({ id: m.id, family: m.family, prob });
  const hi = { results: [row(sibling, 0.9995), row(own, 0.0005)], topModel: sibling.id, topProb: 0.9995, family: own.family };
  assert.equal(fingerprintState('gpt-5.5', hi, bank), 'fake', '99.9% 以上指向同家族另一个型号，按假处理（对齐 target 报告规则）');
  const lo = { results: [row(sibling, 0.99), row(own, 0.01)], topModel: sibling.id, topProb: 0.99, family: own.family };
  assert.equal(fingerprintState('gpt-5.5', lo, bank), 'suspicious', '置信度不足 99.9% 时只标存疑');
});


test('限流：窗口内数得准，按天算的桶过了一小时也不会被提前清掉', async (t) => {
  const { RateLimiter } = await import('../server/web/limits.mjs');
  const HOUR = 3_600_000;
  let now = Date.UTC(2026, 11, 8);
  t.mock.method(Date, 'now', () => now);
  const rl = new RateLimiter();
  try {
    for (let i = 0; i < 3; i++) assert.equal(rl.take('day', 'ip1', 3, 24 * HOUR).ok, true);
    assert.deepEqual(rl.take('day', 'ip1', 3, 24 * HOUR), { ok: false, retryAfterSec: 24 * 3600 });
    assert.equal(rl.take('day', 'ip2', 3, 24 * HOUR).ok, true, '不同的地址各算各的');
    assert.equal(rl.take('hour', 'ip1', 1, HOUR).ok, true);
    assert.equal(rl.peek('hour', 'ip1', 1, HOUR).ok, false, 'peek 只看不记');
    assert.equal(rl.peek('hour', 'ip9', 1, HOUR).ok, true);
    assert.equal(rl.hits.has('hour\nip9'), false);
    // 两小时后做一次清理：按小时算的桶清空了，按天算的还在
    now += 2 * HOUR;
    rl.sweep();
    assert.equal(rl.take('hour', 'ip1', 1, HOUR).ok, true);
    assert.deepEqual(rl.take('day', 'ip1', 3, 24 * HOUR), { ok: false, retryAfterSec: 22 * 3600 });
    // 满一天之后恢复，清理后不留空桶
    now += 22 * HOUR;
    assert.equal(rl.take('day', 'ip1', 3, 24 * HOUR).ok, true);
    now += 25 * HOUR;
    rl.sweep();
    assert.equal(rl.hits.size, 0);
  } finally {
    rl.stop();
  }
});
