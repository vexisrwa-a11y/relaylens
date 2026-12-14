// 全站报告与"给别人看的报告不带地址"的单元测试：哪些写法会被换掉、换完还能验真；哪些报告能公开；
// 公开列表里的一行有哪些字段；管理口令；报告的公开状态与管理员撤下；检测次数。
//   node --test test/public-feed.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { publicRow, publishBlock, isPartial, isOfficialHost, loadAdminKey, adminTokenOk } from '../server/public-feed.mjs';
import { hostNeedles, maskerOf, maskHosts, redactReport, HIDDEN, MASK } from '../server/redact.mjs';
import { sealReport, verifySeal } from '../server/engine/seal.mjs';
import { ReportStore, dayOf } from '../server/store.mjs';
import { selectProbes } from '../server/engine/runner.mjs';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'rl-pf-'));
const KEY = randomBytes(32);
const TOKEN = '0123456789abcdef0123456789';

/** 一份检测报告：目标是带端口的域名、路径里带令牌，对照组是另一台自建网关，网关信息里有远端 IP 和证书。 */
const sample = () => ({
  id: 'f'.repeat(24),
  version: 3,
  scoringVersion: 2,
  createdAt: '2026-12-12T08:00:00.000Z',
  suite: 'quick',
  status: 'done',
  target: { baseUrl: `https://api.relay-x.com:8443/t/${TOKEN}/v1`, host: 'api.relay-x.com:8443', secure: true, model: 'claude-opus-5-5', protocol: 'anthropic', protocolLabel: 'Anthropic Messages' },
  control: { host: 'gw.mirror.cn:3000', model: 'claude-opus-5-5', ok: true },
  gateway: { remote: { address: '::ffff:203.0.113.7', port: 8443, family: 'IPv6' }, tls: { protocol: 'TLSv1.3', subject: 'api.relay-x.com', issuer: "Let's Encrypt", validTo: 'Mar  1 00:00:00 2027 GMT' }, signatures: ['new-api'] },
  score: { total: 88, grade: 'A', coverage: 100, raw: 0.88 },
  verdict: { level: 'trusted', label: '未发现异常', tone: 'ok', headline: '没有发现掺水' },
  dimensions: [{ id: 'security', score: 90 }],
  findings: [
    { tone: 'warn', text: '镜像站 mirror.cn 的回复更慢' },
    { tone: 'bad', text: `路径 /t/${TOKEN}/v1 回了 404` },
  ],
  probes: [
    { id: 'sec.tls', group: 'security', status: 'pass', score: 1, kv: { 地址: `https://api.relay-x.com:8443/t/${TOKEN}/v1`, 证书主体: 'api.relay-x.com', 远端地址: '203.0.113.7:8443', 协议: 'HTTPS' }, evidence: `POST https://api.relay-x.com:8443/t/${TOKEN}/v1/messages → 200（203.0.113.7）` },
    { id: 'id.self', group: 'identity', status: 'pass', score: 1, evidence: '模型说它在 relay-x.community 论坛见过 relay-x.com.cn 的广告' },
  ],
  media: { 'img-1': 'data:image/png;base64,QUJD' },
});

test('一个地址在正文里可能出现的写法：带端口、不带端口、去掉子域名后的站点名', () => {
  assert.deepEqual(hostNeedles('api.relay.com'), ['api.relay.com', 'relay.com']);
  assert.deepEqual(hostNeedles(' API.Relay.COM:8443 '), ['api.relay.com:8443', 'api.relay.com', 'relay.com']);
  assert.deepEqual(hostNeedles('relay.com'), ['relay.com']);
  assert.deepEqual(hostNeedles('api.relay.com.'), ['api.relay.com.', 'api.relay.com', 'relay.com'], '结尾带点的完整域名');
  assert.deepEqual(hostNeedles('api.foo.com.cn'), ['api.foo.com.cn', 'foo.com.cn'], '两段式的公共后缀');
  assert.deepEqual(hostNeedles('foo.co.uk'), ['foo.co.uk']);
  assert.deepEqual(hostNeedles('gw.mirror.cn:3000'), ['gw.mirror.cn:3000', 'gw.mirror.cn', 'mirror.cn']);
  assert.deepEqual(hostNeedles('127.0.0.1:35561'), ['127.0.0.1:35561', '127.0.0.1'], 'IP 没有"站点名"');
  assert.deepEqual(hostNeedles('[2001:db8::1]:8443'), ['[2001:db8::1]:8443', '2001:db8::1']);
  assert.deepEqual(hostNeedles('localhost:3000'), ['localhost:3000', 'localhost']);
  for (const empty of ['', '  ', null, undefined, 'ab']) assert.deepEqual(hostNeedles(empty), [], String(empty));
});

test('只在边界上换：别的域名里碰巧包含的一段、更长的 IP 都不动；证书报错里列出的证书名字一律换掉', () => {
  const mask = maskerOf(hostNeedles('api.relay.com'));
  const cases = [
    ['https://api.relay.com/v1/messages', `https://${MASK}/v1/messages`],
    ['请求 relay.com 失败', `请求 ${MASK} 失败`],
    ['RELAY.COM', MASK],
    ['见 relay.com。', `见 ${MASK}。`],
    ['见 relay.com.', `见 ${MASK}.`],
    ['relay.com:8443', `${MASK}:8443`],
    ['myrelay.com', 'myrelay.com'],
    ['my-relay.com', 'my-relay.com'],
    ['relay.community', 'relay.community'],
    ['relay.com.cn', 'relay.com.cn'],
    ['relay.com-x', 'relay.com-x'],
    ['', ''],
  ];
  for (const [input, want] of cases) assert.equal(mask(input), want, input);
  const ip = maskerOf(hostNeedles('1.2.3.4:443'));
  assert.deepEqual(['1.2.3.4', '1.2.3.4:443', '11.2.3.4', '1.2.3.45', '1.2.3.4.5', 'x 1.2.3.4,'].map(ip), [MASK, MASK, '11.2.3.4', '1.2.3.45', '1.2.3.4.5', `x ${MASK},`]);
  assert.equal(maskerOf(['ai.com'])('openai.com'), 'openai.com');
  assert.equal(maskerOf(hostNeedles('[::1]:8080'))('http://[::1]:8080/v1'), `http://${MASK}/v1`);
  assert.equal(maskerOf([])('relay.com'), 'relay.com');
  assert.equal(maskerOf(['', null, undefined])('relay.com'), 'relay.com');
  assert.equal(maskerOf([])("Host: x. is not in the cert's altnames: DNS:*.other.net, DNS:other.net, IP Address:1.2.3.4"), `Host: x. is not in the cert's altnames: DNS:${MASK}, DNS:${MASK}, IP Address:${MASK}`);
});

test('给别人看的副本：地址、路径里的令牌、IP、证书主体都换掉，结论不变；重新封印后照样能验真；原报告不动', () => {
  const report = sample();
  report.seal = sealReport(report, KEY);
  const before = JSON.stringify(report);
  const r = redactReport(report, KEY);
  assert.equal(JSON.stringify(report), before, '原报告不动');
  assert.equal(r.redacted, true);
  assert.deepEqual([r.target.host, r.target.baseUrl, r.target.model, r.target.protocolLabel], ['', '', 'claude-opus-5-5', 'Anthropic Messages']);
  assert.equal(r.control.host, '', '对照组不是官方接口：同样隐藏');
  assert.deepEqual([r.gateway.remote, r.gateway.tls.subject, r.gateway.tls.issuer, r.gateway.tls.protocol], [null, null, "Let's Encrypt", 'TLSv1.3']);
  assert.deepEqual(r.probes[0].kv, { 地址: HIDDEN, 证书主体: HIDDEN, 远端地址: HIDDEN, 协议: 'HTTPS' });
  assert.equal(r.probes[0].evidence, `POST https://${MASK}/messages → 200（${MASK}）`, '域名连同路径整段换掉');
  assert.equal(r.probes[1].evidence, '模型说它在 relay-x.community 论坛见过 relay-x.com.cn 的广告', '只是长得像的别的域名不动');
  assert.deepEqual(r.findings.map((f) => f.text), [`镜像站 ${MASK} 的回复更慢`, `路径 /t/${MASK}/v1 回了 404`]);
  const text = JSON.stringify(r);
  for (const leak of ['relay-x.com:', 'api.relay-x.com', '203.0.113.7', 'gw.mirror.cn', TOKEN]) assert.ok(!text.includes(leak), leak);
  assert.equal(r.media, report.media, '测试图片和画作原样引用，不拷贝');
  // 结论、分数、各项状态不变。副本重新封印：它自己能验真，原来的封印套在它上面对不上，把地址填回去也验不过
  assert.deepEqual([r.score, r.verdict, r.probes.map((p) => p.status)], [report.score, report.verdict, report.probes.map((p) => p.status)]);
  assert.notEqual(r.seal.mac, report.seal.mac);
  assert.deepEqual([verifySeal(report, KEY).valid, verifySeal(r, KEY).valid], [true, true]);
  assert.equal(verifySeal({ ...r, seal: report.seal }, KEY).valid, false);
  assert.equal(verifySeal({ ...r, target: { ...r.target, host: report.target.host } }, KEY).valid, false);
  assert.equal(redactReport(report).seal, null, '没有封印密钥时副本不带封印，也不会留着一个对不上的旧封印');
});

test('对照组是官方接口时照常显示；演示报告原样返回；缺了对照组、网关信息的报告和 IPv6 地址也能处理', () => {
  const official = { ...sample(), control: { host: 'api.anthropic.com', ok: true }, findings: [{ tone: 'ok', text: '和 api.anthropic.com 的回复一致' }] };
  const r = redactReport(official, KEY);
  assert.deepEqual([r.control.host, r.findings[0].text], ['api.anthropic.com', '和 api.anthropic.com 的回复一致']);
  assert.ok(isOfficialHost('API.Anthropic.com:443') && isOfficialHost('generativelanguage.googleapis.com'));
  for (const h of ['anthropic.com.relay.cn', 'my-openai.com', 'openai.com.evil.io', '', null]) assert.ok(!isOfficialHost(h), String(h));
  const demo = { ...sample(), demo: { persona: 'honest' } };
  assert.equal(redactReport(demo, KEY), demo, '演示报告检测的是内置的模拟中转站，没有要隐藏的');
  assert.equal(redactReport(null, KEY), null);
  const bare = redactReport({ id: 'e'.repeat(24), status: 'failed', target: { baseUrl: 'not a url', host: 'x.relay.io' }, failure: '连不上 x.relay.io', probes: [] }, KEY);
  assert.deepEqual([bare.target.host, bare.failure, bare.control, bare.gateway], ['', `连不上 ${MASK}`, undefined, undefined]);
  const v6 = redactReport({ ...sample(), target: { baseUrl: 'http://[2001:db8::1]:8443/v1', host: '[2001:db8::1]:8443', model: 'm' }, gateway: null, control: null, findings: [{ tone: 'bad', text: '对端 2001:db8::1 拒绝连接；http://[2001:db8::1]:8443/v1/messages 超时' }] }, KEY);
  assert.equal(v6.findings[0].text, `对端 ${MASK} 拒绝连接；http://${MASK}/messages 超时`);
  // 路径里像令牌的一段如果正好是模型名，不当成令牌（不然标题里的模型名也被换掉了）
  const named = redactReport({ ...sample(), target: { baseUrl: 'https://r.relay.io/claude-opus-5-5/v1', host: 'r.relay.io', model: 'claude-opus-5-5' } }, KEY);
  assert.equal(named.target.model, 'claude-opus-5-5');
});

test('检测进度里的零散文字：只换给定的地址，原对象不动', () => {
  const view = { stageText: '正在连接 api.relay.com:8443', probes: [{ id: 'a', summary: 'relay.com 回复了 401；官方 api.anthropic.com 正常' }], control: { host: 'gw.mirror.cn' }, n: 3, ok: true, none: null };
  assert.deepEqual(maskHosts(view, ['api.relay.com:8443', 'gw.mirror.cn']), { stageText: `正在连接 ${MASK}`, probes: [{ id: 'a', summary: `${MASK} 回复了 401；官方 api.anthropic.com 正常` }], control: { host: MASK }, n: 3, ok: true, none: null });
  assert.equal(view.stageText, '正在连接 api.relay.com:8443');
  assert.deepEqual(maskHosts(view, []), view);
});

test('一份报告能不能出现在全站报告里：演示、没跑完、绘图对比、只测了部分维度的不行；地址长什么样不再管', () => {
  const probesOf = (suite, groups = null) => selectProbes(suite, groups).map((d) => ({ id: d.id, group: d.group }));
  const ok = { status: 'done', suite: 'standard', probes: probesOf('standard'), target: { host: 'api.relay.com', baseUrl: 'https://api.relay.com/v1' } };
  assert.equal(publishBlock(ok), null);
  assert.equal(publishBlock({ ...ok, suite: 'quick', probes: probesOf('quick') }), null);
  assert.equal(publishBlock({ ...ok, suite: 'deep', probes: probesOf('deep') }), null);
  // 在高级选项里取消了某些维度：总分没法和别的检测比较
  assert.match(publishBlock({ ...ok, probes: probesOf('standard', ['identity', 'billing']) }), /只选了一部分维度/);
  assert.match(publishBlock({ ...ok, probes: probesOf('standard').filter((x) => x.group !== 'security') }), /只选了一部分维度/);
  assert.match(publishBlock({ ...ok, probes: undefined }), /只选了一部分维度/);
  assert.ok(isPartial({ suite: 'quick', probes: probesOf('quick', ['connect']) }) && !isPartial({ suite: 'quick', probes: probesOf('quick') }));
  // 旧版本的报告里探针少几项不要紧：看的是维度有没有缺
  assert.ok(!isPartial({ suite: 'standard', probes: probesOf('standard').filter((x, i, list) => list.findIndex((y) => y.group === x.group) === i) }));
  assert.match(publishBlock({ ...ok, demo: { persona: 'honest' } }), /演示/);
  assert.match(publishBlock({ ...ok, status: 'failed' }), /没有跑完/);
  assert.match(publishBlock({ ...ok, suite: 'draw' }), /绘图对比/);
  // 全站报告和别人打开的报告里都没有地址：IP、自建网关、路径里带令牌、对照组是自己的网关，都不用再拦
  for (const target of [{ host: '203.0.113.10:3000', baseUrl: 'http://203.0.113.10:3000/v1' }, { host: 'gw.relay.com', baseUrl: `https://gw.relay.com/t/${TOKEN}/v1` }, { host: '127.0.0.1:8787', baseUrl: 'http://127.0.0.1:8787/v1' }]) assert.equal(publishBlock({ ...ok, target }), null, target.host);
  assert.equal(publishBlock({ ...ok, control: { host: '10.0.0.8:3000', ok: true } }), null);
});

test('全站报告里的一行：只有模型、得分、结论、实测消耗、渠道和时间，没有地址和所有者信息', () => {
  const ch = { kind: 'claude', key: 'ccmax', label: 'Claude Code 订阅号池（ccmax）', short: 'ccmax', tone: 'warn', confidence: 'high' };
  const s = { v: 2, id: 'a'.repeat(24), createdAt: '2026-12-12T08:00:00.000Z', expiresAt: '2027-01-11T08:00:00.000Z', host: 'api.relay.com', model: 'claude-opus-5-5', protocolLabel: 'Anthropic Messages', suite: 'standard', status: 'done', level: 'trusted', label: '未发现异常', tone: 'ok', headline: '没有发现掺水', total: 91, grade: 'A', ratio: null, coverage: 100, dims: [['identity', 95]], tokens: 123456, control: true, channel: ch, demo: null, public: true, locked: false, ownerHash: 'secret-hash', bytes: 123 };
  const row = publicRow(s);
  assert.deepEqual(Object.keys(row).sort(), ['channel', 'control', 'coverage', 'createdAt', 'grade', 'id', 'label', 'level', 'model', 'protocolLabel', 'suite', 'tokens', 'tone', 'total']);
  assert.deepEqual([row.model, row.total, row.tokens, row.control, row.channel.short], ['claude-opus-5-5', 91, 123456, true, 'ccmax']);
  assert.ok(!JSON.stringify(row).includes('relay.com') && !JSON.stringify(row).includes('secret-hash'));
  assert.deepEqual([publicRow({ ...s, tokens: null }).tokens, publicRow({ ...s, tokens: undefined }).tokens, publicRow({ ...s, channel: undefined }).channel, publicRow({ ...s, control: 0 }).control], [null, null, null, false]);
});

test('管理口令：第一次自动生成、只有本账号能读；自己写的够长就照用，太短的换掉；差一个字都不行', () => {
  const dir = tmp();
  try {
    const key = loadAdminKey(dir);
    const file = path.join(dir, 'admin.key');
    assert.ok(key.length >= 43 && /^[A-Za-z0-9_-]+$/.test(key));
    assert.equal(loadAdminKey(dir), key, '再读一次还是同一个口令');
    assert.equal(readFileSync(file, 'utf8').trim(), key);
    assert.equal(statSync(file).mode & 0o077, 0);
    assert.ok(adminTokenOk(key, key));
    for (const t of ['', undefined, null, 123, `${key}x`, key.slice(1), key.toUpperCase() === key ? `${key} ` : key.toUpperCase()]) assert.ok(!adminTokenOk(t, key), String(t).slice(0, 8));
    writeFileSync(file, `${'m'.repeat(30)}\n`);
    assert.equal(loadAdminKey(dir), 'm'.repeat(30));
    // 太短的口令换成新生成的；文件原来谁都能读的话，权限也一并收紧
    writeFileSync(file, 'short\n');
    chmodSync(file, 0o644);
    const fresh = loadAdminKey(dir);
    assert.ok(fresh.length >= 43 && fresh !== key);
    assert.equal(statSync(file).mode & 0o077, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('报告的公开状态：没变化不动文件；管理员撤下后所有者不能再公开；并发改写不会互相踩', async () => {
  const dir = tmp();
  try {
    const store = new ReportStore({ dir, ttlDays: 30, maxReports: 100 }).init();
    const id = 'a'.repeat(24);
    await store.save({ id, createdAt: new Date().toISOString(), suite: 'standard', status: 'done', target: { host: 'api.relay.com', model: 'm' }, score: { total: 90, grade: 'A', coverage: 80 }, verdict: { level: 'trusted', label: '未发现异常', tone: 'ok' }, dimensions: [], probes: [], usage: { inputTokens: 1000, outputTokens: 234 } }, { ownerHash: 'h' });
    assert.equal(store.summary(id).tokens, 1234, '实测消耗：输入加输出');
    const file = path.join(dir, 'reports', `${id}.json`);
    const stamp = () => `${statSync(file).mtimeMs}:${store.rev}`;
    assert.equal(await store.setPublic('b'.repeat(24), true), null, '没有这份报告');
    // 状态没变：不重写文件，也不让全站报告重新整理
    const before = stamp();
    assert.deepEqual(await store.setPublic(id, false), { public: false, locked: false, changed: false, refused: false });
    assert.equal(stamp(), before);
    assert.deepEqual(await store.setPublic(id, true), { public: true, locked: false, changed: true, refused: false });
    assert.deepEqual([store.summary(id).public, store.publicSummaries().length, JSON.parse(readFileSync(file, 'utf8')).meta.public], [true, 1, true]);
    // 管理员撤下并锁定：所有者再公开会被拒绝，文件不动
    assert.deepEqual(await store.setPublic(id, false, { lock: true }), { public: false, locked: true, changed: true, refused: false });
    const lockedAt = stamp();
    assert.deepEqual(await store.setPublic(id, true), { public: false, locked: true, changed: false, refused: true });
    assert.deepEqual([stamp(), store.publicSummaries().length, store.moderation().map((s) => s.id), JSON.parse(readFileSync(file, 'utf8')).meta], [lockedAt, 0, [id], { ownerHash: 'h', public: false, expiresAt: store.summary(id).expiresAt, locked: true }]);
    // 解除锁定不会自动重新公开；之后所有者可以自己公开
    assert.deepEqual(await store.setPublic(id, null, { lock: false }), { public: false, locked: false, changed: true, refused: false });
    assert.equal('locked' in JSON.parse(readFileSync(file, 'utf8')).meta, false);
    assert.deepEqual(store.moderation(), [], '既没公开也没被撤下的不在管理列表里');
    assert.equal((await store.setPublic(id, true)).public, true);
    // 一连串并发的切换：一个一个来，最后的状态就是最后一次请求的，文件始终是完整的 JSON
    const flips = Array.from({ length: 12 }, (_, i) => store.setPublic(id, i % 2 === 1));
    const results = await Promise.all(flips);
    assert.deepEqual([results.every((r) => r && !r.refused), results[11].public, store.summary(id).public, JSON.parse(readFileSync(file, 'utf8')).meta.public], [true, true, true, true]);
    assert.deepEqual(readdirSync(path.join(dir, 'reports')), [`${id}.json`], '没有留下临时文件');
    // 改写的时候报告被删了：不会把文件又留在盘上
    const racing = store.setPublic(id, false);
    await store.remove(id);
    assert.equal(await racing, null);
    assert.deepEqual(readdirSync(path.join(dir, 'reports')), []);
    // 定时写盘和手动写盘同时进行：一次只写一份，不会因为共用临时文件而出错
    store.scheduleFlush();
    await Promise.all([store.flush(), store.flush(), store.close()]);
    assert.deepEqual(readdirSync(dir).sort(), ['counts.json', 'index.json', 'reports']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('检测次数：按北京时间分天；演示不算；同一份再存一次、改公开状态、删除都不影响；重启后接着数；第一次启动按现有报告估', async () => {
  assert.equal(dayOf(Date.parse('2026-12-11T15:59:59Z')), '2026-12-11', '北京时间 23:59:59');
  assert.equal(dayOf(Date.parse('2026-12-11T16:00:00Z')), '2026-12-12', '北京时间零点');
  const dir = tmp();
  const open = () => new ReportStore({ dir, ttlDays: 30, maxReports: 100 }).init();
  const report = (id, extra = {}) => ({ id, createdAt: new Date().toISOString(), suite: 'quick', status: 'done', target: { host: 'api.relay.com', model: 'm' }, score: { total: 90 }, verdict: { level: 'trusted', tone: 'ok' }, dimensions: [], probes: [], ...extra });
  try {
    const store = open();
    assert.deepEqual(store.countStats(), { today: 0, total: 0 });
    const late = Date.parse('2026-12-11T15:30:00Z'); // 北京时间 12 月 11 日 23:30
    const early = Date.parse('2026-12-11T16:30:00Z'); // 北京时间 12 月 12 日 00:30
    store.bump(late);
    store.bump(late);
    assert.deepEqual(store.countStats(late), { today: 2, total: 2 });
    assert.deepEqual(store.countStats(early), { today: 0, total: 2 }, '过了零点、还没有新的检测：今天的是 0');
    store.bump(early);
    assert.deepEqual(store.countStats(early), { today: 1, total: 3 });

    const before = store.countStats();
    await store.save(report('b'.repeat(24)));
    await store.save(report('c'.repeat(24), { demo: { persona: 'honest' } }));
    await store.save(report('b'.repeat(24)));
    await store.setPublic('b'.repeat(24), true);
    await store.remove('b'.repeat(24));
    const after = store.countStats();
    assert.deepEqual([after.total - before.total, after.today - before.today], [1, 1]);
    await store.close();
    const counts = path.join(dir, 'counts.json');
    assert.deepEqual(JSON.parse(readFileSync(counts, 'utf8')), { total: after.total, day: dayOf(Date.now()), today: after.today });
    assert.equal(statSync(counts).mode & 0o077, 0);
    const again = open();
    assert.deepEqual(again.countStats(), after, '重启后接着数');
    // 再存两份：一份今天的、一份三天前的（演示那份还在盘上，不算）
    await again.save(report('d'.repeat(24)));
    await again.save(report('e'.repeat(24), { createdAt: new Date(Date.now() - 3 * 86400000).toISOString() }));
    await again.close();
    for (const broken of [null, '{"total":-1,"day":"2026-12-12","today":0}', 'not json']) {
      if (broken === null) rmSync(counts);
      else writeFileSync(counts, broken);
      const est = open();
      assert.deepEqual(est.countStats(), { today: 1, total: 2 }, `counts.json：${broken ?? '没有'}`);
      await est.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
