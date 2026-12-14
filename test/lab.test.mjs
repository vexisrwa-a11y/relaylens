// 单元测试：绘图对比（SVG 清洗与量化、结论规则、示例画作）、"相对官方的比例"图、官方 API 状态。
//   node --test "test/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';

import { inspectSvg, cleanCss, detailIndex, svgDataUrl, MAX_SVG_CHARS } from '../server/lib/svg.mjs';
import { settleDrawVerdict } from '../server/engine/lab-verdict.mjs';
import { compareDrawings, DRAW_WARN_RATIO } from '../server/probes/draw.mjs';
import { buildDrawSamples } from '../server/samples.mjs';
import { parseStatuspage, parseGcp, createOfficialStatus, SOURCES } from '../server/official-status.mjs';
import { ratioChart } from '../web/assets/ratio-chart.mjs';

const NS = 'xmlns="http://www.w3.org/2000/svg"';

test('SVG 清洗：脚本、事件、外链、foreignObject 一律去掉，安全的内容原样保留', () => {
  const r = inspectSvg(`好的，这是画：\n\`\`\`svg\n<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg ${NS} viewBox="0 0 800 600" onload="alert(1)"><!-- c --><script>alert(1)</script><rect width="800" height="600" fill="#102030" onclick="x()"/><a href="javascript:alert(1)"><circle cx="5" cy="5" r="4" fill="red"/></a><image href="https://evil.example/x.png" width="10" height="10"/><image href="data:image/png;base64,AAAA" width="1" height="1"/><foreignObject><div>hi</div></foreignObject><use href="#a"/><use href="https://evil.example/a.svg#b"/><text x="700" y="580">AB12CD</text></svg>\n\`\`\`\n谢谢`);
  assert.equal(r.ok, true);
  assert.match(r.svg, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(r.svg.endsWith('</svg>'));
  for (const bad of ['script', 'alert', 'onload', 'onclick', 'javascript:', 'evil.example', 'foreignObject', '<div', 'DOCTYPE', 'ENTITY', '<!--', '```', '谢谢']) assert.ok(!r.svg.includes(bad), bad);
  for (const good of ['fill="#102030"', '<circle cx="5" cy="5" r="4" fill="red"/>', 'href="data:image/png;base64,AAAA"', '<use href="#a"/>', '>AB12CD</text>']) assert.ok(r.svg.includes(good), good);
  assert.deepEqual([r.text, r.viewBox, r.truncated, r.removed], ['AB12CD', '0 0 800 600', false, 7]);
});

test('SVG 清洗：样式里只留本文档内的引用；@import、外部 url()、expression 去掉', () => {
  assert.equal(cleanCss('a{fill:url(#g)} b{fill:url( "#h" )} c{background:url(https://x.example/y)}'), 'a{fill:url(#g)} b{fill:url(#h)} c{background:none}');
  assert.equal(cleanCss('@import url(foo.css);p{color:red}'), 'p{color:red}');
  assert.ok(!cleanCss('@import "x.css"; d{x:expression(alert(1))}').match(/@import|expression/i));
  assert.equal(cleanCss('e{fill:url(#open'), 'e{fill:', '没闭合的 url( 连同后面的内容一起丢弃');
  const r = inspectSvg('<svg><rect style="fill:url(#g);background:url(http://x.example/y.png);behavior:url(a.htc)" fill="RED"/></svg>');
  assert.ok(r.svg.includes('style="fill:url(#g);background:none;"') && !r.svg.includes('x.example') && !r.svg.includes('behavior'));
});

test('SVG 量化：图形、路径细节、用色、渐变、动画（SMIL 与 CSS 关键帧都算）', () => {
  const r = inspectSvg('<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><style>.a{fill:url(#g);animation:spin 2s linear infinite} @keyframes spin{to{transform:rotate(360deg)}}</style></defs><path class="a" d="M0 0 L5 5 C1 2 3 4 5 6 Z"/><circle r="2" fill="#f00"><animate attributeName="r" values="2;3;2" dur="1s" repeatCount="indefinite"/></circle><g><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="2s" repeatCount="indefinite"/></g></svg>');
  const { bytes, elements, ...m } = r.metrics;
  assert.deepEqual(m, { shapes: 2, pathCommands: 4, colors: 3, gradients: 1, groups: 1, animations: 3 });
  assert.ok(r.svg.includes('@keyframes spin') && r.svg.includes('<animate attributeName="r"'), '动画要原样留在画里');
  assert.equal(detailIndex(r.metrics), Math.round(2 + 4 * 0.2 + 3 * 1.5 + 1 * 3 + 3 * 4));
  assert.equal(detailIndex({ shapes: 10, pathCommands: 50, colors: 4, gradients: 2, animations: 3 }), 44);
  assert.equal(detailIndex(null), 0);
  // 关键帧没有被任何元素用到：不算动画
  assert.equal(inspectSvg('<svg><style>@keyframes spin{to{opacity:0}}</style><rect/></svg>').metrics.animations, 0);
});

test('SVG 清洗：被截断的画补齐标签；不是画、太大的画不渲染', () => {
  const cut = inspectSvg('<svg viewBox="0 0 10 10"><g><rect width="5" height="5" fill="blue"/><path d="M0 0 L1');
  assert.deepEqual([cut.ok, cut.truncated], [true, true]);
  assert.ok(cut.svg.endsWith('<g><rect width="5" height="5" fill="blue"/></g></svg>'), '没写完的标签丢弃，开着的标签补上');
  assert.deepEqual(inspectSvg('我画不了。'), { ok: false, reason: '回答里没有 <svg> 元素' });
  assert.equal(inspectSvg(null).ok, false);
  const big = inspectSvg(`<svg>${'<rect/>'.repeat(Math.ceil(MAX_SVG_CHARS / 7) + 1)}</svg>`);
  assert.equal(big.ok, false);
  assert.match(big.reason, /超过 200K/);
  assert.equal(svgDataUrl('<svg/>'), 'data:image/svg+xml;base64,PHN2Zy8+');
});

test('SVG 清洗：对畸形输入是线性时间', () => {
  const started = Date.now();
  for (const s of [`<svg>${'<g '.repeat(40000)}`, `<svg><style>${'url('.repeat(40000)}</style></svg>`, `<svg>${'<a b="'.repeat(30000)}`, `<svg>${'<!--'.repeat(40000)}`]) inspectSvg(s);
  assert.ok(Date.now() - started < 3000, `用了 ${Date.now() - started} ms`);
});

test('绘图对比的判定：精细度不到官方四成才记为存疑；已经被标记的保持原判', () => {
  const mk = (detail, extra = {}) => ({ id: 'draw.static', group: 'draw', title: '静态插画', status: 'info', score: null, metrics: { detail }, ...extra });
  const run = (mine, theirs, extra, cextra) => {
    const p = mk(mine, extra);
    compareDrawings([p], [mk(theirs, cextra)]);
    return p;
  };
  assert.equal(DRAW_WARN_RATIO, 0.4);
  const same = run(90, 100);
  assert.deepEqual([same.status, same.ratio, same.relation, same.score, same.warnBelow, same.finding], ['pass', 0.9, 'same', 1, 0.4, undefined]);
  assert.deepEqual([run(45, 100).status, run(45, 100).score], ['pass', 0.56], '差一些但没到门槛：通过，分数按比例给');
  assert.deepEqual([run(40, 100).status, run(39, 100).status], ['pass', 'warn'], '门槛是"低于 40%"');
  const worse = run(8, 100);
  assert.deepEqual([worse.status, worse.relation, worse.finding.key, worse.score], ['warn', 'worse', 'draw-detail', 0.1]);
  assert.match(worse.summary, /只有官方同题画作的 8%（8 分对 100 分）/);
  assert.equal(run(300, 100).score, 1, '比官方画得细不加分也不扣分');
  // 已经因为校验码被标记：比例照算，结论不动
  const marked = run(100, 100, { status: 'warn', summary: 'x', finding: { key: 'draw-code' } });
  assert.deepEqual([marked.status, marked.ratio, marked.finding.key], ['warn', 1, 'draw-code']);
  // 有一边没画出来：无从比较
  assert.equal(run(100, 0).ratio, undefined);
  assert.equal(run(100, 100, {}, { status: 'error' }).ratio, undefined);
  assert.equal(run(0, 100).status, 'info');
});

test('绘图对比的结论：单凭画作最多"存在疑点"；请求流水里的确凿证据才是"高风险"', () => {
  const verdict = (level, reasons = []) => ({ level, tone: 'x', label: 'x', headline: 'x', reasons });
  const settle = (level, o = {}) => settleDrawVerdict({ verdict: verdict(level, o.reasons), findings: o.findings ?? [] }, { probes: o.probes ?? [{ ratio: 0.9, status: 'pass' }], control: 'control' in o ? o.control : { ok: true } });
  assert.deepEqual(Object.values(settle('trusted')).slice(0, 4), ['trusted', 'ok', '画作相当', '画作与官方接口的同题画作处在同一水平']);
  // 分数再低（常规规则下会是高风险），没有确凿证据就只到"存在疑点"；结尾不出现重复的句号
  for (const level of ['risky', 'caution']) {
    const v = settle(level, { reasons: ['静态插画的精细度只有官方同题画作的 8%。'] });
    assert.deepEqual([v.level, v.tone, v.label], ['caution', 'warn', '存在疑点']);
    assert.equal(v.headline, '静态插画的精细度只有官方同题画作的 8%。画作只是辅助信号，建议再做一次完整检测确认');
  }
  assert.match(settle('caution').headline, /^画作与官方接口的同题画作有差距。/);
  // 确凿证据来自请求流水，与画作无关：保持高风险，并点名是哪几项
  const hard = settle('risky', { findings: [{ critical: true, text: '长回答瞬间返回：2 次请求……' }, { critical: true, text: '有回答却不计 token：2 次……' }, { critical: false, text: '静态插画里没有本次的校验码' }] });
  assert.deepEqual([hard.level, hard.tone, hard.label], ['risky', 'bad', '高风险']);
  assert.equal(hard.headline, '请求流水里有 2 项确凿的异常证据（长回答瞬间返回、有回答却不计 token）：这与画得好不好无关，说明回答不像是模型现场生成的');
  assert.equal(settle('trusted', { findings: [{ critical: true, text: '多次请求返回同一个响应 ID：……' }] }).level, 'risky');
  // 没有对照 / 对照没用上：只展示，不写成"证据不足"
  assert.deepEqual([settle('unknown', { control: null }).label, settle('unknown', { control: null }).headline], ['仅展示', '没有填写官方对照：只展示画作与各项指标，不做判定']);
  assert.deepEqual([settle('unknown', { control: { ok: false } }).label, settle('unknown', { control: { ok: false } }).headline], ['仅展示', '官方对照没能用上：只展示画作与各项指标，不做判定']);
  // 有对照但没比成
  const half = settle('unknown', { probes: [{ ratio: 0.9, status: 'pass' }, { status: 'error' }] });
  assert.deepEqual([half.label, half.headline], ['证据不足', '只有 1 幅画完成了比较，另外 1 幅请求失败，证据不足以下结论，建议重新检测一次']);
  assert.equal(settle('unknown', { probes: [{ status: 'info' }, { status: 'error' }] }).headline, '两边没有得到可以比较的画作（1 幅请求失败）');
  assert.equal(settle('unknown', { probes: [{ status: 'info' }] }).headline, '两边没有得到可以比较的画作');
  // 检测没能进行：不改
  assert.equal(settle('failed').headline, 'x');
});

test('示例画作：四张图都是清洗过的 SVG；掺水那张明显更简单，动画那对真的会动', () => {
  const { files, meta } = buildDrawSamples();
  assert.deepEqual([...files.keys()].sort(), ['official-motion.svg', 'official-static.svg', 'relay-motion.svg', 'relay-static.svg']);
  for (const [name, f] of files) {
    const body = String(f.body);
    assert.match(body, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, name);
    assert.ok(!/<script|\son[a-z]+=|javascript:|https?:\/\/(?!www\.w3\.org)/i.test(body), name);
    assert.match(f.etag, /^"[\w-]+"$/);
    assert.equal(inspectSvg(body).ok, true);
  }
  assert.deepEqual(meta.pairs.map((p) => p.kind), ['motion', 'static']);
  for (const p of meta.pairs) {
    assert.ok(files.has(p.official.split('/').pop()) && files.has(p.relay.split('/').pop()));
    const ratio = p.metrics.relay.detail / p.metrics.official.detail;
    assert.ok(ratio > 0 && ratio < DRAW_WARN_RATIO, `${p.kind}：示例里的掺水画作应当落在"存疑"一侧（${ratio.toFixed(2)}）`);
    assert.ok(String(files.get(`official-${p.kind}.svg`).body).includes(p.code), '画面里有校验码');
  }
  const [motion, still] = meta.pairs;
  assert.ok(motion.metrics.official.animations >= 3 && still.metrics.official.animations === 0);
  // 每次启动生成的示例完全一样（缓存键才稳定）
  assert.equal(buildDrawSamples().files.get('official-motion.svg').etag, files.get('official-motion.svg').etag);
});

test('"相对官方的比例"图：共用横轴、100% 参考线、缺数据的行不画', () => {
  const svg = String(ratioChart([
    { label: '精细度', target: 20, control: 100, unit: '分' },
    { label: '用色数量', target: 12, control: 6, unit: '种' },
    { label: '<b>坏名字</b>', target: 1, control: 4 },
    { label: '没有对照', target: 5, control: null },
    { label: '对照是零', target: 5, control: 0 },
    { label: '没有数值', target: undefined, control: 5 },
  ], { caption: '说明文字' }));
  assert.equal((svg.match(/class="ratio-row"/g) ?? []).length, 3, '只画两边都有数的行');
  assert.ok(!svg.includes('没有对照') && !svg.includes('对照是零') && !svg.includes('没有数值'));
  assert.ok(svg.includes('&lt;b&gt;坏名字&lt;/b&gt;') && !svg.includes('<b>坏名字'), '文字一律转义');
  // 最大的比例是 200% → 横轴到 200%，参考线在一半的位置；20% 的条长是 10%
  assert.ok(svg.includes('>200%</text>') && svg.includes('x1="50%" x2="50%"'));
  assert.ok(svg.includes('<rect class="ratio-fill" width="10%"') && svg.includes('<rect class="ratio-fill" width="100%"'));
  assert.ok(svg.includes('aria-label="精细度：中转站 20 分，官方 100 分，相当于官方的 20%"'));
  assert.ok(svg.includes('<strong class="ratio-pct">200%</strong>') && svg.includes('说明文字'));
  assert.ok(!/\sstyle=/.test(svg), '站点的 CSP 不允许内联样式');
  // 横轴上限夹在 150%～300% 之间；超出的条封顶并打上标记；0 不画条
  const low = String(ratioChart([{ label: 'a', target: 1, control: 10 }]));
  assert.ok(low.includes('>150%</text>') && low.includes('x1="66.7%"'));
  const high = String(ratioChart([{ label: 'a', target: 50, control: 10 }, { label: 'b', target: 0, control: 10 }]));
  assert.ok(high.includes('>300%</text>') && high.includes('ratio-over') && high.includes('<strong class="ratio-pct">500%</strong>'));
  assert.equal((high.match(/class="ratio-fill"/g) ?? []).length, 1);
  assert.equal(String(ratioChart([{ label: 'a', target: 1, control: null }])), '');
});

test('官方状态：两种状态页的解析', () => {
  assert.deepEqual(parseStatuspage({ status: { indicator: 'none', description: 'All Systems Operational' } }), { state: 'ok', text: '正常' });
  assert.deepEqual(['minor', 'major', 'critical', 'maintenance'].map((i) => parseStatuspage({ status: { indicator: i } }).state), ['warn', 'bad', 'bad', 'info']);
  for (const junk of [null, {}, { status: {} }, { status: { indicator: 'weird' } }, 'x']) assert.deepEqual(parseStatuspage(junk), { state: 'unknown', text: '未知' });
  // Google Cloud：只看还没结束、且涉及 Gemini / Vertex AI 的事件
  assert.deepEqual(parseGcp([]), { state: 'ok', text: '正常' });
  assert.deepEqual(parseGcp([{ service_name: 'Cloud SQL', status_impact: 'SERVICE_OUTAGE' }, { service_name: 'Vertex AI', end: '2026-01-01T00:00:00Z', status_impact: 'SERVICE_OUTAGE' }]), { state: 'ok', text: '正常' });
  assert.deepEqual(parseGcp([{ service_name: 'Multiple Products', affected_products: [{ title: 'Vertex AI Search' }], status_impact: 'SERVICE_DISRUPTION' }]), { state: 'warn', text: '部分异常' });
  assert.deepEqual(parseGcp([{ service_name: 'Gemini API', severity: 'high' }, { service_name: 'Vertex AI', severity: 'low' }]), { state: 'bad', text: '服务中断' });
  assert.deepEqual(parseGcp([{ service_name: 'Google AI Studio' }]), { state: 'info', text: '有通告' });
  for (const junk of [null, {}, 'x']) assert.deepEqual(parseGcp(junk), { state: 'unknown', text: '未知' });
});

test('官方状态：缓存五分钟；过期后先给旧数据、后台刷新；查不到时沿用上一次的结果', async () => {
  let clock = 1_000_000;
  let mode = 'good';
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), ua: init.headers['User-Agent'] });
    if (mode === 'down') throw new Error('offline');
    if (mode === 'huge') return new Response('x'.repeat(5 * 1024 * 1024));
    const body = /google/.test(url) ? [] : { status: { indicator: mode === 'minor' ? 'minor' : 'none' } };
    return new Response(JSON.stringify(body));
  };
  const s = createOfficialStatus({ fetchImpl, now: () => clock });
  const first = await s.get();
  assert.deepEqual(first.items.map((x) => [x.id, x.state]), [['openai', 'ok'], ['claude', 'ok'], ['gemini', 'ok']]);
  assert.equal(first.updatedAt, new Date(1_000_000).toISOString());
  assert.deepEqual(calls.map((c) => c.url), SOURCES.map((x) => x.url));
  assert.ok(calls.every((c) => /^Mozilla\/5\.0 \(compatible; status-check\/1\.0\)$/.test(c.ua)), '只带一个通用的 UA');
  // 五分钟内：不再请求
  clock += 4 * 60_000;
  mode = 'minor';
  assert.equal((await s.get()).items[0].state, 'ok');
  assert.equal(calls.length, 3);
  // 过期：这一次先返回旧数据，同时在后台刷新；刷新完成后拿到新状态
  clock += 2 * 60_000;
  assert.equal((await s.get()).items[0].state, 'ok');
  await new Promise((r) => setTimeout(r, 30));
  const second = await s.get();
  assert.deepEqual(second.items.map((x) => x.state), ['warn', 'warn', 'ok']);
  assert.equal(calls.length, 6);
  // 状态页打不开 / 响应大得离谱：沿用上一次的结果并标记为旧数据
  for (const broken of ['down', 'huge']) {
    clock += 6 * 60_000;
    mode = broken;
    await s.get();
    await new Promise((r) => setTimeout(r, 60));
    const kept = await s.get();
    assert.deepEqual(kept.items.map((x) => [x.state, x.stale]), [['warn', true], ['warn', true], ['ok', true]], broken);
  }
  // 从来没查到过：未知
  mode = 'down';
  assert.deepEqual((await createOfficialStatus({ fetchImpl, now: () => clock }).get()).items.map((x) => [x.state, x.text]), [['unknown', '未知'], ['unknown', '未知'], ['unknown', '未知']]);
  // 关掉：不发请求
  const before = calls.length;
  assert.deepEqual(await createOfficialStatus({ enabled: false, fetchImpl }).get(), { enabled: false, updatedAt: null, items: [] });
  assert.equal(calls.length, before);
});
