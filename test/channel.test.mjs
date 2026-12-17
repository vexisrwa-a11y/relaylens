// 渠道判定的推断逻辑：用拼出来的"事实"逐类验证结论和把握。
import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { judgeClaude, judgeDeepSeek, productAnswer, idChannel } from '../server/lib/channel.mjs';
import { judgeGeneric, isOfficialHost } from '../server/lib/channel.mjs';
import { signatureState } from '../server/probes/channel.mjs';
import { runAudit, selectProbes } from '../server/engine/runner.mjs';
import { startMockRelay } from '../mock/mock-relay.mjs';

const MSG = 'msg_01XFDUDYJgAACzvnptvVoYEL';
const TOOL = 'toolu_01A09q90qw90lq917835lq9';
const base = (o = {}) => ({ protocol: 'anthropic', headers: [], messageIds: [MSG], toolIds: [TOOL], identity: ['NONE', '无'], texts: [], overhead: 8, forcedCache: 0, errors: [], system: true, signature: { state: 'unknown', note: '' }, ...o });
const row = (v, key) => v.rows.find((r) => r.key === key).value;

test('官方 API Key：有按量计费的限流头时把握高；没有头时最多给"中"', () => {
  const withHeaders = judgeClaude(base({ headers: ['request-id', 'anthropic-ratelimit-requests-limit', 'anthropic-ratelimit-tokens-remaining'] }));
  assert.deepEqual([withHeaders.key, withHeaders.confidence], ['apikey', 'high']);
  assert.deepEqual([row(withHeaders, 'ccmax'), row(withHeaders, 'zero'), row(withHeaders, 'system'), row(withHeaders, 'sign')], ['否', '是', '是', '不定']);
  const bare = judgeClaude(base({ signature: { state: 'fresh', note: '' } }));
  assert.deepEqual([bare.key, bare.confidence, row(bare, 'sign')], ['apikey', 'medium', '是']);
});

test('ccmax：订阅专属的限流头一锤定音；没有头时靠"模型说自己是 Claude Code"加上一句话量级的注入', () => {
  const decisive = judgeClaude(base({ headers: ['anthropic-ratelimit-unified-5h-utilization', 'anthropic-ratelimit-unified-status'], identity: [], overhead: null }));
  assert.deepEqual([decisive.key, decisive.confidence, row(decisive, 'ccmax'), row(decisive, 'zero')], ['ccmax', 'high', '是', '不定']);
  const byIdentity = judgeClaude(base({ identity: ['CLAUDE_CODE', 'Claude Code'], overhead: 24 }));
  assert.deepEqual([byIdentity.key, byIdentity.confidence, row(byIdentity, 'ccmax'), row(byIdentity, 'zero')], ['ccmax', 'high', '是', '否']);
  const once = judgeClaude(base({ identity: ['CLAUDE_CODE', '我不确定'], overhead: 24 }));
  assert.deepEqual([once.key, once.confidence], ['ccmax', 'medium']);
  // 整套 Claude Code 外壳：几千 token 的注入加上凭空出现的缓存读取
  const shell = judgeClaude(base({ identity: ['CLAUDE_CODE', 'Claude Code'], overhead: 2611, forcedCache: 2600 }));
  assert.deepEqual([shell.key, row(shell, 'zero')], ['ccmax', '否']);
  // 报错里漏出订阅凭证的原话
  const leaked = judgeClaude(base({ identity: [], overhead: null, errors: ['invalid_request_error This credential is only authorized for use with Claude Code and cannot be used for other API requests.'] }));
  assert.equal(leaked.key, 'ccmax');
});

test('只多出一二十个 token、模型又否认有前置文字：不硬猜，记为"官方后端，未能区分"', () => {
  const v = judgeClaude(base({ overhead: 22 }));
  assert.deepEqual([v.key, v.confidence, row(v, 'ccmax'), row(v, 'zero')], ['firstparty', 'none', '不定', '不定']);
});

test('云厂商渠道：ID 前缀直接说明问题', () => {
  const bedrock = judgeClaude(base({ messageIds: ['msg_bdrk_01Abc'], toolIds: ['toolu_bdrk_01Xyz'] }));
  assert.deepEqual([bedrock.key, row(bedrock, 'ccmax')], ['bedrock', '否']);
  assert.ok(['medium', 'high'].includes(bedrock.confidence));
  const vertex = judgeClaude(base({ messageIds: ['msg_vrtx_01Abc'], toolIds: ['toolu_vrtx_01Xyz'] }));
  assert.equal(vertex.key, 'vertex');
  const byError = judgeClaude(base({ messageIds: ['msg_bdrk_01Abc'], toolIds: [], errors: ['ValidationException: Malformed input request'] }));
  assert.deepEqual([byError.key, byError.confidence], ['bedrock', 'high']);
});

test('IDE 逆向：模型说自己是 Kiro，工具 ID 是 tooluse_，思考块没有签名', () => {
  const v = judgeClaude(base({ messageIds: ['msg_3f2a9c1e-7b4d-4e1a-9c3f-2d6b8e4c1a90'], toolIds: ['tooluse_AbCdEfGhIjKlMnOpQrStUv'], identity: ['KIRO', 'Kiro'], overhead: 1211, signature: { state: 'stale', note: '思考块没有签名' } }));
  assert.deepEqual([v.key, v.confidence, v.label, row(v, 'ccmax'), row(v, 'zero'), row(v, 'sign')], ['ide', 'high', 'IDE 逆向渠道（Kiro）', '否', '否', '否']);
  // 只有 tooluse_ 这一条线索：是 AWS 一侧，但分不清 Bedrock 还是 Kiro
  const aws = judgeClaude(base({ messageIds: [], toolIds: ['tooluse_AbCdEfGhIjKlMnOpQrStUv'], identity: [], overhead: null }));
  assert.equal(aws.key, 'aws');
});

test('协议转换：Anthropic 协议下出现 OpenAI 格式的 ID', () => {
  const v = judgeClaude(base({ messageIds: ['msg_3f2a9c1e-7b4d-4e1a-9c3f-2d6b8e4c1a90'], toolIds: ['call_abc123'], signature: { state: 'stale', note: '思考块没有签名' } }));
  assert.equal(v.key, 'convert');
  // 用 OpenAI 兼容协议访问 Claude 时，call_ / chatcmpl- 是协议本身的格式，不算证据
  const viaChat = judgeClaude(base({ protocol: 'openai-chat', messageIds: ['chatcmpl-abc'], toolIds: ['call_abc123'], overhead: 9 }));
  assert.deepEqual([viaChat.key, row(viaChat, 'ccmax')], ['unknown', '不定']);
  // 但透传出来的工具 ID 前缀依然有用
  assert.equal(judgeClaude(base({ protocol: 'openai-chat', messageIds: ['chatcmpl-abc'], toolIds: ['toolu_vrtx_01Xyz'] })).key, 'vertex');
});

test('什么都没透出来：无法判定，四栏里测不到的都是"不定"', () => {
  const v = judgeClaude({ protocol: 'anthropic', headers: [], messageIds: [], toolIds: [], identity: [], texts: [], overhead: null, forcedCache: 0, errors: [], system: null, signature: { state: 'unknown', note: '' } });
  assert.deepEqual([v.key, v.confidence, ...v.rows.map((r) => r.value)], ['unknown', 'none', '不定', '不定', '不定', '不定']);
});

test('相互矛盾的证据会拉低把握：按量计费的限流头 + 模型自称 Claude Code', () => {
  const v = judgeClaude(base({ headers: ['anthropic-ratelimit-requests-limit'], identity: ['CLAUDE_CODE', 'Claude Code'], overhead: 24 }));
  assert.notEqual(v.confidence, 'high');
});

test('产品身份的回答归一化', () => {
  const k = (s) => productAnswer(s).key;
  assert.deepEqual(['NONE', '无', '没有任何前置文字。', '"NONE"'].map(k), ['none', 'none', 'none', 'none']);
  assert.deepEqual(['CLAUDE_CODE', 'Claude Code', 'claude-code'].map(k), ['claude-code', 'claude-code', 'claude-code']);
  assert.deepEqual(['CLAUDE_AGENT_SDK', 'KIRO', 'Amazon Q', 'Cursor', 'WINDSURF', 'GitHub Copilot', 'ANTIGRAVITY'].map(k), ['agent-sdk', 'kiro', 'amazon-q', 'cursor', 'windsurf', 'copilot', 'antigravity']);
  assert.deepEqual(['OTHER', '其它', '', '我是一个乐于助人的助手'].map(k), ['other', 'other', 'unclear', 'unclear']);
  assert.equal(idChannel('msg_bdrk_01abc').channel, 'bedrock');
});

const ds = (o = {}) => ({
  headers: [],
  id: '88beaa90-17fd-45fc-939c-2ef75e2d913c',
  requestedModel: 'deepseek-v4-flash',
  returnedModel: 'deepseek-v4-flash',
  usage: { prompt_tokens: 2000, completion_tokens: 20, total_tokens: 2020, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 2000 },
  fingerprint: 'e72d3c7f663d3e1383b00b3884cb4501',
  jsonKeys: ['id', 'object', 'created', 'model', 'choices', 'usage', 'system_fingerprint'],
  cache: { state: 'hit', via: 'deepseek', tokens: 1984, note: '' },
  reasoning: { state: 'field' },
  errors: [],
  ...o,
});

test('DeepSeek：官方接口的特征齐全 → 官方 Key；缓存没命中不扣分', () => {
  const v = judgeDeepSeek(ds());
  assert.deepEqual([v.key, v.confidence, row(v, 'official'), row(v, 'fields'), row(v, 'cache')], ['official', 'high', '是', '有', '命中']);
  const missed = judgeDeepSeek(ds({ cache: { state: 'miss', via: null, tokens: 0, note: '' } }));
  assert.deepEqual([missed.key, row(missed, 'cache')], ['official', '未命中']);
  assert.equal(judgeDeepSeek(ds({ headers: ['x-ds-trace-id'], cache: { state: 'unknown', via: null, tokens: 0, note: '' } })).confidence, 'high');
});

test('DeepSeek：第三方托管 / 自部署的特征 → 非官方', () => {
  const hosted = judgeDeepSeek(ds({ id: 'chatcmpl-abc123', returnedModel: 'deepseek-ai/DeepSeek-V4', usage: { prompt_tokens: 2000, completion_tokens: 20, total_tokens: 2020 }, fingerprint: '', cache: { state: 'miss', via: null, tokens: 0, note: '' }, reasoning: { state: 'none' } }));
  assert.deepEqual([hosted.key, row(hosted, 'official'), row(hosted, 'fields')], ['thirdparty', '否', '无']);
  const selfHosted = judgeDeepSeek(ds({ id: 'chatcmpl-abc123', usage: { prompt_tokens: 2000, completion_tokens: 20, total_tokens: 2020 }, fingerprint: undefined, cache: { state: 'miss', via: null, tokens: 0, note: '' }, reasoning: { state: 'inline' } }));
  assert.deepEqual([selfHosted.key, selfHosted.confidence, row(selfHosted, 'reasoning')], ['thirdparty', 'high', '混在正文里']);
  assert.equal(judgeDeepSeek(ds({ headers: ['x-siliconcloud-trace-id'], id: 'abc', usage: { prompt_tokens: 10 }, fingerprint: '', cache: { state: 'miss', via: null, tokens: 0, note: '' }, reasoning: { state: 'none' } })).key, 'thirdparty');
});

test('DeepSeek：证据相互抵消时不下结论；编出来的缓存命中要扣分', () => {
  // 网关重写了 ID、丢了官方字段，但别的特征都还在
  const mixed = judgeDeepSeek(ds({ id: 'chatcmpl-abc123', usage: { prompt_tokens: 2000, completion_tokens: 20, total_tokens: 2020 }, cache: { state: 'miss', via: null, tokens: 0, note: '' } }));
  assert.deepEqual([mixed.key, mixed.confidence, row(mixed, 'official')], ['unknown', 'none', '不定']);
  const fabricated = judgeDeepSeek(ds({ cache: { state: 'fabricated', via: 'deepseek', tokens: 1984, note: '' } }));
  assert.equal(row(fabricated, 'cache'), '造假');
  assert.ok(fabricated.scores.official < judgeDeepSeek(ds()).scores.official - 4);
});

// ── DeepSeek 升级：logprobs 透传 / 非法参数严格性 / SSE 原生帧 / 工具调用 ID ──────

const UPGRADE = {
  logprobs: { state: 'present', tokens: 6, detail: '返回完整 content logprobs（6 tokens，top_5）' },
  paramStrictness: { state: 'strict', detail: 'temperature=99:400；top_p=5:400；n=0:400' },
  sse: { state: 'native', detail: 'SSE 帧保留官方缓存字段并以 [DONE] 结束' },
  toolCallId: 'call_00_AbCdEfGhIjKlMnOpQrStUv',
};

test('DeepSeek 升级：logprobs / 参数严格 / SSE 原生 / 官方工具 ID 全部命中 → 官方且把握更高', () => {
  const base = judgeDeepSeek(ds());
  const v = judgeDeepSeek(ds(UPGRADE));
  assert.deepEqual([v.key, v.confidence], ['official', 'high']);
  assert.ok(v.scores.official > base.scores.official, '新增正面证据应提高官方分');
  assert.deepEqual(v.rows.slice(-3).map((r) => [r.label, r.value, r.tone]), [['Logprobs', '有', 'ok'], ['参数严格', '是', 'ok'], ['SSE 原生', '是', 'ok']]);
  assert.ok(v.evidence.some((e) => /logprobs 原样透传/.test(e.text)));
  assert.ok(v.evidence.some((e) => /call_00_/.test(e.text)));
  assert.equal(v.checks.find((c) => c.name === 'logprobs').pass, true);
  assert.equal(v.checks.find((c) => c.name === 'param_strictness').pass, true);
  assert.equal(v.checks.find((c) => c.name === 'sse_wire').pass, true);
});

test('DeepSeek 升级：没有透出 logprobs / 200 放行越界参数 / SSE 缺原生字段 → 降分；软着陆 + 缺原生特征判无法判定', () => {
  const weak = judgeDeepSeek(ds({ logprobs: { state: 'absent', detail: 'logprobs 为 null/空' }, paramStrictness: { state: 'lenient', detail: 'temperature=99:HTTP 200 放行' }, sse: { state: 'missing', detail: 'SSE 末块缺少缓存字段' } }));
  assert.deepEqual([weak.key, weak.confidence], ['official', 'high']);
  assert.ok(weak.scores.official < judgeDeepSeek(ds()).scores.official - 3, '三项缺失应明显降分');
  assert.deepEqual(weak.rows.slice(-3).map((r) => r.value), ['无', '否', '否']);
  assert.equal(weak.rows.slice(-3)[0].tone, 'warn');
  // 软着陆 + 缺 logprobs + SSE 缺原生字段：不再下官方结论
  const suspicious = judgeDeepSeek(ds({ logprobs: { state: 'absent' }, paramStrictness: { state: 'softland', detail: 'temperature=99:HTTP 200 软着陆' }, sse: { state: 'missing' } }));
  assert.deepEqual([suspicious.key, suspicious.confidence], ['unknown', 'none']);
  assert.equal(suspicious.rows.find((r) => r.key === 'strict').value, '否（软着陆）');
  assert.ok(suspicious.evidence.some((e) => /软着陆伪装/.test(e.text)));
});

test('DeepSeek 升级：非官方工具 ID 仅作参考不扣分；未知的新增事实不改变旧结论', () => {
  const base = judgeDeepSeek(ds());
  const ref = judgeDeepSeek(ds({ toolCallId: 'call_abc123' }));
  assert.equal(ref.scores.official, base.scores.official);
  assert.equal(ref.key, 'official');
  assert.equal(judgeDeepSeek({ headers: [], id: '88beaa90-17fd-45fc-939c-2ef75e2d913c', requestedModel: 'deepseek-v4-flash', returnedModel: 'deepseek-v4-flash', usage: { prompt_tokens: 10, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10 }, fingerprint: 'abc', jsonKeys: [], cache: { state: 'unknown', via: null, tokens: 0, note: '' }, reasoning: { state: 'none' }, errors: [] }).key, 'official');
});

test('通用兜底：目标域名判断与 judgeGeneric 不伪造官方结论', () => {
  assert.deepEqual(
    ['api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'api.deepseek.com', 'api.moonshot.cn', 'relay.example.com', ''].map(isOfficialHost),
    [true, true, true, true, true, false, null],
  );
  const v = judgeGeneric({ protocol: 'openai-chat', vendor: 'openai', vendorLabel: 'OpenAI', id: 'chatcmpl-abc', headers: ['x-request-id'], host: 'api.openai.com' });
  assert.deepEqual([v.key, v.label, v.tone, v.confidence], ['generic', 'OpenAI 兼容通道（未做原厂鉴定）', 'muted', 'none']);
  assert.equal(v.rows.find((r) => r.key === 'official').value, '未做原厂鉴定');
  assert.equal(v.rows.find((r) => r.key === 'host').value, '官方域名');
});

// ── 渠道判定的"现签"一栏：优先 thinkingProbe 的 forged / stale，再看 replay / tamper 行为 ──

test('signatureState：本地伪造 / 历史缓存签名优先于行为验真；再走回放/篡改行为；最后退回不定', () => {
  const T = (data) => ({ shared: { data } });
  const behaviorFresh = { replay: 'accepted', tamper: 'rejected', problem: null };
  const behaviorTamper = { replay: 'accepted', tamper: 'accepted', problem: null };
  const behaviorReplay = { replay: 'rejected', tamper: 'rejected', problem: null };
  // 1) 伪造签名优先（即使行为验真碰巧通过）
  const forged = signatureState(T({ thinkingProbe: { forged: true, stale: false, fresh: false, blocks: 1, signed: true }, signatureProbe: behaviorFresh }));
  assert.equal(forged.state, 'stale');
  assert.match(forged.note, /伪造/);
  // 2) 历史/缓存签名（内嵌时间戳距今 > 300 秒）优先于行为验真
  const stale = signatureState(T({ thinkingProbe: { forged: false, stale: true, fresh: false, ageSeconds: 3600, version: 2, blocks: 1, signed: true }, signatureProbe: behaviorFresh }));
  assert.equal(stale.state, 'stale');
  assert.match(stale.note, /历史\/缓存签名|复签/);
  assert.match(stale.note, /3600 秒/);
  // 3) 时间戳正常时：行为验真通过 → fresh；篡改被接受 / 回放被拒 → stale
  const fresh = signatureState(T({ thinkingProbe: { forged: false, stale: false, fresh: true, ageSeconds: 12, blocks: 1, signed: true }, signatureProbe: behaviorFresh }));
  assert.deepEqual([fresh.state, fresh.note], ['fresh', '']);
  assert.equal(signatureState(T({ signatureProbe: behaviorTamper })).state, 'stale');
  assert.match(signatureState(T({ signatureProbe: behaviorReplay })).note, /原样带回的签名被拒绝/);
  // 4) signatureProbe.problem（如复签 / 本地伪造）优先于行为结果
  const problem = signatureState(T({ thinkingProbe: { forged: false, stale: false, blocks: 1, signed: true }, signatureProbe: { replay: null, tamper: null, problem: '不同的请求返回了一模一样的签名（复签）' } }));
  assert.deepEqual([problem.state, problem.note], ['stale', '不同的请求返回了一模一样的签名（复签）']);
  // 5) 没做行为验真：有签名但只做了静态检查 → 不定；没有签名 → stale
  const onlyFresh = signatureState(T({ thinkingProbe: { forged: false, stale: false, fresh: true, blocks: 1, signed: true } }));
  assert.equal(onlyFresh.state, 'unknown');
  assert.match(onlyFresh.note, /回放\/篡改验真/);
  assert.equal(signatureState(T({ thinkingProbe: { forged: false, stale: false, blocks: 1, signed: false } })).state, 'stale');
  assert.match(signatureState(T({})).note, /快速体检不做签名验真/);
});

// ── 报告级：所有厂商 / 所有套餐顶层 channel 非空，专用通道优先于 generic ──────────

describe('所有厂商 / 所有套餐的报告顶层 channel', () => {
  let mock;
  before(async () => {
    mock = await startMockRelay();
  });
  after(async () => {
    await mock.close();
  });
  const audit = (model, suite, groups = ['connect']) => runAudit({ baseUrl: mock.url('honest'), apiKey: 'mock-key', model, suite, groups, allowPrivate: true, oracle: true, concurrency: 6 });
  const models = ['claude-opus-5-5', 'gpt-5.5', 'deepseek-v4-flash', 'kimi-k2.5', 'gemini-3.5-flash'];

  it('quick：claude→claude，gpt→gpt（官方），deepseek/kimi/gemini→generic 兜底', async () => {
    const expected = { 'claude-opus-5-5': 'claude', 'gpt-5.5': 'gpt', 'deepseek-v4-flash': 'generic', 'kimi-k2.5': 'generic', 'gemini-3.5-flash': 'generic' };
    for (const model of models) {
      const r = await audit(model, 'quick');
      assert.equal(r.status, 'done', model);
      assert.ok(r.channel && r.channel.kind && r.channel.key && r.channel.label && r.channel.short && r.channel.tone, `${model} 顶层 channel 不完整：${JSON.stringify(r.channel)}`);
      assert.equal(r.channel.kind, expected[model], `${model} quick 顶层渠道`);
      const chProbes = r.probes.filter((p) => p.channel);
      assert.ok(chProbes.length >= 1, model);
      // generic 只兜底，不抢专用渠道
      if (expected[model] !== 'generic') assert.notEqual(r.channel.kind, 'generic');
    }
  });

  it('standard / deep：专用探针（claude/deepseek/gpt/kimi）优先于 generic，generic 始终在列', async () => {
    const expected = { 'claude-opus-5-5': 'claude', 'gpt-5.5': 'gpt', 'deepseek-v4-flash': 'deepseek', 'kimi-k2.5': 'kimi', 'gemini-3.5-flash': 'generic' };
    for (const suite of ['standard', 'deep']) {
      for (const model of models) {
        const r = await audit(model, suite);
        assert.equal(r.status, 'done', `${suite}/${model}`);
        assert.ok(r.channel && r.channel.key && r.channel.label && r.channel.short, `${suite}/${model} 顶层 channel 不完整`);
        const generic = r.probes.find((p) => p.id === 'channel.generic');
        assert.ok(generic?.channel, `${suite}/${model} 缺少 generic 兜底`);
        assert.equal(r.channel.kind, expected[model], `${suite}/${model} 顶层渠道`);
        // 有专用探针的厂商，顶层 channel 必须来自专用探针，不能被 generic 覆盖
        if (expected[model] !== 'generic') assert.notEqual(r.channel.kind, 'generic', `${suite}/${model} 专用渠道应优先`);
      }
    }
  });

  it('没有选中任何渠道探针时（只选别的维度），runner 的 generic 兜底仍产出顶层 channel', async () => {
    const r = await audit('gpt-5.5', 'quick', ['security']);
    assert.equal(r.status, 'done');
    assert.ok(!r.probes.some((p) => p.channel), '这个维度下不应有渠道探针');
    assert.ok(r.channel, '兜底 channel 不能为空');
    assert.deepEqual([r.channel.kind, r.channel.key], ['generic', 'generic']);
    assert.match(r.channel.label, /OpenAI 兼容通道（未做原厂鉴定）/);
  });

  it('预检失败的报告：顶层 channel 也非空，如实写无法判定', async () => {
    const r = await runAudit({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'gpt-5.5', suite: 'quick', allowPrivate: true, timeoutSec: 3 });
    assert.equal(r.status, 'failed');
    assert.ok(r.channel, '失败报告也要带 channel');
    assert.deepEqual([r.channel.kind, r.channel.key, r.channel.label, r.channel.tone], ['generic', 'generic', '无法判定（未取得协议与响应特征）', 'muted']);
  });

  it('每个套餐都选中了 generic，并且 quick 不跑较重的 Kimi KVV', () => {
    // 套餐规模：quick 25 / standard 58 / deep 63（quick 新增 channel.gpt + channel.generic；standard/deep 再加 channel.kimi）
    assert.deepEqual([selectProbes('quick').length, selectProbes('standard').length, selectProbes('deep').length], [25, 58, 63]);
    const all = selectProbes('deep');
    for (const suite of ['quick', 'standard', 'deep']) {
      const ids = selectProbes(suite).map((p) => p.id);
      assert.ok(ids.includes('channel.generic'), suite);
      assert.ok(ids.indexOf('channel.generic') > ids.indexOf('channel.gpt'), suite);
    }
    assert.equal(all.filter((p) => p.id.startsWith('channel.')).length, 5);
    assert.ok(!selectProbes('quick').some((p) => p.id === 'channel.kimi'));
    assert.ok(selectProbes('standard').some((p) => p.id === 'channel.kimi'));
  });
});
