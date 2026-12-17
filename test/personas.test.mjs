// 回归测试：对着模拟中转站的各种"作弊角色"各跑一遍标准检测，确认该抓的都抓到、诚实站不被冤枉。
//   node --test test/personas.test.mjs
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockRelay } from '../mock/mock-relay.mjs';
import { runAudit } from '../server/engine/runner.mjs';

let mock;
before(async () => {
  mock = await startMockRelay();
});
after(async () => {
  await mock.close();
});

const audit = (persona, extra = {}) => runAudit({ baseUrl: mock.url(persona), apiKey: 'mock-key', model: 'claude-opus-5-5', suite: 'standard', allowPrivate: true, oracle: true, concurrency: 6, ...extra });
const ids = (r, status) => r.probes.filter((p) => p.status === status).map((p) => p.id);

describe('诚实的中转站', () => {
  it('标准检测：全部通过，100 分，未发现异常', async () => {
    const r = await audit('honest');
    assert.equal(r.status, 'done');
    assert.deepEqual(ids(r, 'fail'), []);
    assert.deepEqual(ids(r, 'warn'), []);
    assert.deepEqual(ids(r, 'error'), []);
    assert.deepEqual([r.score.total, r.verdict.level], [100, 'trusted']);
    assert.equal(r.findings.length, 0);
    // 十个领域的推理题逐题计分；渠道判定为官方 API Key，面板四栏齐全
    const quiz = r.probes.find((p) => p.id === 'identity.reasoning').quiz;
    assert.deepEqual([quiz.items.length, quiz.total, quiz.earned, quiz.possible, quiz.right], [10, 110, 110, 110, 10]);
    assert.deepEqual(quiz.items.map((q) => q.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const ch = r.probes.find((p) => p.id === 'channel.claude');
    assert.deepEqual([ch.status, ch.channel.key, ch.channel.confidence], ['pass', 'apikey', 'high']);
    assert.deepEqual(ch.channel.rows.map((x) => [x.label, x.value]), [['ccmax', '否'], ['0 注入', '是'], ['system 透传', '是'], ['现签', '是']]);
    assert.deepEqual([r.channel.kind, r.channel.key, r.channel.label], ['claude', 'apikey', '官方 API Key']);
    assert.equal(r.probes.find((p) => p.id === 'channel.deepseek').status, 'skip');
    // 图片和动图都进了报告的媒体库
    const media = Object.values(r.media);
    assert.ok(media.length >= 15);
    assert.ok(media.some((m) => m.animated && m.format === 'gif'));
    assert.ok(media.some((m) => m.animated && m.format === 'apng'));
    assert.ok(media.some((m) => m.animated && m.format === 'webp'));
  });

  it('其他厂商的模型走各自的原生协议，同样 100 分', async () => {
    for (const [model, protocol] of [['gpt-5.5', 'openai-chat'], ['gemini-3.5-flash', 'gemini']]) {
      const r = await audit('honest', { model, suite: 'quick' });
      assert.deepEqual([r.target.protocol, r.score.total, r.verdict.level], [protocol, 100, 'trusted'], model);
    }
  });

  it('DeepSeek：官方接口的特征齐全，判定为官方 API Key', async () => {
    const r = await audit('honest', { model: 'deepseek-v4-flash' });
    assert.deepEqual([r.target.protocol, r.score.total, r.verdict.level], ['openai-chat', 100, 'trusted']);
    const ch = r.probes.find((p) => p.id === 'channel.deepseek');
    assert.deepEqual([ch.status, ch.channel.key, ch.channel.confidence], ['pass', 'official', 'high']);
    assert.deepEqual(ch.channel.rows.map((x) => [x.label, x.value]), [['官方 Key', '是'], ['缓存字段', '有'], ['缓存命中', '命中'], ['响应 ID', 'UUID'], ['思考字段', 'reasoning_content'], ['Logprobs', '无'], ['参数严格', '否'], ['SSE 原生', '是']]);
    assert.deepEqual([r.channel.kind, r.channel.key], ['deepseek', 'official']);
    assert.equal(r.probes.find((p) => p.id === 'channel.claude').status, 'skip');
  });

  it('带官方对照组：两边没有差距', async () => {
    const r = await audit('honest', { suite: 'quick', control: { baseUrl: mock.url('honest'), apiKey: 'mock-key' } });
    assert.equal(r.control.ok, true);
    assert.equal(r.comparison.worse, 0);
    assert.ok(r.comparison.rows.length > 10);
  });
});

// [角色, 预期结论, 必须未通过的检测项]
const CASES = [
  ['downgrade', 'risky', ['identity.self', 'identity.reasoning']],
  ['fake-vision', 'risky', ['vision.ocr', 'vision.billing', 'anim.gif']],
  ['ocr-proxy', 'risky', ['vision.scene']],
  ['downscale', 'risky', ['vision.billing']],
  ['injector', 'risky', ['billing.injection', 'billing.inject-content']],
  ['inflator', 'risky', ['billing.inflation']],
  ['no-cache', 'caution', ['billing.cache']],
  ['fake-stream', 'caution', ['stream.realtime']],
  ['replayer', 'risky', ['sec.replay']],
  ['nosystem', 'risky', ['cap.system']],
  ['truncator', 'risky', ['cap.multiturn', 'cap.maxtokens']],
  ['adware', 'risky', ['sec.tamper']],
  ['forged-sig', 'risky', ['cap.signature']],
  ['leaky', 'caution', ['sec.leak']],
  ['lax', 'caution', ['cap.strict', 'cap.stop']],
  ['kiro', 'risky', ['channel.claude', 'billing.injection', 'billing.inject-content', 'cap.thinking']],
];

describe('作弊的中转站', { concurrency: 3 }, () => {
  for (const [persona, level, mustFail] of CASES) {
    it(`${persona} → ${level}`, async () => {
      const r = await audit(persona);
      const failed = ids(r, 'fail');
      for (const id of mustFail) assert.ok(failed.includes(id), `${persona}: ${id} 应当未通过，实际未通过的是 ${failed.join(', ') || '（无）'}`);
      assert.equal(r.verdict.level, level, `${persona}: 结论 ${r.verdict.level}，发现：${r.findings.map((f) => f.text).join(' | ')}`);
      assert.ok(r.score.total < 95, `${persona}: 有问题的站不应该拿到 S`);
      if (level === 'risky') assert.ok(r.score.total <= 59);
    });
  }

  it('ccmax：订阅号池只加了一句身份设定 → 渠道一栏判出 ccmax，结论是存在疑点而不是高风险', async () => {
    const r = await audit('ccmax');
    const ch = r.probes.find((p) => p.id === 'channel.claude');
    assert.deepEqual([ch.status, ch.channel.key, ch.channel.confidence], ['warn', 'ccmax', 'high']);
    assert.deepEqual(ch.channel.rows.map((x) => [x.label, x.value]), [['ccmax', '是'], ['0 注入', '否'], ['system 透传', '是'], ['现签', '是']]);
    const content = r.probes.find((p) => p.id === 'billing.inject-content');
    assert.deepEqual([content.status, content.critical], ['fail', false]);
    assert.equal(r.probes.find((p) => p.id === 'billing.injection').status, 'pass', '一句话的量在协议封装的范围内，注入大小一项照常通过');
    assert.deepEqual([r.verdict.level, r.findings.some((f) => f.critical)], ['caution', false]);
    assert.ok(r.score.total < 95 && r.score.total >= 60);
    assert.equal(r.channel.key, 'ccmax');
  });

  it('kiro：渠道判为 IDE 逆向，面板里 ccmax 为否、现签为否', async () => {
    const r = await audit('kiro');
    const ch = r.probes.find((p) => p.id === 'channel.claude').channel;
    assert.deepEqual([ch.key, ch.label, ch.confidence], ['ide', 'IDE 逆向渠道（Kiro）', 'high']);
    assert.deepEqual(ch.rows.map((x) => x.value), ['否', '否', '是', '否']);
  });

  it('ds-proxy：第三方托管的 DeepSeek 冒充官方接口 → 判出非官方', async () => {
    const r = await audit('ds-proxy', { model: 'deepseek-v4-flash' });
    const ch = r.probes.find((p) => p.id === 'channel.deepseek');
    assert.deepEqual([ch.status, ch.channel.key], ['warn', 'thirdparty']);
    assert.deepEqual(ch.channel.rows.map((x) => x.value), ['否', '无', '未命中', 'chatcmpl-…', '混在正文里', '无', '否', '否']);
    assert.equal(r.verdict.level, 'caution');
  });

  it('降级站：十道推理题只拿到 22 / 110 分', async () => {
    const r = await audit('downgrade', { only: ['identity.reasoning'] });
    const p = r.probes.find((x) => x.id === 'identity.reasoning');
    assert.deepEqual([p.status, p.quiz.earned, p.quiz.possible, p.quiz.right, p.quiz.judged], ['fail', 22, 110, 2, 10]);
    assert.deepEqual(p.quiz.items.filter((q) => q.state === 'right').map((q) => q.title), ['分糖果', '取子博弈']);
    assert.deepEqual(p.table.rows[0].slice(0, 3), ['Q1 · 真假口供', '逻辑推断', '0 / 10']);
  });

  it('all-frames：动图被逐帧读出，标为存疑而不是未通过', async () => {
    const r = await audit('all-frames');
    assert.deepEqual(ids(r, 'fail'), []);
    for (const id of ['anim.gif', 'anim.apng', 'anim.webp']) assert.ok(ids(r, 'warn').includes(id), id);
    assert.equal(r.verdict.level, 'caution');
  });

  it('flaky：靠自动重试才跑完的站，成功率一项不通过', async () => {
    const r = await audit('flaky');
    assert.ok(ids(r, 'fail').includes('stab.success'));
    assert.notEqual(r.verdict.level, 'trusted');
  });

  it('对照组不会替作弊的站开脱', async () => {
    const r = await audit('fake-vision', { suite: 'quick', control: { baseUrl: mock.url('honest'), apiKey: 'mock-key' } });
    assert.ok(r.comparison.worse >= 2);
    assert.equal(r.probes.find((p) => p.id === 'vision.ocr').excused, undefined);
    assert.equal(r.verdict.level, 'risky');
  });
});

describe('绘图对比（实验项）', () => {
  const draw = (persona, extra = {}) => audit(persona, { suite: 'draw', ...extra });
  const official = () => ({ control: { baseUrl: mock.url('honest'), apiKey: 'mock-key' } });
  const svgOf = (r, key) => Buffer.from(r.media[key].data, 'base64').toString('utf8');

  it('诚实站 + 官方对照：两幅画处在同一水平，两边的画作都进了报告', async () => {
    const r = await draw('honest', official());
    assert.deepEqual([r.status, r.suite, r.verdict.level, r.verdict.label], ['done', 'draw', 'trusted', '画作相当']);
    assert.deepEqual(r.probes.map((p) => [p.id, p.status]), [['draw.static', 'pass'], ['draw.motion', 'pass']]);
    assert.deepEqual(r.dimensions.map((d) => d.id), ['draw']);
    for (const p of r.probes) {
      assert.ok(p.ratio > 0.7 && p.ratio < 1.45, `${p.id} 的比例 ${p.ratio}`);
      assert.deepEqual([p.codeOk, p.warnBelow], [true, 0.4]);
      assert.deepEqual([r.media[p.art].kind, r.media[p.art].mime], ['artwork', 'image/svg+xml']);
      assert.ok(p.control.art.startsWith('c:') && r.media[p.control.art]);
      const svg = svgOf(r, p.art);
      assert.match(svg, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      assert.ok(svg.includes(p.code) && !/<script|\son[a-z]+=/i.test(svg));
    }
    assert.equal(r.probes[0].metrics.animations, 0);
    assert.ok(r.probes[1].metrics.animations >= 3, '循环动画至少三处在动');
    assert.equal(r.comparison.totals.probes, 2);
    assert.equal(r.findings.length, 0);
    // 报告正文：两边的画以 data: 图片并排，结论注明"只代表画作这一项"
    const { renderReport } = await import('../web/assets/report-view.mjs');
    const page = String(renderReport(r, { siteName: '测试站' }));
    assert.equal((page.match(/<img src="data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+" alt="/g) ?? []).length, 4);
    assert.ok(page.includes('画作相当') && page.includes('这只说明画作这一项没有看出差别') && page.includes('低于 40% 记为存疑'));
    assert.ok(!page.includes('sec-signals') && !/<script|\sstyle=/i.test(page));
    assert.equal((page.match(/class="ratio" data-reveal/g) ?? []).length, 2, '每幅画一张"相对官方的比例"图');
  });

  it('降级站：画得明显更简单 → 存疑；再差也只到"存在疑点"', async () => {
    const r = await draw('downgrade', official());
    assert.deepEqual(r.probes.map((p) => p.status), ['warn', 'warn']);
    assert.ok(r.probes.every((p) => p.ratio < 0.4 && p.relation === 'worse' && !p.critical));
    assert.equal(r.verdict.level, 'caution');
    assert.match(r.verdict.headline, /辅助信号/);
    assert.deepEqual(r.findings.map((f) => [f.key, f.critical]), [['draw-detail', false], ['draw-detail', false]]);
    assert.equal(r.comparison.worse, 2);
    assert.deepEqual(r.signals, [], '画得慢一点的小模型不该被当成回放');
  });

  it('回放站：画面里没有本次的校验码；两幅画都是瞬间返回 → 请求流水里的确凿证据，高风险', async () => {
    const r = await draw('replayer', official());
    assert.deepEqual(r.probes.map((p) => [p.status, p.codeOk]), [['warn', false], ['warn', false]]);
    assert.deepEqual(r.signals.map((x) => x.code), ['impossible_speed']);
    assert.deepEqual(r.findings.map((f) => [f.key ?? f.code, f.critical]), [['impossible_speed', true], ['draw-code', false], ['draw-code', false]]);
    assert.deepEqual([r.verdict.level, r.verdict.label], ['risky', '高风险']);
    assert.match(r.verdict.headline, /请求流水里有 1 项确凿的异常证据（长回答瞬间返回）/);
    // 这条证据不在画面里：报告正文和 Markdown 都要单独把它列出来
    const { renderReport } = await import('../web/assets/report-view.mjs');
    const { renderMarkdown } = await import('../server/report/markdown.mjs');
    const page = String(renderReport(r, { siteName: '测试站' }));
    assert.ok(page.includes('id="sec-signals"') && page.includes('<strong>长回答瞬间返回</strong>') && page.includes('高风险'));
    const md = renderMarkdown(r, { siteName: '测试站' });
    assert.match(md, /## 请求流水里的异常\n\n[^\n]+\n\n- \*\*\[确凿\]\*\* 长回答瞬间返回：/);
    assert.match(md, /## 结论：高风险/);
    // 只画一幅时凑不够"两次以上"的门槛：单凭画作，最多到"存在疑点"
    const one = await draw('replayer', { ...official(), only: ['draw.static'] });
    assert.deepEqual([one.signals.length, one.verdict.level, one.findings.map((f) => f.key).join()], [0, 'caution', 'draw-code']);
    assert.match(one.verdict.headline, /没有本次的校验码.*。画作只是辅助信号/);
    assert.ok(!one.verdict.headline.includes('。。'));
  });

  it('没有官方对照：只展示、不判定；可以只画一种', async () => {
    const r = await draw('downgrade', { only: ['draw.motion'] });
    assert.deepEqual(r.probes.map((p) => [p.id, p.status, p.score]), [['draw.motion', 'info', null]]);
    assert.deepEqual([r.verdict.level, r.verdict.label, r.score.total], ['unknown', '仅展示', null]);
    assert.deepEqual(Object.keys(r.media), ['draw.motion#art']);
    assert.equal(r.comparison, null);
  });

  it('不进任何套餐：63 项检测和三个套餐的内容不变', async () => {
    const { selectProbes, estimateCost } = await import('../server/engine/runner.mjs');
    const { ALL_PROBES, LAB_PROBES } = await import('../server/probes/index.mjs');
    assert.deepEqual([ALL_PROBES.length, LAB_PROBES.length], [63, 2]);
    for (const suite of ['quick', 'standard', 'deep']) assert.ok(!selectProbes(suite).some((d) => d.group === 'draw'), suite);
    assert.deepEqual(selectProbes('draw').map((d) => d.id), ['draw.static', 'draw.motion']);
    assert.deepEqual(selectProbes('draw', null, ['draw.static']).map((d) => d.id), ['draw.static']);
    assert.equal(estimateCost('draw').probes, 2);
  });
});

describe('检测无法进行的情况', () => {
  it('内网地址默认被拦截', async () => {
    const r = await runAudit({ baseUrl: mock.url('honest'), apiKey: 'k', model: 'claude-opus-5-5', suite: 'quick' });
    assert.equal(r.status, 'failed');
    assert.match(r.failure.reason, /不允许访问|已拦截/);
    assert.equal(r.probes.length, 0);
  });

  it('连不上的主机', async () => {
    const r = await runAudit({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'claude-opus-5-5', suite: 'quick', allowPrivate: true, timeoutSec: 5 });
    assert.equal(r.status, 'failed');
    assert.equal(r.verdict.level, 'failed');
  });

  it('中途取消', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const r = await audit('honest', { suite: 'deep', signal: ac.signal });
    assert.equal(r.status, 'cancelled');
  });
});
