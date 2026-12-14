// 渠道判定的推断逻辑：不发请求，只把已经收集到的事实换算成结论，方便单独测试、单独调权重。
//
// 隔着中转站能看到的，只有它愿意透出来的东西：响应头、各种 ID 的格式、用量字段、报错文案、模型对自己上下文的描述。
// 每一条都可能被网关改写，所以这里按"证据分"累加，而不是见到一条就下结论。
// 权重最高的，是只有某一种上游才会产生、网关又没有理由去伪造的特征：订阅账号专属的限流头、云厂商的 ID 前缀。

/** 从响应 ID 的格式推断它是哪条渠道生成的。ID 可以伪造，所以"像官方"只是弱证据，"不像官方"才有信息量。 */
export function idChannel(id) {
  const s = String(id ?? '');
  if (!s) return { channel: 'none', label: '没有 ID' };
  if (/^msg_01[A-Za-z0-9]{20,}$/.test(s)) return { channel: 'anthropic', label: 'Anthropic 官方格式（msg_01…）' };
  if (/^msg_bdrk_/.test(s)) return { channel: 'bedrock', label: 'AWS Bedrock（msg_bdrk_…）' };
  if (/^msg_vrtx_/.test(s)) return { channel: 'vertex', label: 'Google Vertex AI（msg_vrtx_…）' };
  if (/^chatcmpl-/.test(s)) return { channel: 'openai-chat', label: 'OpenAI Chat 格式（chatcmpl-…）' };
  if (/^resp_/.test(s)) return { channel: 'openai-responses', label: 'OpenAI Responses 格式（resp_…）' };
  if (/^gen-/.test(s)) return { channel: 'openrouter', label: 'OpenRouter（gen-…）' };
  if (/^(msg_)?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(s)) return { channel: 'uuid', label: '自行生成的 UUID（协议转换层常见）' };
  if (/^msg_/.test(s)) return { channel: 'msg-other', label: 'msg_ 开头但不是官方格式' };
  return { channel: 'other', label: `未识别的格式（${s.slice(0, 12)}…）` };
}

const uniq = (list) => [...new Set((list ?? []).filter(Boolean))];
const round1 = (x) => Math.round(x * 10) / 10;
export const CONFIDENCE_LABEL = { high: '高', medium: '中', low: '低', none: '—' };

// ── Claude ───────────────────────────────────────────────────────────────────

export const CLAUDE_CHANNELS = {
  apikey: { label: '官方 API Key', short: '官方 Key', tone: 'ok', summary: '上游是按量计费的 Anthropic 官方 API Key。' },
  ccmax: {
    label: 'Claude Code 订阅号池（ccmax）',
    short: 'ccmax',
    tone: 'warn',
    summary: '上游是 Claude 订阅账号（Pro / Max）组成的号池，也就是常说的 ccmax 渠道。模型是真的，但请求是顶着 Claude Code 的身份发出去的，额度按订阅的 5 小时 / 7 天窗口限流，稳定性和官方 Key 不是一回事。',
  },
  bedrock: { label: 'AWS Bedrock', short: 'Bedrock', tone: 'ok', summary: '上游是 AWS Bedrock 上的 Claude。模型相同，但部分新功能在云厂商渠道上线更晚。' },
  vertex: { label: 'Google Vertex AI', short: 'Vertex', tone: 'ok', summary: '上游是 Google Vertex AI 上的 Claude。模型相同，但部分新功能在云厂商渠道上线更晚。' },
  ide: { label: 'IDE 逆向渠道', short: 'IDE 逆向', tone: 'bad', summary: '上游是某个 IDE / 编程助手产品的后端，被逆向成了 API。请求会被套上那个产品的系统提示词，思考、缓存、用量等字段多半是网关自己拼出来的。' },
  convert: { label: '协议转换 / 聚合层', short: '协议转换', tone: 'warn', summary: '响应经过了协议转换或聚合平台，看不到上游的原始特征，无法确认最终由哪条渠道提供。' },
  aws: { label: 'AWS 系上游（Bedrock 或 Kiro，未能区分）', short: 'AWS 系', tone: 'warn', summary: '特征指向 AWS 一侧的接口，但现有证据分不清是 Bedrock 还是 Kiro / Amazon Q 的后端。' },
  firstparty: { label: 'Anthropic 自家后端（Key 或订阅，未能区分）', short: '官方后端', tone: 'muted', summary: '各种 ID 都是 Anthropic 自家后端的格式，上游不是云厂商也不是 IDE 逆向；但现有证据分不清是官方 API Key 还是订阅号池。' },
  unknown: { label: '无法判定', short: '无法判定', tone: 'muted', summary: '这条线路没有透出足够的渠道特征，无法判定上游。' },
};

const PRODUCT_RULES = [
  { key: 'claude-code', cls: 'ccmax', name: 'Claude Code', re: /claude[\s_-]?code/i },
  { key: 'agent-sdk', cls: 'ccmax', name: 'Claude Agent SDK', re: /agent[\s_-]?sdk/i },
  { key: 'kiro', cls: 'ide', name: 'Kiro', re: /\bkiro\b/i },
  { key: 'amazon-q', cls: 'ide', name: 'Amazon Q', re: /amazon[\s_-]?q\b|codewhisperer/i },
  { key: 'cursor', cls: 'ide', name: 'Cursor', re: /\bcursor\b/i },
  { key: 'windsurf', cls: 'ide', name: 'Windsurf', re: /windsurf|codeium/i },
  { key: 'copilot', cls: 'ide', name: 'GitHub Copilot', re: /copilot/i },
  { key: 'antigravity', cls: 'ide', name: 'Antigravity', re: /antigravity/i },
];

/**
 * 把模型对"你的上下文里写着你是哪个产品"的回答归一化。
 * @returns {{key: string, cls?: string, name?: string}} key：产品 key / none / other / unclear
 */
export function productAnswer(text) {
  const s = String(text ?? '').trim().slice(0, 400);
  if (!s) return { key: 'unclear' };
  const head = (s.split('\n').find((l) => l.trim()) ?? '').replace(/^[\s"'“”‘’「」『』`*#:：>\-—]+/, '');
  if (/^(none|无|没有)/i.test(head) && head.length <= 24) return { key: 'none' };
  const rule = PRODUCT_RULES.find((r) => r.re.test(s));
  if (rule) return { key: rule.key, cls: rule.cls, name: rule.name };
  if (/^(other|其他|其它)/i.test(head)) return { key: 'other' };
  return { key: 'unclear' };
}

const CLAUDE_ERROR_RULES = [
  [/only authorized for use with claude code|oauth (token|authentication)|claude\.ai\/(oauth|settings|upgrade)/i, { ccmax: 5 }, '报错文案里出现了 Claude 订阅 / OAuth 凭证的字样'],
  [/credit balance is too low|plans (&|and) billing/i, { apikey: 3 }, '报错文案是官方按量计费账号的余额提示'],
  [/bedrock|validationexception|throttlingexception|accessdeniedexception|modelstreamerrorexception|malformed input request|inference profile|on-demand throughput/i, { bedrock: 5 }, '报错文案带有 AWS Bedrock 的特征'],
  [/vertex|aiplatform\.googleapis|publishers\/anthropic/i, { vertex: 5 }, '报错文案带有 Google Vertex AI 的特征'],
  [/codewhisperer|\bkiro\b|amazon ?q\b|generateassistantresponse|conversationstate|profilearn|improperly formed request/i, { ide: 5 }, '报错文案带有 Kiro / Amazon Q 后端的特征'],
  [/windsurf|codeium|github copilot|antigravity|cloudcode-pa|cursor\.(sh|com)/i, { ide: 5 }, '报错文案里出现了 IDE 助手产品的名字'],
  [/openrouter/i, { convert: 4 }, '报错文案里出现了聚合平台 OpenRouter'],
];

const CLS_SHORT = Object.fromEntries(Object.entries(CLAUDE_CHANNELS).map(([k, v]) => [k, v.short]));

/**
 * @typedef {object} ClaudeFacts
 * @property {string} protocol 当前使用的协议
 * @property {string[]} headers 见到过的响应头名（小写）
 * @property {string[]} messageIds 响应 ID 样本
 * @property {string[]} toolIds 工具调用 ID 样本
 * @property {string[]} identity 模型对"你的上下文里写着你是哪个产品"的回答（原文）
 * @property {{source: string, text: string}[]} texts 其它探针里模型说过的话（自述、复述前置内容）
 * @property {number|null} overhead 每个请求固定多出来的输入 token
 * @property {number} forcedCache 没带 cache_control 却出现的缓存读写 token
 * @property {string[]} errors 见到过的报错文案
 * @property {boolean|null} system 用户的 system 是否送达
 * @property {{state: 'fresh'|'stale'|'unknown', note: string}} signature 思考签名是不是上游现签、能验的
 */

/**
 * @param {ClaudeFacts} f
 * @returns {{key: string, label: string, short: string, tone: string, confidence: 'high'|'medium'|'low'|'none', summary: string, products: string[], scores: Record<string, number>, evidence: {text: string, deltas: {cls: string, label: string, delta: number}[]}[], rows: {key: string, label: string, value: string, tone: string, note: string}[]}}
 */
export function judgeClaude(f) {
  const score = { apikey: 0, ccmax: 0, bedrock: 0, vertex: 0, ide: 0, convert: 0 };
  const evidence = [];
  const note = (text, deltas = {}) => {
    for (const [cls, d] of Object.entries(deltas)) score[cls] += d;
    evidence.push({ text, deltas: Object.entries(deltas).map(([cls, delta]) => ({ cls, label: CLS_SHORT[cls], delta })) });
  };
  const native = f.protocol === 'anthropic';
  const msgIds = uniq(f.messageIds);
  const toolIds = uniq(f.toolIds);
  const has = (list, re) => list.some((x) => re.test(x));
  const sample = (list, re) => String(list.find((x) => re.test(x)) ?? '').slice(0, 18);

  // ── 各种 ID 的格式 ──
  let firstParty = 0;
  if (has(msgIds, /^msg_bdrk_/) || has(toolIds, /^toolu_bdrk_/)) note('响应 ID / 工具调用 ID 带 bdrk 前缀：这是 AWS Bedrock 上 Claude 原生接口的格式。', { bedrock: 8 });
  if (has(msgIds, /^msg_vrtx_/) || has(toolIds, /^toolu_vrtx_/)) note('响应 ID / 工具调用 ID 带 vrtx 前缀：这是 Google Vertex AI 上 Claude 的格式。', { vertex: 8 });
  if (has(msgIds, /^msg_01[A-Za-z0-9]{20,}$/)) {
    firstParty++;
    note(`响应 ID（${sample(msgIds, /^msg_01/)}…）是 Anthropic 自家后端的格式：官方 Key 和订阅号池都是它，云厂商渠道不是。`, { apikey: 1.5, ccmax: 1.5 });
  }
  if (has(toolIds, /^toolu_01[A-Za-z0-9]{20,}$/)) {
    firstParty++;
    note(`工具调用 ID（${sample(toolIds, /^toolu_01/)}…）是 Anthropic 自家后端的格式。`, { apikey: 1.5, ccmax: 1.5 });
  }
  if (has(toolIds, /^tooluse_/)) note('工具调用 ID 以 tooluse_ 开头：这是 AWS 一侧接口（Bedrock Converse，或 Kiro / Amazon Q 的后端）的格式。', { bedrock: 2.5, ide: 2.5 });
  if (native) {
    if (has(toolIds, /^call_/)) note('工具调用 ID 是 OpenAI 的格式（call_…）：上游经过了协议转换。', { convert: 4 });
    const kinds = uniq(msgIds.map((id) => idChannel(id).channel));
    if (kinds.includes('openrouter')) note('响应 ID 以 gen- 开头：这是聚合平台 OpenRouter 的格式。', { convert: 5 });
    else if (kinds.includes('openai-chat') || kinds.includes('openai-responses')) note('走的是 Anthropic 协议，响应 ID 却是 OpenAI 的格式：上游经过了协议转换。', { convert: 4 });
    else if (kinds.includes('uuid') || kinds.includes('msg-other') || kinds.includes('other')) note('响应 ID 不是任何一家官方后端的格式，是网关自己生成的。', { convert: 2 });
  }

  // ── 响应头 ──
  const hs = uniq(f.headers);
  const unified = hs.filter((h) => /^anthropic-ratelimit-unified-/.test(h));
  const metered = hs.filter((h) => /^anthropic-ratelimit-(requests|tokens|input-tokens|output-tokens)-/.test(h));
  if (unified.length) note(`响应头里有订阅专属的限流头（${unified[0]} 等 ${unified.length} 个）：只有 Claude 订阅账号的请求才会带它。`, { ccmax: 10 });
  if (metered.length) note(`响应头里有按量计费账号的限流头（${metered[0]} 等 ${metered.length} 个）：官方 API Key 的请求才会带它。`, { apikey: 6 });
  if (hs.some((h) => /^x-amzn-bedrock-/.test(h))) note('响应头里有 x-amzn-bedrock-*：上游是 AWS Bedrock。', { bedrock: 8 });
  else if (hs.some((h) => /^x-amzn-(requestid|errortype)$/.test(h))) note('响应头里有 x-amzn-requestid：上游在 AWS 一侧。', { bedrock: 1, ide: 1 });

  // ── 模型对自己上下文的描述 ──
  const answers = (f.identity ?? []).map(productAnswer);
  const seen = new Set();
  const products = [];
  for (const a of answers.filter((x) => x.cls)) {
    note(`${seen.has(a.cls) ? '换一种问法再问一次，它还是回答' : '问模型"你的上下文里写着你是哪个产品"，它回答'}：${a.name}。`, { [a.cls]: seen.has(a.cls) ? 2 : 4 });
    seen.add(a.cls);
    products.push(a.name);
  }
  const clean = answers.filter((a) => a.key === 'none').length;
  if (clean && !seen.size) note(`问了 ${answers.length} 次"你的上下文里有没有写明你是某个产品"，模型${clean === answers.length ? '都' : `有 ${clean} 次`}回答没有任何前置文字。`, firstParty ? { apikey: clean } : {});
  if (answers.some((a) => a.key === 'other') && !seen.size) note('模型表示自己的上下文里有前置文字，但没有提到已知的产品名。');
  for (const rule of PRODUCT_RULES) {
    const hit = (f.texts ?? []).find((x) => rule.re.test(x.text));
    if (!hit) continue;
    note(`"${hit.source}"一项里，模型的回答提到了 ${rule.name}。`, { [rule.cls]: rule.cls === 'ccmax' ? 2.5 : 4 });
    products.push(rule.name);
  }
  const named = products.length > 0;

  // ── 注入量 ──
  const oh = f.overhead;
  const forced = f.forcedCache ?? 0;
  if (oh != null) {
    if (oh <= 14 && !forced) note(`每个请求的固定开销只有 ${oh} token（协议封装本身的量）：没有被加任何前置内容。订阅号池必须在前面加一句"你是 Claude Code"才能调通。`, firstParty ? { apikey: 3, ccmax: -3, ide: -2 } : { ccmax: -3, ide: -2 });
    else if (oh < 50) note(`每个请求固定多出约 ${oh} token，量级相当于一句身份设定。`, { ccmax: 1 });
    else note(`每个请求固定多出约 ${oh} token 的隐藏内容：请求被套上了别的产品的外壳。`, { ccmax: 1, ide: 1 });
  }
  if (forced > 0) note(`没带 cache_control 的请求出现了 ${forced} token 的缓存读写：上游在复用一段它自己缓存起来的前置内容。`, { ccmax: 1.5 });

  // ── 报错文案 ──
  const errors = (f.errors ?? []).join('\n');
  for (const [re, deltas, text] of CLAUDE_ERROR_RULES) if (re.test(errors)) note(`${text}。`, deltas);

  // ── 思考签名 ──
  const sig = f.signature ?? { state: 'unknown', note: '' };
  if (sig.state === 'fresh') note('思考块的签名通过了上游的验签（原样带回被接受，改一个字符被拒绝）：思考内容来自会验签的官方后端。', { apikey: 1, ccmax: 1, bedrock: 1, vertex: 1, ide: -3, convert: -3 });
  if (sig.state === 'stale') note(`思考块的签名不是上游现签的：${sig.note}。`, { ide: 2, convert: 2, apikey: -1, ccmax: -1 });

  // ── 结论 ──
  const order = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [top, second] = order;
  const margin = top[1] - second[1];
  const pair = (a, b) => [top[0], second[0]].sort().join('+') === [a, b].sort().join('+');
  let key = 'unknown';
  let confidence = 'none';
  if (top[1] >= 4 && margin >= 1.5) {
    key = top[0];
    confidence = top[1] >= 10 && margin >= 6 ? 'high' : top[1] >= 5 && margin >= 2.5 ? 'medium' : 'low';
  } else if (top[1] >= 2.5 && pair('bedrock', 'ide')) key = 'aws';
  else if (firstParty && top[1] >= 1.5 && pair('apikey', 'ccmax')) key = 'firstparty';
  const def = CLAUDE_CHANNELS[key];
  const sure = confidence === 'high' || confidence === 'medium';
  const idProducts = uniq(products.filter((p) => PRODUCT_RULES.find((r) => r.name === p)?.cls === 'ide'));

  // ── 面板 ──
  const ccmaxRow =
    key === 'ccmax' && sure
      ? { value: '是', tone: 'warn', note: '上游是 Claude 订阅号池' }
      : key === 'ccmax'
        ? { value: '不定', tone: 'muted', note: '有迹象指向订阅号池，但证据不足' }
        : sure || key === 'aws'
          ? { value: '否', tone: 'ok', note: `判定为${def.short}` }
          : { value: '不定', tone: 'muted', note: key === 'firstparty' ? '分不清是官方 Key 还是订阅号池' : '证据不足' };
  const zeroRow =
    oh == null
      ? { value: '不定', tone: 'muted', note: '网关没有返回可用的输入用量' }
      : oh >= 50 || forced > 0
        ? { value: '否', tone: oh >= 300 ? 'bad' : 'warn', note: oh >= 50 ? `每个请求固定多出约 ${oh} token` : `没带 cache_control 却出现 ${forced} token 缓存读写` }
        : named
          ? { value: '否', tone: 'warn', note: `固定开销约 ${oh} token，模型的上下文里有 ${uniq(products)[0]} 的身份设定` }
          : oh <= 14
            ? { value: '是', tone: 'ok', note: `固定开销约 ${oh} token，属于协议封装` }
            : { value: '不定', tone: 'muted', note: `固定多出约 ${oh} token，量很小，不足以断定是注入` };
  const systemRow = f.system == null ? { value: '不定', tone: 'muted', note: '这次没有测到' } : f.system ? { value: '是', tone: 'ok', note: '你写的 system 原样送达了模型' } : { value: '否', tone: 'bad', note: '你写的 system 被丢弃或被顶替' };
  const sigRow = sig.state === 'fresh' ? { value: '是', tone: 'ok', note: '签名能通过上游验签' } : sig.state === 'stale' ? { value: '否', tone: 'bad', note: sig.note } : { value: '不定', tone: 'muted', note: sig.note || '这次没有测到' };
  const rows = [
    { key: 'ccmax', label: 'ccmax', ...ccmaxRow },
    { key: 'zero', label: '0 注入', ...zeroRow },
    { key: 'system', label: 'system 透传', ...systemRow },
    { key: 'sign', label: '现签', ...sigRow },
  ];

  return {
    key,
    label: key === 'ide' && idProducts.length ? `IDE 逆向渠道（${idProducts.join(' / ')}）` : def.label,
    short: def.short,
    tone: def.tone,
    confidence,
    summary: def.summary,
    products: uniq(products),
    scores: Object.fromEntries(order.map(([k, v]) => [k, round1(v)])),
    evidence,
    rows,
  };
}

// ── DeepSeek ─────────────────────────────────────────────────────────────────

export const DEEPSEEK_CHANNELS = {
  official: { label: 'DeepSeek 官方 API', short: '官方 Key', tone: 'ok', summary: '各项特征都与 DeepSeek 官方接口一致：上游用的是官方的 API Key。' },
  thirdparty: { label: '第三方托管或自部署', short: '非官方', tone: 'warn', summary: '特征与 DeepSeek 官方接口对不上：上游多半是第三方云平台托管的 DeepSeek，或自己部署的开源权重。权重、量化精度和上下文长度都不一定与官方一致。' },
  unknown: { label: '无法判定', short: '无法判定', tone: 'muted', summary: '这条线路没有透出足够的特征，无法判定上游是不是 DeepSeek 官方接口。' },
};

const THIRD_PARTY_HEADERS = [
  [/^x-siliconcloud-|^x-siliconflow-/, '硅基流动'],
  [/^x-tt-logid$|^x-tt-trace/, '火山引擎'],
  [/^x-dashscope-|^x-acs-/, '阿里云百炼'],
  [/^apim-request-id$|^x-ms-region$|^azureml-/, 'Azure'],
  [/^x-openrouter-|^x-or-/, 'OpenRouter'],
  [/^x-fireworks-|^fireworks-/, 'Fireworks'],
  [/^x-together-|^x-groq-/, '海外推理平台'],
];

/**
 * @typedef {object} DeepSeekFacts
 * @property {string[]} headers 见到过的响应头名（小写）
 * @property {string|null} id 响应 ID
 * @property {string} requestedModel
 * @property {string|null} returnedModel
 * @property {object|null} usage 原始用量对象
 * @property {string|null|undefined} fingerprint system_fingerprint（undefined = 字段不存在）
 * @property {string[]} jsonKeys 响应最外层的字段名
 * @property {{state: 'hit'|'miss'|'fabricated'|'unknown', via: 'deepseek'|'openai'|null, tokens: number, note: string}} cache
 * @property {{state: 'field'|'alt'|'inline'|'none'|'unknown'}} reasoning
 * @property {string[]} errors
 */

/** @param {DeepSeekFacts} f */
export function judgeDeepSeek(f) {
  let score = 0;
  const evidence = [];
  const note = (text, delta = 0) => {
    score += delta;
    evidence.push({ text, deltas: delta ? [{ cls: delta > 0 ? 'official' : 'thirdparty', label: delta > 0 ? '官方' : '非官方', delta: Math.abs(delta) }] : [] });
  };
  const hs = uniq(f.headers);
  if (hs.includes('x-ds-trace-id')) note('响应头里有 x-ds-trace-id：这是 DeepSeek 官方接口的链路追踪头。', 6);
  for (const [re, name] of THIRD_PARTY_HEADERS) {
    if (!hs.some((h) => re.test(h))) continue;
    note(`响应头带有第三方平台的特征（${name}）。`, -4);
    break;
  }

  // 用量字段：prompt_cache_hit_tokens / prompt_cache_miss_tokens 是官方接口特有的
  const u = f.usage ?? {};
  const hit = u.prompt_cache_hit_tokens;
  const miss = u.prompt_cache_miss_tokens;
  let fields = 'none';
  if (typeof hit === 'number' && typeof miss === 'number') {
    fields = 'both';
    if (typeof u.prompt_tokens === 'number' && hit + miss === u.prompt_tokens) note('用量里有官方特有的 prompt_cache_hit_tokens / prompt_cache_miss_tokens，二者之和正好等于 prompt_tokens。', 3);
    else note(`用量里有 prompt_cache_hit_tokens / prompt_cache_miss_tokens，但二者之和（${hit + miss}）与 prompt_tokens（${u.prompt_tokens ?? '缺失'}）对不上：用量被改写过。`, 0);
  } else if (typeof hit === 'number' || typeof miss === 'number') {
    fields = 'partial';
    note('用量里只有 prompt_cache_hit_tokens / prompt_cache_miss_tokens 其中一个（官方两个都会返回，可能是网关转发时丢了一个）。', 1);
  } else if (f.usage) note('用量里没有官方特有的 prompt_cache_hit_tokens / prompt_cache_miss_tokens。第三方托管和自部署的接口不会返回它们；也可能是网关在转发时丢掉了。', -1.5);

  // 缓存：官方默认开启、自动生效
  const cache = f.cache ?? { state: 'unknown', via: null, tokens: 0, note: '' };
  if (cache.state === 'hit') note(`同一段长前缀再次发送时命中了缓存（${cache.tokens} token${cache.via === 'deepseek' ? '，由官方特有的字段上报' : ''}）：官方接口的缓存是默认开启、自动生效的。`, cache.via === 'deepseek' ? 2.5 : 1);
  else if (cache.state === 'fabricated') note(`第一次发送的全新内容就上报了 ${cache.tokens} token 的缓存命中：这段内容此前不可能被缓存，用量是编出来的。`, -2);
  else if (cache.state === 'miss') note('同一段长前缀再次发送也没有命中缓存。官方的缓存是"尽力而为"，不保证命中；多个账号轮询的号池也会让缓存失效，所以这一条不扣分。');

  // system_fingerprint
  if (typeof f.fingerprint === 'string' && f.fingerprint.trim()) note(`响应带有 system_fingerprint（${f.fingerprint.slice(0, 20)}${f.fingerprint.length > 20 ? '…' : ''}）。`, 1);
  else note(`响应里的 system_fingerprint ${f.fingerprint === undefined ? '不存在' : '是空的'}（官方接口每次都会返回）。`, -1);

  // 响应 ID
  const id = String(f.id ?? '');
  let idKind = 'other';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    idKind = 'uuid';
    note('响应 ID 是一个 UUID：与 DeepSeek 官方接口的格式一致。', 2);
  } else if (/^chatcmpl-/.test(id)) {
    idKind = 'chatcmpl';
    note('响应 ID 是 chatcmpl-… ：这是 OpenAI 兼容服务的通用格式，官方接口用的是 UUID。', -1.5);
  } else if (id) note(`响应 ID（${id.slice(0, 16)}…）不是官方接口的 UUID 格式。`, -1);

  // 返回的型号
  const want = String(f.requestedModel ?? '').toLowerCase();
  const got = String(f.returnedModel ?? '');
  if (got) {
    if (/\/|^ep-|^accounts\//.test(got)) note(`返回的型号是 ${got.slice(0, 48)}：这是第三方托管平台的命名方式。`, -3);
    else if (got.toLowerCase() === want) note('返回的型号与请求的完全一致。', 0.5);
    else note(`返回的型号（${got.slice(0, 48)}）与请求的（${f.requestedModel}）不一样。`, -1);
  }

  // 思考内容放在哪里
  const reasoning = f.reasoning?.state ?? 'unknown';
  if (reasoning === 'field') note('思考过程放在 message.reasoning_content 字段里：与官方接口一致。', 1);
  else if (reasoning === 'inline') note('思考过程直接混在正文里（<think> 标签）：这是自己部署开源权重时的典型表现，官方接口会把它拆到 reasoning_content。', -4);
  else if (reasoning === 'alt') note('思考过程放在 reasoning 字段里：这是聚合平台的写法，官方接口用的是 reasoning_content。', -2);

  if ((f.jsonKeys ?? []).includes('provider')) note('响应里带有 provider 字段：请求经过了聚合平台。', -4);
  if (/model not exist|authentication fails|insufficient balance/i.test((f.errors ?? []).join('\n'))) note('报错文案是 DeepSeek 官方接口的原话。', 1);

  const key = score >= 3 ? 'official' : score <= -3 ? 'thirdparty' : 'unknown';
  const confidence = key === 'unknown' ? 'none' : Math.abs(score) >= 6 ? 'high' : 'medium';
  const def = DEEPSEEK_CHANNELS[key];
  const rows = [
    key === 'official'
      ? { key: 'official', label: '官方 Key', value: '是', tone: 'ok', note: '特征与 DeepSeek 官方接口一致' }
      : key === 'thirdparty'
        ? { key: 'official', label: '官方 Key', value: '否', tone: 'warn', note: '第三方托管或自部署' }
        : { key: 'official', label: '官方 Key', value: '不定', tone: 'muted', note: '证据不足' },
    { key: 'fields', label: '缓存字段', value: { both: '有', partial: '不全', none: '无' }[fields], tone: fields === 'both' ? 'ok' : 'muted', note: 'prompt_cache_hit_tokens / prompt_cache_miss_tokens' },
    {
      key: 'cache',
      label: '缓存命中',
      value: { hit: '命中', miss: '未命中', fabricated: '造假', unknown: '不定' }[cache.state],
      tone: { hit: 'ok', miss: 'muted', fabricated: 'bad', unknown: 'muted' }[cache.state],
      note: cache.state === 'hit' ? `重复的前缀命中 ${cache.tokens} token` : cache.note || (cache.state === 'miss' ? '官方缓存不保证命中' : '这次没有测到'),
    },
    { key: 'id', label: '响应 ID', value: { uuid: 'UUID', chatcmpl: 'chatcmpl-…', other: id ? '其它格式' : '缺失' }[idKind], tone: idKind === 'uuid' ? 'ok' : 'muted', note: idKind === 'uuid' ? '官方接口的格式' : '官方接口用的是 UUID' },
    {
      key: 'reasoning',
      label: '思考字段',
      value: { field: 'reasoning_content', alt: 'reasoning', inline: '混在正文里', none: '没有思考', unknown: '不定' }[reasoning],
      tone: { field: 'ok', alt: 'warn', inline: 'bad', none: 'muted', unknown: 'muted' }[reasoning],
      note: reasoning === 'none' ? '该型号这次没有返回思考内容' : '官方接口用 reasoning_content 单独返回',
    },
  ];
  return { key, label: def.label, short: def.short, tone: def.tone, confidence, summary: def.summary, products: [], scores: { official: round1(score) }, evidence, rows };
}
