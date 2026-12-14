// 渠道判定的推断逻辑：用拼出来的"事实"逐类验证结论和把握。
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeClaude, judgeDeepSeek, productAnswer, idChannel } from '../server/lib/channel.mjs';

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
