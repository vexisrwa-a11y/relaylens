// 报告渠道展示、鉴定证书编号/验真链接、离线导出相关的前端逻辑测试。
// 这些模块同时被网页和离线 HTML 导出使用（Node 里也能 import）；证书 Canvas 只在浏览器里画，这里不测像素。
import test from 'node:test';
import assert from 'node:assert/strict';
import { channelView, channelOfficial, checkStateOf, checkSummary, channelModeLabel } from '../web/assets/report-extra.mjs';
import { certMeta, verifyHash, ymdUTC8, fmtTimeUTC8, certificateFileName } from '../web/assets/certificate.mjs';
import { renderReport } from '../web/assets/report-view.mjs';
import { qrMatrix } from '../web/assets/qr.mjs';

const SEAL = { alg: 'HMAC-SHA256', keyId: 'b950e0dd5bad', mac: 'ea64ee3aa785bd4e73ba0ae1fc59032d92d3bfd52901d2025b5457303c504de9' };
const ID = '45601949f29a0bc5134af6df';

function gptChannel(over = {}) {
  return {
    kind: 'gpt',
    title: 'GPT 官方协议',
    key: 'official',
    label: 'OpenAI 官方 API Key',
    short: '官方 Key',
    tone: 'ok',
    confidence: 'high',
    confidenceLabel: '高',
    status: 'official',
    channelMode: 'official_api',
    serviceTier: 'default',
    summary: '上游判定为 OpenAI 官方 API Key（1P API 直连）。',
    rows: [{ key: 'official', label: '官方 Key', value: '是', tone: 'ok', note: '1P 直连' }],
    evidence: [{ text: 'Responses 原生协议与结构严格性全部通过。', deltas: [] }],
    checks: [
      { name: 'responses_wire', title: 'Responses 原生协议', pass: true, skipped: false, soft: false, status: 200, detail: 'SSE 以 [DONE] 正常结束' },
      { name: 'input_strictness', title: '输入结构校验', pass: false, skipped: false, soft: false, status: 200, detail: '非法结构被 200 放行' },
      { name: 'param_passthrough', title: '采样参数透传', pass: true, skipped: false, soft: true, status: 400, detail: 'temperature=99 被拒收' },
      { name: 'service_tier', title: '服务档位回显', pass: false, skipped: false, soft: true, status: 200, detail: '未回显' },
      { name: 'encrypted_reasoning', title: '加密推理块', pass: true, skipped: true, soft: false, status: null, detail: '本次未触发' },
    ],
    caveat: '官方 Key 只说明上游是原厂接口。',
    ...over,
  };
}

function channelProbe(over = {}) {
  return { id: 'channel.gpt', group: 'capability', title: 'GPT 官方协议', desc: '', weight: 1, severity: 'hard', status: 'pass', score: 1, summary: '渠道项通过', channel: gptChannel(over), requestCount: 1, durationMs: 10 };
}

function makeReport(over = {}) {
  return {
    id: ID,
    version: '0.3.0',
    scoringVersion: 'v',
    createdAt: '2026-12-17T01:13:37.369Z',
    suite: 'standard',
    seed: 1,
    durationMs: 1000,
    status: 'done',
    target: { model: 'gpt-6.3-astra', baseUrl: 'https://x.test/v1', host: 'x.test', protocolLabel: 'OpenAI Chat Completions', family: { known: false } },
    control: null,
    failure: null,
    comparison: null,
    signals: [],
    channel: null,
    score: { total: 64, raw: 64, grade: 'D', coverage: 100, capped: null },
    verdict: { level: 'caution', label: '存在疑点', tone: 'warn', headline: '有 1 处疑点需要留意' },
    findings: [{ tone: 'warn', text: '停止序列被网关丢弃', probe: 'cap.stop', critical: false }],
    dimensions: [{ id: 'capability', title: '参数与能力透传', desc: '', weight: 14, score: 80, coverage: 100, counts: { pass: 1, warn: 1, fail: 0, info: 0, skip: 0, error: 0 }, probes: ['cap.stop'] }],
    probes: [{ id: 'cap.stop', group: 'capability', title: '停止序列', desc: '', weight: 1, severity: 'hard', status: 'warn', score: 0.5, summary: '被丢弃', requestCount: 1, durationMs: 10 }],
    usage: { requests: 1, retries: 0, inputTokens: 100, outputTokens: 50, rateLimited: 0, serverErrors: 0, timeouts: 0, netErrors: 0, byStatus: { 200: 1 } },
    performance: { latencyP50: 10, latencyP95: 10, ttftP50: null, samples: 1 },
    gateway: null,
    seal: { ...SEAL },
    ...over,
  };
}

const count = (text, re) => (text.match(re) || []).length;

test('GPT 官方标签：official_api → 官方 Key；official_codex 与 mode 未知 → 官方通道；非 GPT 仍为官方 Key', () => {
  const base = { missing: false, kind: 'gpt', key: 'official', status: 'official', label: 'OpenAI 官方 API Key', tone: 'ok' };
  assert.deepEqual(channelOfficial({ ...base, channelMode: 'official_api' }), { official: true, tag: '官方 Key', tone: 'ok', key: 'official' });
  assert.deepEqual(channelOfficial({ ...base, label: 'Codex OAuth 官方通道', channelMode: 'official_codex' }), { official: true, tag: '官方通道', tone: 'ok', key: 'official' });
  assert.equal(channelOfficial({ ...base, channelMode: 'unknown' }).tag, '官方通道', 'GPT 分不清 Key / OAuth 时标官方通道');
  assert.equal(channelOfficial({ ...base, channelMode: '' }).tag, '官方通道', 'mode 缺失时也标官方通道');
  // 老报告 / 没有 status 的渠道对象：同样按 GPT 的 mode 区分
  assert.equal(channelOfficial({ missing: false, kind: 'gpt', key: 'official', label: 'OpenAI 官方 API Key', tone: 'ok' }).tag, '官方通道');
  assert.equal(channelOfficial({ missing: false, kind: 'gpt', key: 'official', channelMode: 'official_api', label: 'OpenAI 官方 API Key', tone: 'ok' }).tag, '官方 Key');
  // 非 GPT：Claude / DeepSeek / Kimi 的 official 都写官方 Key
  assert.equal(channelOfficial({ missing: false, kind: 'deepseek', key: 'official', status: 'official', label: 'DeepSeek 官方 API', tone: 'ok' }).tag, '官方 Key');
  assert.equal(channelOfficial({ missing: false, kind: 'kimi', key: 'official', status: 'official', label: 'Moonshot Kimi 官方 1P API Key', tone: 'ok' }).tag, '官方 Key');
  assert.equal(channelOfficial({ missing: false, kind: 'claude', key: 'apikey', label: '官方 API Key', tone: 'ok' }).tag, '官方 Key');
});

test('非官方 / 官 Key 的其它情况：软着陆、疑似、第三方、Azure、无法判定、通用兜底', () => {
  const gpt = (o) => channelOfficial({ missing: false, kind: 'gpt', tone: 'warn', ...o });
  assert.equal(gpt({ key: 'unofficial', status: 'unofficial', label: '非官方协议实现', tone: 'bad' }).tag, '非官 Key');
  assert.equal(gpt({ key: 'official', status: 'unofficial', label: '自称官方', tone: 'bad' }).tag, '非官 Key', '状态明确是非官方时不能因为 key/label 像官方就标官 Key');
  assert.equal(gpt({ key: 'suspicious', status: 'suspicious', label: '疑似非官方通道' }).tag, '疑似异常');
  assert.equal(gpt({ key: 'thirdparty', label: '第三方中转（非官方 1P）' }).tag, '非官 Key');
  assert.equal(gpt({ key: 'azure', label: 'Azure OpenAI' }).tag, '非官 Key');
  assert.equal(gpt({ key: 'convert', label: '协议转换 / 兼容通道' }).tag, '非官 Key');
  assert.equal(gpt({ key: 'unknown', status: 'unknown', label: '无法判定', tone: 'muted' }).tag, '无法判定');
  assert.equal(gpt({ key: 'generic', label: 'OpenAI 兼容通道（未做原厂鉴定）', tone: 'muted' }).tag, '未鉴定');
  // 非 GPT 的第三方是"非官方"，Kimi 疑似是"疑似异常"，Claude ccmax 是"需留意"
  assert.equal(channelOfficial({ missing: false, kind: 'deepseek', key: 'thirdparty', label: '第三方托管或自部署', tone: 'warn' }).tag, '非官方');
  assert.equal(channelOfficial({ missing: false, kind: 'kimi', key: 'suspicious', status: 'suspicious', label: '疑似非官方 Kimi 兼容实现', tone: 'warn' }).tag, '疑似异常');
  assert.equal(channelOfficial({ missing: false, kind: 'claude', key: 'ccmax', label: 'Claude Code 订阅号池（ccmax）', tone: 'warn' }).tag, '需留意');
  assert.equal(channelOfficial({ missing: false, kind: 'claude', key: 'bedrock', label: 'AWS Bedrock', tone: 'ok' }).tag, '官方云渠道');
  assert.equal(channelOfficial({ missing: true }).tag, '未鉴定');
});

test('channelView：report.channel 与 probe.channel 都能用；缺失时给出占位', () => {
  const probe = channelProbe();
  const report = makeReport({ channel: { kind: 'gpt', key: 'official', label: 'OpenAI 官方 API Key', short: '官方 Key', tone: 'ok', status: 'official', channelMode: 'official_api', serviceTier: 'default' }, probes: [...makeReport().probes, probe] });
  // 两边都有：以 probe 的完整信息为准（rows / checks / evidence），缺失字段退回顶层
  const both = channelView(report);
  assert.equal(both.missing, false);
  assert.equal(both.source, 'probe');
  assert.equal(both.rows.length, 1);
  assert.equal(both.checks.length, 5);
  assert.equal(both.channelMode, 'official_api');
  // 只有顶层 report.channel（例如 runner 的兜底 / 旧报告）：仍能判定官 Key，只是没有 rows / checks
  const topOnly = channelView({ ...report, probes: makeReport().probes });
  assert.equal(topOnly.missing, false);
  assert.equal(topOnly.source, 'report');
  assert.equal(topOnly.checks.length, 0);
  assert.equal(channelOfficial(topOnly).tag, '官方 Key');
  // 只有 probe.channel、顶层没有
  const probeOnly = channelView({ ...report, channel: null });
  assert.equal(probeOnly.missing, false);
  assert.equal(probeOnly.source, 'probe');
  assert.equal(probeOnly.label, 'OpenAI 官方 API Key');
  // 两边都没有
  const none = channelView(makeReport());
  assert.equal(none.missing, true);
  assert.equal(none.label, '无法判定');
  assert.equal(channelOfficial(none).tag, '未鉴定');
  // 跳过 / 报错的渠道项不算结论（没有顶层 channel 时就是未鉴定）；有顶层 channel 时退回顶层
  const skipped = channelView({ ...report, channel: null, probes: [{ ...probe, status: 'skip' }] });
  assert.equal(skipped.missing, true);
  const skippedWithTop = channelView({ ...report, probes: [{ ...probe, status: 'skip' }] });
  assert.equal(skippedWithTop.missing, false);
  assert.equal(skippedWithTop.source, 'report');
  // 老报告：顶层 channel 是旧的 unknown 结构，probe 里没有 channel
  const old = channelView({ ...makeReport(), channel: { kind: 'deepseek', key: 'unknown', label: '无法判定', short: '无法判定', tone: 'muted', confidence: 'none', confidenceLabel: '—' } });
  assert.equal(old.missing, false);
  assert.equal(old.label, '无法判定');
  assert.equal(channelOfficial(old).tag, '无法判定');
});

test('官方逐项校验：通过 / 未通过 / 参考 / 跳过 与硬性通过数', () => {
  const checks = gptChannel().checks;
  assert.equal(checkStateOf(checks[0]).tag, '通过');
  assert.equal(checkStateOf(checks[1]).tag, '未通过');
  assert.equal(checkStateOf(checks[2]).tag, '参考');
  assert.equal(checkStateOf(checks[2]).tone, 'info');
  assert.equal(checkStateOf(checks[3]).tag, '参考');
  assert.equal(checkStateOf(checks[3]).tone, 'warn');
  assert.equal(checkStateOf(checks[4]).tag, '跳过');
  assert.deepEqual(checkSummary(checks), { hard: 2, hardPass: 1, soft: 2, skipped: 1 });
  assert.equal(channelModeLabel('official_codex'), 'Codex OAuth / 官方网关');
  assert.equal(channelModeLabel('official_api'), 'OpenAI 1P 直连');
  assert.equal(channelModeLabel('something_new'), 'something_new');
});

test('证书编号：XC-YYYYMMDD(UTC+8)-<id 前8位大写>；服务端 cert 优先；UTC+8 跨日正确', () => {
  const report = makeReport();
  // 兜底：2026-12-17T01:13:37Z 在北京时间仍是 12-17
  const fallback = certMeta(report, { siteName: '星辰模型检测', siteUrl: 'http://127.0.0.1:3299/' });
  assert.equal(fallback.certNo, 'XC-20261217-45601949');
  assert.equal(fallback.signed, true);
  assert.equal(fallback.issuer, '星辰模型检测');
  assert.equal(fallback.issuedAt, '2026-12-17 09:13 UTC+8');
  assert.equal(fallback.verifyUrl, `http://127.0.0.1:3299/#/verify?id=${ID}&sig=${SEAL.mac}`);
  // UTC+8 跨日：UTC 12-17 16:30 → 北京 12-18 00:30
  assert.equal(ymdUTC8('2026-12-17T16:30:00Z'), '20261218');
  assert.equal(fmtTimeUTC8('2026-12-17T16:30:00Z'), '2026-12-18 00:30 UTC+8');
  // 服务端 cert 优先
  const withCert = certMeta(report, {
    siteName: '别处',
    siteUrl: 'http://127.0.0.1:3299/',
    cert: { cert_no: 'XC-20261217-45601949', issued_at: report.createdAt, verify_url: `https://www.bctm.cc/#/verify?id=${ID}&sig=${SEAL.mac}`, sig: SEAL.mac, issuer: '星辰模型检测' },
  });
  assert.equal(withCert.verifyUrl, `https://www.bctm.cc/#/verify?id=${ID}&sig=${SEAL.mac}`);
  assert.equal(withCert.issuer, '星辰模型检测');
  assert.equal(withCert.issuedAt, '2026-12-17 09:13 UTC+8');
  // 服务端只给根路径时补成绝对地址
  const rooted = certMeta(report, { siteUrl: 'http://127.0.0.1:3299/', cert: { cert_no: 'XC-1', sig: 'abc', verify_url: `/#/verify?id=${ID}&sig=abc`, issued_at: report.createdAt } });
  assert.equal(rooted.verifyUrl, `http://127.0.0.1:3299/#/verify?id=${ID}&sig=abc`);
  // 隐藏地址后的副本会被服务端重新封印：链接只带 id（不带会比对失败的 sig）
  const redacted = certMeta({ ...report, redacted: true, seal: { ...SEAL, mac: 'e03cd16e' } }, { siteName: '星辰模型检测', siteUrl: 'http://127.0.0.1:3299/' });
  assert.equal(redacted.verifyUrl, `http://127.0.0.1:3299/#/verify?id=${ID}`);
  assert.equal(redacted.signed, true, '副本仍然显示已签章');
  // 验真 hash 的编码
  assert.equal(verifyHash(report, 'a b&c'), `#/verify?id=${ID}&sig=a%20b%26c`);
  assert.equal(verifyHash(report, ''), `#/verify?id=${ID}`);
});

test('报告渲染：GPT 渠道卡与证书卡、逐项校验、验真链接、无外链脚本', () => {
  const report = makeReport({ probes: [...makeReport().probes, channelProbe()] });
  const html = renderReport(report, { siteName: '星辰模型检测', siteUrl: 'http://127.0.0.1:3299/', cert: { cert_no: 'XC-20261217-45601949', issued_at: report.createdAt, verify_url: `https://www.bctm.cc/#/verify?id=${ID}&sig=${SEAL.mac}`, sig: SEAL.mac, issuer: '星辰模型检测' } });
  assert.ok(!/<script/i.test(html), '报告里不能有脚本');
  assert.match(html, /data-channel="gpt"/);
  assert.match(html, /OpenAI 官方 API Key/);
  assert.match(html, /cert-chan-tag">官方 Key</);
  assert.match(html, /OpenAI 1P 直连 · 服务档位 default/);
  // 逐项校验的四种状态都在
  assert.match(html, /Responses 原生协议/);
  assert.match(html, /输入结构校验/);
  assert.match(html, /官方协议逐项校验/);
  assert.match(html, /硬性 1 \/ 2 通过/);
  assert.match(html, /参考项 2/);
  assert.match(html, /跳过 1/);
  assert.match(html, /HTTP 400/);
  // 证书编号与验真链接
  assert.match(html, /XC-20261217-45601949/);
  assert.match(html, new RegExp(`href="https://www\\.bctm\\.cc/#/verify\\?id=${ID}&amp;sig=${SEAL.mac}"`));
  assert.match(html, /class="cert-verify"/);
  // 离线导出（不传 actions / tools）：仍有证书卡与正文，但没有按钮
  const off = renderReport(report, { siteName: '星辰模型检测', siteUrl: 'https://www.bctm.cc', utc: true });
  assert.ok(!/data-act=/.test(off), '离线导出不应出现网页操作按钮');
  assert.match(off, /class="cert-verify"/);
  assert.match(off, new RegExp(`href="https://www\\.bctm\\.cc/#/verify\\?id=${ID}&amp;sig=${SEAL.mac}"`));
  assert.match(off, /2026-12-17 01:13 UTC/, '离线报告用 UTC');
});

test('报告渲染：GPT official_codex 标官方通道；只有顶层 channel 也能显示；无渠道显示未鉴定', () => {
  // official_codex：标签写官方通道，徽标与渠道卡都写"官方通道"
  const codex = makeReport({ probes: [...makeReport().probes, channelProbe({ label: 'Codex OAuth 官方通道', channelMode: 'official_codex', serviceTier: 'default' })] });
  const hc = renderReport(codex, { siteName: '星辰模型检测' });
  assert.match(hc, /cert-chan-tag">官方通道</);
  assert.match(hc, /chan-verdict tone-ok"><span class="chip-ico"[^>]*>[^<]*<\/span>官方通道</);
  assert.match(hc, /Codex OAuth \/ 官方网关/);
  assert.ok(!/cert-chan-tag">官方 Key</.test(hc), 'Codex OAuth 不能标成官方 Key');
  // 只有顶层 report.channel（没有 probe.channel）
  const topOnly = makeReport({ channel: { kind: 'gpt', key: 'official', label: 'OpenAI 官方 API Key', short: '官方 Key', tone: 'ok', status: 'official', channelMode: 'official_api' } });
  const htop = renderReport(topOnly, { siteName: '星辰模型检测' });
  assert.match(htop, /data-channel="gpt"/);
  assert.match(htop, /OpenAI 官方 API Key/);
  // 两边都没有：渠道卡不消失，显示"未鉴定 / 无法判定"
  const none = renderReport(makeReport(), { siteName: '星辰模型检测' });
  assert.match(none, /data-channel="missing"/);
  assert.match(none, /未鉴定 \/ 无法判定/);
  assert.match(none, /id="sec-channel"/);
  assert.match(none, /cert-chan tone-muted/);
  // 旧报告：顶层 channel 是 unknown，标签与徽标不重复写"无法判定"
  const old = renderReport(makeReport({ channel: { kind: 'deepseek', key: 'unknown', label: '无法判定', short: '无法判定', tone: 'muted', confidence: 'none', confidenceLabel: '—' } }), { siteName: '星辰模型检测' });
  assert.match(old, /data-channel="deepseek"/);
  assert.match(old, /渠道判定/);
  assert.ok(!/cert-chan-tag">无法判定</.test(old), '标签已经是无法判定时不再重复一个同名徽标');
});

test('报告渲染：指纹在 99.9%+ 指向另一个型号 → 疑似掺水、假章、假标签；旧报告按同口径即时判假', () => {
  const fp = (over = {}) => ({
    id: 'identity.fingerprint', group: 'identity', title: '数字指纹归因', desc: '第一反应整数分布', weight: 6, severity: 'hard',
    status: 'fail', score: 0, critical: true,
    summary: '数字指纹以 100.0% 的置信度指向 gpt-5.6-luna，不是声称的 gpt-6.3-astra。',
    finding: { tone: 'bad', text: '数字指纹显示实际模型是 gpt-5.6-luna（100.0%）' },
    metrics: { fpTop: 'gpt-5.6-luna', fpTopName: 'gpt-5.6-luna', fpProb: 1, fpFamily: 'gpt', fpFamilyName: 'GPT', fpFamilyProb: 1, fpState: 'fake', claimed: 'gpt-6.3-astra', usedSamples: 3, totalSamples: 10 },
    kv: { 声称: 'gpt-6.3-astra', 归因: 'gpt-5.6-luna（100.0%）', 家族: 'GPT（100.0%）', 有效样本: '3/10' },
    table: { head: ['候选模型', '家族', '概率', '分布相似度'], rows: [['gpt-5.6-luna', 'GPT', '100.0%', '0.982'], ['gpt-6.2-astra', 'GPT', '0.0%', '0.71']] },
    tables: [], requests: [], requestCount: 3, durationMs: 1200,
    ...over,
  });
  const report = makeReport({
    probes: [...makeReport().probes, fp()],
    findings: [{ tone: 'bad', text: '数字指纹显示实际模型是 gpt-5.6-luna（100.0%）', probe: 'identity.fingerprint', critical: true }, ...makeReport().findings],
    score: { total: 59, raw: 83, grade: 'D', coverage: 100, capped: { to: 59, from: 83, reason: '存在 1 项确凿的异常证据，总分封顶 59 分。' } },
    verdict: { level: 'risky', label: '高风险', tone: 'bad', headline: '发现 1 项确凿的异常证据，不建议使用' },
  });
  const html = renderReport(report, { siteName: '星辰模型检测' });
  assert.match(html, /data-fp-state="fake"/);
  assert.match(html, /class="fake-seal is-fake"/);
  assert.match(html, /data-level="fake"/);
  assert.match(html, /疑似掺水/);
  assert.match(html, /class="fake-pill"/);
  assert.match(html, /gpt-5\.6-luna/);
  assert.match(html, /<span>声称<\/span>/);
  assert.match(html, /<span>实际<\/span>/);
  // 旧报告：存的是 suspicious，但实际型号不同、置信度 99.95% → 页面同样即时标假（对齐 target 的 shown state）
  const old = makeReport({
    probes: [
      ...makeReport().probes,
      fp({ status: 'pass', score: 1, critical: false, metrics: { fpTop: 'gpt-6.2-astra', fpTopName: 'gpt-6.2-astra', fpProb: 0.9995, fpFamily: 'gpt', fpState: 'suspicious', claimed: 'gpt-6.3-astra' } }),
    ],
  });
  assert.match(renderReport(old, { siteName: '星辰模型检测' }), /class="fake-seal is-fake"/);
});

test('离线导出：有 siteUrl 用绝对验真链接；没有 siteUrl 时省略不可点的 hash 链接', () => {
  const report = makeReport({ probes: [...makeReport().probes, channelProbe()] });
  // 有站点地址：绝对链接 + 验真行
  const withSite = renderReport(report, { siteName: '星辰模型检测', siteUrl: 'https://www.bctm.cc', utc: true });
  assert.match(withSite, /class="cert-verify"/);
  assert.match(withSite, /https:\/\/www\.bctm\.cc\/#\/verify/);
  // 没有站点地址：省略验真行与链接，并在"怎么读这份报告"里说明
  const noSite = renderReport(report, { siteName: '星辰模型检测', utc: true });
  assert.ok(!/class="cert-verify"/.test(noSite), '没有站点地址时不放点了没反应的 hash 链接');
  assert.ok(!/href="[^"]*verify/.test(noSite));
  assert.match(noSite, /没有写入站点地址/);
  // 网页（非 utc）即便没传 siteUrl 也保留 hash 验真链接
  const web = renderReport(report, { siteName: '星辰模型检测' });
  assert.match(web, /class="cert-verify"/);
  assert.match(web, new RegExp(`href="#/verify\\?id=${ID}&amp;sig=${SEAL.mac}"`));
});

test('未完成 / 演示 / 绘图报告不显示鉴定证书入口，但报告仍能渲染', () => {
  const failed = makeReport({ status: 'failed', score: { total: null, raw: null, grade: null, coverage: 0, capped: null }, verdict: { level: 'failed', label: '检测未能进行', tone: 'muted', headline: '连不上' }, findings: [], probes: [], dimensions: [] });
  const hf = renderReport(failed, { siteName: '星辰模型检测', utc: true });
  assert.ok(!/class="cert-verify"/.test(hf), '未完成不签发证书，也不显示验真行');
  assert.match(hf, /检测未能进行/);
  assert.match(hf, /未完成/);
  // 演示报告：显示演示数据，不显示验真行
  const demo = makeReport({ demo: { persona: 'injector', note: '模拟掺水站' } });
  const hd = renderReport(demo, { siteName: '星辰模型检测', utc: true });
  assert.ok(!/class="cert-verify"/.test(hd));
  assert.match(hd, /演示数据/);
  // 绘图报告：走绘图正文，顶部证书卡不包含结论/验真行
  const draw = makeReport({ suite: 'draw', target: { model: 'claude-opus-5-5', baseUrl: 'https://x/v1', host: 'x', protocolLabel: 'Anthropic Messages', family: { known: false } }, dimensions: [], findings: [], probes: [], media: {}, comparison: null });
  const hdraw = renderReport(draw, { siteName: '星辰模型检测' });
  assert.ok(!/class="cert-verify"/.test(hdraw));
  assert.match(hdraw, /report report-draw/);
  assert.match(hdraw, /id="sec-cert"/);
});

test('证书文件名与二维码容量：常规验真链接能放进二维码', () => {
  const report = makeReport();
  const name = certificateFileName(report, { siteName: '星辰模型检测', siteUrl: 'http://127.0.0.1:3299/' });
  assert.equal(name, 'relaylens-cert-gpt-6.3-astra-XC-20261217-45601949.png');
  assert.ok(!/[\\/:*?"<>|]/.test(name));
  // 证书二维码里放的验真链接（含 sig）要能编码成版本 ≤10 的二维码
  const meta = certMeta(report, { siteName: '星辰模型检测', siteUrl: 'https://www.bctm.cc/' });
  assert.match(meta.verifyUrl, /^https:\/\/www\.bctm\.cc\/#\/verify\?id=/);
  const matrix = qrMatrix(meta.verifyUrl);
  assert.ok(Array.isArray(matrix) && matrix.length >= 21, '验真链接应能编码成二维码矩阵');
  assert.equal(matrix.length, matrix[0].length);
});
