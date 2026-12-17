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

// [头名匹配, 平台名, 归类]：归类用于区分"云厂商托管（Azure）"和普通第三方中转。
const THIRD_PARTY_HEADERS = [
  [/^x-siliconcloud-|^x-siliconflow-/, '硅基流动', 'thirdparty'],
  [/^x-tt-logid$|^x-tt-trace/, '火山引擎', 'thirdparty'],
  [/^x-dashscope-|^x-acs-/, '阿里云百炼', 'thirdparty'],
  [/^apim-request-id$|^x-ms-region$|^x-ms-request-id$|^azureml-|^x-azure-/, 'Azure', 'azure'],
  [/^x-openrouter-|^x-or-/, 'OpenRouter', 'thirdparty'],
  [/^x-fireworks-|^fireworks-/, 'Fireworks', 'thirdparty'],
  [/^x-together-|^x-groq-/, '海外推理平台', 'thirdparty'],
  [/^x-oneapi-|^x-new-api-|^x-litellm-|^x-vercel-|^x-kong-|^x-envoy-|^cf-ray$/, '网关 / 反向代理', 'thirdparty'],
];

/**
 * 从响应头名里找第三方平台特征。返回 null 表示没发现。
 * @returns {{name: string, header: string, kind: 'azure'|'thirdparty'}|null}
 */
export function detectThirdPartyHeaders(headers) {
  const hs = uniq((headers ?? []).map((h) => String(h).toLowerCase()));
  for (const [re, name, kind] of THIRD_PARTY_HEADERS) {
    const hit = hs.find((h) => re.test(h));
    if (hit) return { name, header: hit, kind };
  }
  return null;
}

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

  // ── 升级项：logprobs 透传、非法参数严格性、SSE 原生帧、工具调用 ID ──
  const lp = f.logprobs ?? { state: 'unknown' };
  const strict = f.paramStrictness ?? { state: 'unknown' };
  const sse = f.sse ?? { state: 'unknown' };
  if (lp.state === 'present') note(`logprobs 原样透传（${lp.detail ?? `${lp.tokens ?? '若干'} tokens`}）：官方接口支持并返回对数概率。`, 2);
  else if (lp.state === 'absent') note(`请求 logprobs 后返回的 logprobs 为 null/空：没有透出原生对数概率（逆向或第三方实现常见），这一项扣分较轻。`, -1);
  else if (lp.state === 'invalid') note(`返回的 logprobs 结构或数学校验异常：${lp.detail ?? '疑似伪造或改写'}。`, -1.5);
  else if (lp.state === 'unsupported') note(`上游拒绝了 logprobs 参数（${lp.detail ?? 'HTTP 4xx'}），这一项不计分。`, 0);
  if (strict.state === 'strict') note(`越界参数（${strict.detail ?? 'temperature / n 等'}）全部被 400/422 严格拒收：符合官方参数校验口径。`, 1.5);
  else if (strict.state === 'lenient') note(`越界参数被 HTTP 200 放行（${strict.detail ?? '网关可能代管了采样参数'}）：官方接口会严格拒绝，作为参考项扣分。`, -1.5);
  else if (strict.state === 'softland') note(`越界参数返回了 HTTP 200 软着陆伪装（${strict.detail ?? 'badreq 标记'}）：疑似非官方协议适配层。`, -5.5);
  else if (strict.state === 'partial') note(`越界参数只有部分被拒收（${strict.detail ?? ''}），参考项。`, 0);
  if (sse.state === 'native') note('SSE 流式帧保留官方 prompt_cache_hit_tokens / prompt_cache_miss_tokens 字段并以 [DONE] 结束：原生流式结构。', 1.5);
  else if (sse.state === 'missing') note(`SSE 流式帧缺少官方缓存字段或未以 [DONE] 正常结束：${sse.detail ?? ''}。`, -1);
  const toolId = String(f.toolCallId ?? '');
  if (toolId) {
    if (/^call_00_(?:ET_)?(?=[A-Za-z0-9]{16,}$)(?=.*[a-z])(?=.*[A-Z])[A-Za-z0-9]+$/.test(toolId)) note(`工具调用 ID（${toolId.slice(0, 24)}…）符合官方 call_00_ + 大小写混合 Base62 规范。`, 1.5);
    else note(`见过的工具调用 ID（${toolId.slice(0, 24)}…）不是官方 call_00_ 规范（参考项，不计分）。`, 0);
  } else {
    note('这次没有拿到可核验的工具调用 ID（参考项，不计分）。', 0);
  }

  const key = score >= 3 ? 'official' : score <= -3 ? 'thirdparty' : 'unknown';
  const confidence = key === 'unknown' ? 'none' : Math.abs(score) >= 6 ? 'high' : 'medium';
  const def = DEEPSEEK_CHANNELS[key];
  const lpRow = { present: ['有', 'ok'], absent: ['无', 'warn'], invalid: ['异常', 'bad'], unsupported: ['不支持', 'muted'], unknown: ['不定', 'muted'] }[lp.state] ?? ['不定', 'muted'];
  const strictRow = { strict: ['是', 'ok'], lenient: ['否', 'warn'], softland: ['否（软着陆）', 'warn'], partial: ['部分', 'warn'], unknown: ['不定', 'muted'] }[strict.state] ?? ['不定', 'muted'];
  const sseRow = { native: ['是', 'ok'], missing: ['否', 'warn'], unknown: ['不定', 'muted'] }[sse.state] ?? ['不定', 'muted'];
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
    { key: 'logprobs', label: 'Logprobs', value: lpRow[0], tone: lpRow[1], note: lp.state === 'present' ? '原生对数概率透传' : lp.detail || '官方接口支持 logprobs' },
    { key: 'strict', label: '参数严格', value: strictRow[0], tone: strictRow[1], note: strict.detail || '越界参数应被 400 拒收' },
    { key: 'sse', label: 'SSE 原生', value: sseRow[0], tone: sseRow[1], note: sse.detail || 'SSE 帧保留官方缓存字段' },
  ];
  const checks = [
    { name: 'cache_fields', title: '原生缓存计费字段', pass: fields === 'both', skipped: fields === 'none', soft: false, detail: fields === 'both' ? 'prompt_cache_hit_tokens + prompt_cache_miss_tokens' : 'usage 缺少官方专有缓存字段' },
    { name: 'logprobs', title: 'Logprobs 透传', pass: lp.state === 'present', skipped: ['unknown', 'unsupported'].includes(lp.state), soft: false, detail: lp.detail ?? '' },
    { name: 'param_strictness', title: '非法参数校验', pass: strict.state === 'strict', skipped: strict.state === 'unknown', soft: false, detail: strict.detail ?? '' },
    { name: 'sse_wire', title: 'SSE 原生流式帧', pass: sse.state === 'native', skipped: sse.state === 'unknown', soft: true, detail: sse.detail ?? '' },
    { name: 'tool_call_id', title: '工具调用 ID 规范', pass: Boolean(toolId) && /^call_00_/.test(toolId), skipped: !toolId, soft: true, detail: toolId || '未拿到工具调用 ID' },
  ];
  // 第三方托管/自部署是合法渠道，只用 key='thirdparty' 归类为非官 Key（warn），不按 unofficial 重罚。
  return { key, label: def.label, short: def.short, tone: def.tone, confidence, summary: def.summary, products: [], scores: { official: round1(score) }, evidence, rows, checks, status: key === 'official' ? 'official' : key === 'thirdparty' ? undefined : 'unknown' };
}

// ── OpenAI GPT / Responses ───────────────────────────────────────────────────
//
// 隔着中转站能核验的是"它是不是按 OpenAI 官方 Responses 协议在实现"：
//   1) /v1/responses 的流式线协议（resp_ ID、object=response、usage、SSE 终态）；
//   2) 非法 input content part 必须被 400/422 或流内错误拒绝（官方结构校验）；
//   3) 非法 text.format.type / include 枚举必须被拒绝；
//   4) 越界采样参数（temperature=99 / top_p=5）被 400 拒绝 = 1P API 直连；被剥离后 200 = Codex OAuth / 推理网关。
// 三者全过且无软着陆、无第三方平台的，才给官方结论；带 Azure / OpenRouter / 网关头的，不标官方。

export const GPT_SERVICE_TIERS = new Set(['auto', 'default', 'flex', 'scale', 'priority', 'fast', 'ultrafast']);

const GPT_CLS = { official: '官方', thirdparty: '第三方中转', azure: 'Azure OpenAI', convert: '协议转换' };

export const GPT_CHANNELS = {
  official: { label: 'OpenAI 官方通道', short: '官方通道', tone: 'ok', summary: 'Responses 原生协议、结构严格性与参数透传均符合 OpenAI 官方接口特征。' },
  azure: { label: 'Azure OpenAI', short: 'Azure', tone: 'warn', summary: '响应头带有 Azure OpenAI 的平台特征：上游是微软 Azure 托管的 OpenAI 模型，不是 OpenAI 官方直连 API Key。' },
  thirdparty: { label: '第三方中转', short: '第三方', tone: 'warn', summary: '响应头带有第三方平台的特征：上游不是 OpenAI 官方直连，模型可能由第三方中转或聚合平台提供。' },
  unofficial: { label: '非官方协议实现', short: '非官方', tone: 'warn', summary: '非法结构被 HTTP 200 放行（软着陆），或 Responses 协议校验未通过：不符合 OpenAI 官方协议实现，不能认定为官方 Key。' },
  suspicious: { label: '疑似非官方', short: '疑似非官方', tone: 'warn', summary: '部分 Responses 协议校验未通过，存在协议改写或非官方适配层的迹象，不能认定为官方 Key。' },
  convert: { label: '协议转换 / 兼容通道', short: '协议转换', tone: 'warn', summary: '上游未开放 /v1/responses 原生端点，只能判定为协议转换或兼容通道，无法确认是否为官方 Key。' },
  unknown: { label: '无法判定', short: '无法判定', tone: 'muted', summary: '没有拿到足够的 Responses 协议特征，无法判定这条线路是不是 OpenAI 官方 Key。' },
};

/**
 * @typedef {object} GPTFacts
 * @property {{state: 'pass'|'fail'|'skip'|'unsupported', status?: number, detail?: string, inputTokens?: number, outputTokens?: number, id?: string}} wire
 * @property {{state: 'pass'|'fail'|'softland'|'skip', status?: number, detail?: string}} input 非法 input content part 的结果（pass = 严格拒绝）
 * @property {{state: 'pass'|'fail'|'softland'|'skip', status?: number, detail?: string}} protocol 非法 text.format / include 的结果（pass = 严格拒绝）
 * @property {{state: 'rejected'|'stripped'|'skip'|'unknown', status?: number, detail?: string}} param 越界采样参数的结果
 * @property {string[]} [headers] 见过的响应头名（小写）
 * @property {string|null} [serviceTier]
 * @property {boolean} [codexTurn]
 * @property {{name: string, header: string, kind: 'azure'|'thirdparty'}|null} [thirdParty]
 * @property {boolean} [responsesUnsupported]
 */

/** @param {GPTFacts} f */
export function judgeGPT(f = {}) {
  const wire = f.wire ?? { state: 'skip' };
  const input = f.input ?? { state: 'skip' };
  const proto = f.protocol ?? { state: 'skip' };
  const param = f.param ?? { state: 'skip' };
  const headers = uniq(f.headers ?? []);
  const third = f.thirdParty ?? detectThirdPartyHeaders(headers);
  const thirdName = third?.name ?? '第三方';
  const thirdKind = third?.kind ?? 'thirdparty';
  const codexTurn = Boolean(f.codexTurn) || headers.includes('x-codex-turn-state');
  const serviceTier = f.serviceTier ?? null;
  const inputTokens = typeof wire.inputTokens === 'number' ? wire.inputTokens : typeof f.inputTokens === 'number' ? f.inputTokens : null;
  const responsesUnsupported = Boolean(f.responsesUnsupported) || wire.state === 'unsupported';
  const evidence = [];
  const score = { official: 0, thirdparty: 0, azure: 0, convert: 0 };
  const add = (text, deltas = {}) => {
    for (const [cls, delta] of Object.entries(deltas)) score[cls] = (score[cls] ?? 0) + delta;
    evidence.push({ text, deltas: Object.entries(deltas).map(([cls, delta]) => ({ cls, label: GPT_CLS[cls] ?? cls, delta })) });
  };

  // ── 三项 Hard 校验 ──
  let hardPassed = 0;
  let hardTotal = 0;
  if (['pass', 'fail'].includes(wire.state)) {
    hardTotal++;
    if (wire.state === 'pass') hardPassed++;
  }
  if (wire.state === 'pass') add(`Responses 原生协议校验通过：${wire.detail ?? 'SSE 正常结束，resp_ ID、object=response、usage 齐全'}。`, { official: 3 });
  else if (wire.state === 'fail') add(`Responses 原生协议校验未通过：${wire.detail ?? '线协议特征不完整'}。`, { thirdparty: 3 });
  else if (wire.state === 'unsupported') add('上游未开放 /v1/responses 端点（HTTP 404/405），无法完成 Responses 原生协议核验。', { convert: 3 });
  else add(`Responses 原生协议未测出：${wire.detail ?? '上游暂不可用或受限'}。`);

  let softland = false;
  for (const [c, title, what] of [
    [input, '输入结构校验', '非法 input content part（type=invalid_part_probe）'],
    [proto, '协议枚举校验', '非法 text.format.type / include 枚举'],
  ]) {
    if (c.state === 'pass') {
      hardTotal++;
      hardPassed++;
      add(`${title}通过：${what}被严格拒收（${c.detail ?? 'HTTP 400/422'}）。`, { official: 2 });
    } else if (c.state === 'softland') {
      hardTotal++;
      softland = true;
      add(`${title}失败：${what}被 HTTP 200 放行（${c.detail ?? '软着陆'}），不是官方协议实现。`, { thirdparty: 4, official: -3 });
    } else if (c.state === 'fail') {
      hardTotal++;
      add(`${title}异常：${c.detail ?? '上游返回了异常状态'}。`, { thirdparty: 1 });
    } else {
      add(`${title}未测出：${c.detail ?? '上游暂不可用或受限'}。`);
    }
  }

  if (param.state === 'rejected') add(`越界采样参数被严格拒收（${param.detail ?? 'HTTP 400/422'}）：符合 OpenAI 1P API 直连的透传特征。`, { official: 1 });
  else if (param.state === 'stripped') add('越界采样参数被网关剥离后返回 HTTP 200：常见于 Codex OAuth / 推理模型适配，属于官方通道的常见行为。', { official: 1 });
  else add(`采样参数透传未测出：${param.detail ?? '上游暂不可用或受限'}。`);

  if (codexTurn) add('响应头带有 x-codex-turn-state：请求由 Codex OAuth / 官方 Codex 网关处理。', { official: 1 });
  if (inputTokens != null && inputTokens > 1000) add(`单次请求的 input_tokens=${inputTokens}（>1000）：提示词里带有 Codex 默认注入指令，符合 Codex OAuth 通道特征。`, { official: 1 });
  if (third) add(`响应头带有第三方平台特征（${thirdName}${third.header ? `：${third.header}` : ''}）：上游不是 OpenAI 1P 直连，不能标为官方 Key。`, thirdKind === 'azure' ? { azure: 5, official: -4 } : { thirdparty: 5, official: -4 });
  if (serviceTier) add(`响应回显 service_tier=${serviceTier}${GPT_SERVICE_TIERS.has(serviceTier) ? '（标准档位值）' : '（非标准档位值，佐证项）'}。`, GPT_SERVICE_TIERS.has(serviceTier) ? { official: 1 } : {});

  // ── 通道模式：1P API Key 还是 Codex OAuth / 官方网关 ──
  let channelMode = 'unknown';
  if (!softland && wire.state === 'pass' && hardPassed > 0) {
    if (codexTurn || (inputTokens != null && inputTokens > 1000) || param.state === 'stripped') channelMode = 'official_codex';
    else if (param.state === 'rejected' && (inputTokens == null || inputTokens <= 1000)) channelMode = 'official_api';
  }

  // ── 结论 ──
  let key;
  let status;
  let confidence;
  if (responsesUnsupported) {
    if (third) {
      // 即使没开放 /v1/responses，只要响应头明确带 Azure / 第三方平台特征，也优先按第三方渠道报告
      key = thirdKind === 'azure' ? 'azure' : 'thirdparty';
      confidence = 'high';
      add(`判定：上游未开放 /v1/responses 原生协议，且响应头带 ${thirdName} 第三方特征：判为${thirdKind === 'azure' ? ' Azure OpenAI' : '第三方中转'}，不能声称是官方 Key。`, thirdKind === 'azure' ? { azure: 4, convert: 1 } : { thirdparty: 4, convert: 1 });
    } else {
      key = 'convert';
      confidence = 'medium';
      add('判定：协议转换 / 兼容通道（未开放 Responses 原生协议），不能声称是官方 Key。', { convert: 2 });
    }
    status = undefined; // 协议转换/兼容通道：不标 official / unofficial，交由 key='convert' 归类为非官 Key（warn）
  } else if (softland) {
    key = 'unofficial';
    status = 'unofficial';
    confidence = 'high';
    add('判定：非法结构被 HTTP 200 软着陆放行，属于非官方协议实现（unofficial）。', { thirdparty: 3 });
  } else if (hardTotal === 0) {
    key = 'unknown';
    status = 'unknown';
    confidence = 'none';
  } else if (hardPassed === 0) {
    key = 'unofficial';
    status = 'unofficial';
    confidence = 'medium';
    add('判定：Responses 核心协议校验 0 通过，属于非官方协议实现（unofficial）。', { thirdparty: 3 });
  } else if (hardPassed < hardTotal) {
    key = 'suspicious';
    status = 'suspicious';
    confidence = 'medium';
    add(`判定：Responses 核心协议校验通过 ${hardPassed}/${hardTotal}，存在部分偏离（suspicious）。`, { thirdparty: 2 });
  } else if (third) {
    key = thirdKind === 'azure' ? 'azure' : 'thirdparty';
    status = undefined; // Azure / 第三方中转是正规托管渠道：不是官 Key，但不按 unofficial 重罚，交由 key 归类（warn）
    confidence = 'high';
    add(`判定：协议校验全部通过，但响应带 ${thirdName} 第三方特征，不能标为官方 Key。`, thirdKind === 'azure' ? { azure: 2 } : { thirdparty: 2 });
  } else {
    key = 'official';
    status = 'official';
    confidence = channelMode === 'unknown' ? 'medium' : 'high';
    add(
      `判定：Responses 核心协议校验 ${hardPassed}/${hardTotal} 全部通过${channelMode === 'official_api' ? '，且越界参数被严格拒收：OpenAI 1P API Key 直连' : channelMode === 'official_codex' ? '，且带 Codex OAuth / 官方网关特征：官方通道' : '，但现有特征分不清 API Key 与 Codex OAuth'}（official）。`,
      { official: 3 },
    );
  }
  // 只有官方结论才保留 1P API / Codex OAuth 的通道模式；Azure、第三方、软着陆等一律记为未能区分。
  if (key !== 'official') channelMode = 'unknown';

  // ── 文案 ──
  const def = GPT_CHANNELS[key];
  let label = def.label;
  let short = def.short;
  let summary = def.summary;
  if (key === 'official') {
    if (channelMode === 'official_api') {
      label = 'OpenAI 官方 API Key';
      short = '官方 Key';
      summary = 'Responses 原生协议、结构严格性与参数透传均符合 OpenAI 1P API 直连特征：上游用的是 OpenAI 官方 API Key。';
    } else if (channelMode === 'official_codex') {
      label = 'Codex OAuth 官方通道';
      short = '官方通道';
      summary = 'Responses 协议与结构严格性符合 OpenAI 官方特征，并带有 Codex OAuth / 官方 Codex 网关特征：上游是 OpenAI 官方通道。';
    } else {
      label = 'OpenAI 官方通道（API Key / Codex OAuth 未能区分）';
      short = '官方通道';
      summary = '三项核心协议校验全部通过，符合 OpenAI Responses 官方协议特征；但现有特征分不清是 1P API Key 还是 Codex OAuth 通道。';
    }
  } else if (key === 'thirdparty') {
    label = `${third ? `第三方中转（${thirdName}）` : '第三方中转'}${responsesUnsupported ? '（未开放 Responses 原生协议）' : ''}`;
    summary = responsesUnsupported
      ? `上游未开放 /v1/responses 原生端点，且响应头带有 ${thirdName} 的第三方平台特征：上游不是 OpenAI 官方直连，不能声称是官方 Key。`
      : `Responses 协议特征${hardPassed === hardTotal ? '齐全' : '不完整'}，但响应头带有 ${thirdName} 的第三方平台特征：上游不是 OpenAI 官方直连，不能标为官方 Key。`;
  } else if (key === 'azure') {
    label = `Azure OpenAI${responsesUnsupported ? '（未开放 Responses 原生协议）' : ''}`;
    summary = responsesUnsupported ? '上游未开放 /v1/responses 原生端点，但响应头带有 Azure OpenAI 的平台特征：模型由微软 Azure 托管，不是 OpenAI 官方直连 API Key。' : '响应头带有 Azure OpenAI 的平台特征：模型由微软 Azure 托管，不是 OpenAI 官方直连 API Key。';
  } else if (key === 'unofficial') {
    if (softland) {
      label = third?.kind === 'azure' ? 'Azure OpenAI（非法结构 200 软着陆）' : third ? `第三方中转（${thirdName}，非法结构 200 软着陆）` : '第三方中转（非法结构 200 软着陆，非官方协议实现）';
      summary = '非法 input 结构 / 协议枚举请求被 HTTP 200 放行（软着陆），说明上游没有按 OpenAI 官方协议做结构校验：不是官方响应实现，不能认定为官方 Key。';
    } else {
      label = third?.kind === 'azure' ? 'Azure OpenAI（未通过 Responses 协议校验）' : third ? `第三方中转（${thirdName}，未通过 Responses 协议校验）` : '第三方中转（未通过 Responses 协议校验）';
      summary = 'Responses 核心协议校验没有通过：上游返回的结构不符合 OpenAI 官方 Responses 协议，不能认定为官方 Key。';
    }
  } else if (key === 'suspicious') {
    label = third?.kind === 'azure' ? 'Azure OpenAI（部分协议特征偏离）' : third ? `第三方中转（${thirdName}，部分协议特征偏离）` : '第三方中转（部分协议特征偏离）';
    summary = `Responses 协议校验通过 ${hardPassed}/${hardTotal}，存在协议改写或非官方适配层的迹象，不能认定为官方 Key。`;
  } else if (key === 'convert') {
    label = '协议转换 / 兼容通道（未开放 Responses 原生协议）';
    summary = '上游没有开放 /v1/responses 原生端点，只能判定为协议转换或兼容通道；仅凭 Chat 响应头 / ID / usage 不能声称是官方 Key。';
  } else {
    label = '无法判定';
    summary = '没有拿到足够的 Responses 协议特征（上游限流、鉴权受限或网络波动），无法判定是不是 OpenAI 官方 Key。';
  }

  // ── 面板 ──
  let officialRow;
  if (key === 'official') {
    officialRow =
      channelMode === 'official_api'
        ? { value: '是', tone: 'ok', note: 'OpenAI 官方 API Key（1P API 直连）' }
        : channelMode === 'official_codex'
          ? { value: '是（Codex OAuth 官方通道）', tone: 'ok', note: 'OpenAI 官方 Codex 通道' }
          : { value: '是（官方通道）', tone: 'ok', note: '官方通道；API Key 与 Codex OAuth 未能区分' };
  } else if (key === 'azure') officialRow = { value: '否（Azure OpenAI）', tone: 'warn', note: 'Azure 云渠道，不是 OpenAI 官方直连 Key' };
  else if (key === 'thirdparty') officialRow = { value: '否（第三方中转）', tone: 'warn', note: '响应带第三方平台特征，未标为官方 Key' };
  else if (key === 'unofficial') officialRow = { value: softland ? '否（200 软着陆）' : '否（非官方协议）', tone: 'warn', note: softland ? '非法结构被 200 放行，不是官方协议实现' : 'Responses 协议校验未通过' };
  else if (key === 'suspicious') officialRow = { value: '否（疑似第三方）', tone: 'warn', note: `协议校验仅通过 ${hardPassed}/${hardTotal}` };
  else if (key === 'convert') officialRow = { value: '否（协议转换）', tone: 'warn', note: '未开放 Responses 原生协议，无法确认官方 Key' };
  else officialRow = { value: '不定', tone: 'muted', note: '证据不足' };

  const wireVal = wire.state === 'pass' ? '是' : wire.state === 'unsupported' ? '未开放' : wire.state === 'fail' ? '否' : '不定';
  const strictVal = softland ? '软着陆' : hardTotal ? `${hardPassed}/${hardTotal}` : '不定';
  const paramVal = param.state === 'rejected' ? '拒收（1P）' : param.state === 'stripped' ? '被剥离（Codex/网关）' : '不定';
  const tierVal = serviceTier || '未回显';
  const rows = [
    { key: 'official', label: '官方 Key', ...officialRow },
    { key: 'wire', label: 'Responses 原生协议', value: wireVal, tone: wire.state === 'pass' ? 'ok' : wire.state === 'fail' || wire.state === 'unsupported' ? 'warn' : 'muted', note: wire.detail || (wire.state === 'unsupported' ? '上游未开放 /v1/responses 端点' : 'SSE 线协议、resp_ ID、object=response 与 usage') },
    { key: 'strict', label: '结构校验', value: strictVal, tone: softland ? 'warn' : hardTotal && hardPassed === hardTotal ? 'ok' : hardTotal ? 'warn' : 'muted', note: softland ? '非法结构被 HTTP 200 放行' : hardTotal ? `3 项核心校验通过 ${hardPassed}/${hardTotal}` : '核心校验未测出' },
    { key: 'param', label: '参数透传', value: paramVal, tone: param.state === 'rejected' ? 'ok' : param.state === 'stripped' ? 'warn' : 'muted', note: param.detail || 'temperature=99 / top_p=5 越界参数的处理方式' },
    { key: 'tier', label: '服务档位', value: tierVal, tone: serviceTier ? (GPT_SERVICE_TIERS.has(serviceTier) ? 'ok' : 'muted') : 'muted', note: serviceTier ? '响应回显的 service_tier 字段' : '响应未回显 service_tier（佐证项）' },
    { key: 'third', label: '第三方特征', value: third ? thirdName : '未发现', tone: third ? 'warn' : 'ok', note: third ? `响应头带有第三方平台特征（${third.header}）` : '未发现第三方平台特征头' },
  ];

  const checks = [
    { name: 'responses_wire', title: 'Responses 原生协议', pass: wire.state === 'pass', skipped: !['pass', 'fail', 'unsupported'].includes(wire.state), soft: false, status: wire.status ?? null, detail: wire.detail ?? '' },
    { name: 'input_strictness', title: '输入结构校验', pass: input.state === 'pass', skipped: input.state === 'skip', soft: false, status: input.status ?? null, detail: input.detail ?? '' },
    { name: 'protocol_strictness', title: '协议枚举校验', pass: proto.state === 'pass', skipped: proto.state === 'skip', soft: false, status: proto.status ?? null, detail: proto.detail ?? '' },
    { name: 'param_passthrough', title: '采样参数透传', pass: param.state === 'rejected', skipped: !['rejected', 'stripped'].includes(param.state), soft: true, status: param.status ?? null, detail: param.detail ?? '' },
    { name: 'service_tier', title: '服务档位回显', pass: Boolean(serviceTier && GPT_SERVICE_TIERS.has(serviceTier)), skipped: !serviceTier, soft: true, status: wire.status ?? null, detail: serviceTier ? `service_tier=${serviceTier}` : '响应未回显 service_tier 字段（佐证项，不影响主判定）' },
    { name: 'third_party_headers', title: '第三方特征头', pass: !third, skipped: false, soft: true, status: null, detail: third ? `发现 ${thirdName} 特征（${third.header}）` : '未发现第三方平台特征头' },
  ];

  return {
    key,
    label,
    short,
    tone: def.tone,
    confidence,
    summary,
    products: [],
    scores: Object.fromEntries(Object.entries(score).map(([k, v]) => [k, round1(v)])),
    evidence,
    rows,
    checks,
    status,
    channelMode,
    serviceTier,
    hardPassed,
    hardTotal,
    softland,
    thirdParty: third ? { name: third.name, header: third.header, kind: third.kind } : null,
  };
}

// ── Moonshot Kimi（KVV：Kimi Vendor Verifier）─────────────────────────────────
//
// 对齐 MoonshotAI/Kimi-Vendor-Verifier 的独立 API 校验：参数边界、1P 不可变参数锁、
// 128 字符工具名、未锚定正则 \\S 不截断、严格 json_schema 与非法 response_format 拒收。
// 1P 官方与开源 / 第三方托管都可能是"合法托管"，渠道结论以 warn / info 为主，只有官 Key 给 ok。

export const KIMI_CHANNELS = {
  official: { label: 'Moonshot Kimi 官方 1P API Key', short: '官方 Key', tone: 'ok', summary: '参数边界、128 字符工具名、Schema 正则保真与严格 json_schema 全部通过，且拒绝非默认采样参数（Moonshot 1P 不可变参数锁）：上游是 Moonshot 官方 1P Key。' },
  thirdparty: { label: '开源 / 第三方托管（Kimi 兼容实现）', short: '开源/3P', tone: 'warn', summary: 'KVV 核心校验全部通过，但放行非默认 top_p / presence_penalty：符合开源权重或第三方托管部署的口径，不是 Moonshot 1P 的不可变参数锁。这是合法的第三方托管，不代表掺水。' },
  unofficial: { label: '非官方 Kimi 兼容实现', short: '非官方', tone: 'warn', summary: '非法参数被 HTTP 200 软着陆放行，或多项 KVV 核心校验未通过：接口实现偏离 Kimi 官方标准，不能认定为官方 1P Key。' },
  suspicious: { label: '疑似非官方 Kimi 兼容实现', short: '疑似非官方', tone: 'warn', summary: 'KVV 核心校验有 1 项未通过，存在协议或工具调用实现偏离，无法认定为官方 1P Key。' },
  unknown: { label: '无法判定', short: '无法判定', tone: 'muted', summary: '有效 KVV 校验样本不足，或 1P 不可变参数锁未能测出：无法判定是官方 1P 还是开源 / 第三方托管。' },
};

/**
 * @typedef {object} KimiFacts
 * @property {string} [modelGeneration] k3 | k2.5+ | k2 | moonshot-v1
 * @property {{state: 'rejected'|'softland'|'lenient'|'unknown', strict?: number, answered?: number, bad200?: number, status?: number, detail?: string}} paramBounds
 * @property {{state: 'official_1p'|'opensource_3p'|'mixed'|'unknown', status?: number, detail?: string}} immutable
 * @property {{state: 'pass'|'fail'|'skip', status?: number, detail?: string}} toolName128
 * @property {{state: 'pass'|'fail'|'skip', status?: number, detail?: string}} schemaPattern
 * @property {{state: 'pass'|'fail'|'skip', status?: number, detail?: string}} responseFormat
 */

/** @param {KimiFacts} f */
export function judgeKimi(f = {}) {
  const pb = f.paramBounds ?? { state: 'unknown' };
  const imm = f.immutable ?? { state: 'unknown' };
  const t128 = f.toolName128 ?? { state: 'skip' };
  const pat = f.schemaPattern ?? { state: 'skip' };
  const rf = f.responseFormat ?? { state: 'skip' };
  const gen = f.modelGeneration ?? 'k2';
  const v1 = gen === 'moonshot-v1';
  const evidence = [];
  const score = { official: 0, thirdparty: 0 };
  const add = (text, deltas = {}) => {
    for (const [cls, delta] of Object.entries(deltas)) score[cls] = (score[cls] ?? 0) + delta;
    evidence.push({ text, deltas: Object.entries(deltas).map(([cls, delta]) => ({ cls, label: cls === 'official' ? '官方 1P' : '开源 / 3P', delta })) });
  };

  if (pb.state === 'rejected') add(`越界参数（temperature=-0.1 / top_p=1.5 / n=0）全部被 400/422 严格拒收（${pb.detail ?? `${pb.strict ?? ''}/${pb.answered ?? ''}`}）。`, { official: 2 });
  else if (pb.state === 'softland') add(`越界参数被 HTTP 200 放行（软着陆 ${pb.detail ?? ''}）：没有做参数边界校验。`, { thirdparty: 4, official: -3 });
  else if (pb.state === 'lenient') add(`越界参数有 ${pb.bad200 ?? 1} 项被 HTTP 200 放行，未严格 400 拦截（${pb.detail ?? ''}）。`, { thirdparty: 1, official: -1 });
  else add(`参数边界校验未测出：${pb.detail ?? '上游限流或超时'}。`);

  if (imm.state === 'official_1p') add(`拒绝非默认 top_p=0.8 / presence_penalty=0.5（${imm.detail ?? ''}）：符合 Moonshot 1P 不可变参数锁。`, { official: 2 });
  else if (imm.state === 'opensource_3p') add(`放行非默认 top_p=0.8 / presence_penalty=0.5（${imm.detail ?? ''}）：符合开源权重 / 第三方托管口径（Soft，不重罚）。`, { thirdparty: 2 });
  else if (imm.state === 'mixed') add(`非默认采样参数部分被拒、部分放行（${imm.detail ?? ''}）。`, { official: 1 });
  else add(`1P 不可变参数锁未测出：${imm.detail ?? '上游限流或超时'}。`);

  if (t128.state === 'pass') add(`128 字符工具名被接受并完整回调（${t128.detail ?? ''}）。`, { official: 2 });
  else if (t128.state === 'fail') add(`128 字符工具名未通过：${t128.detail ?? ''}。`, { thirdparty: 2, official: -1 });
  else add(`128 字符工具名未测出：${t128.detail ?? '上游限流或超时'}。`);

  if (pat.state === 'pass') add(`未锚定正则 \\S 未截断，工具参数完整保真（${pat.detail ?? ''}）。`, { official: 2 });
  else if (pat.state === 'fail') add(`Schema 正则 / 工具参数保真失败：${pat.detail ?? ''}。`, { thirdparty: 2, official: -1 });
  else add(`Schema 正则保真未测出：${pat.detail ?? '上游限流或超时'}。`);

  if (rf.state === 'pass') add(`严格 json_schema 输出合规，且非法 response_format={type:bogus} 被拒收（${rf.detail ?? ''}）。`, { official: 2 });
  else if (rf.state === 'fail') add(`结构化输出合约未通过：${rf.detail ?? ''}。`, { thirdparty: 2, official: -1 });
  else add(`结构化输出合约未测出：${rf.detail ?? '上游限流或超时'}。`);

  const checks = [
    { name: 'param_bounds', title: '参数边界校验', pass: pb.state === 'rejected', skipped: pb.state === 'unknown', soft: false, status: pb.status ?? null, detail: pb.detail ?? '' },
    { name: 'immutable_params', title: '1P 不可变参数锁', pass: imm.state === 'official_1p' || imm.state === 'mixed', skipped: imm.state === 'unknown', soft: true, status: imm.status ?? null, detail: imm.detail ?? '' },
    { name: 'tool_name_128', title: '128 字符工具名', pass: t128.state === 'pass', skipped: t128.state === 'skip', soft: v1, status: t128.status ?? null, detail: t128.detail ?? '' },
    { name: 'tool_schema_pattern', title: 'Schema 正则保真', pass: pat.state === 'pass', skipped: pat.state === 'skip', soft: false, status: pat.status ?? null, detail: pat.detail ?? '' },
    { name: 'response_format', title: '结构化输出合约', pass: rf.state === 'pass', skipped: rf.state === 'skip', soft: v1 && rf.state === 'fail', status: rf.status ?? null, detail: rf.detail ?? '' },
  ];

  let hardTotal = 0;
  let hardPassed = 0;
  let hardFailed = 0;
  for (const c of checks) {
    if (c.skipped || c.soft) continue;
    hardTotal++;
    if (c.pass) hardPassed++;
    else hardFailed++;
  }
  const softland = pb.state === 'softland';

  // 与 KVV 的 verdict 口径一致：软着陆或 ≥2 项核心失败 → failed；1 项 → suspicious；全过 → verified。
  let kvvStatus;
  if (softland || hardFailed >= 2) kvvStatus = 'failed';
  else if (hardFailed === 1) kvvStatus = 'suspicious';
  else if (hardTotal >= 3 && hardFailed === 0) kvvStatus = 'verified';
  else kvvStatus = 'unknown';

  const vendorMode = imm.state === 'official_1p' || imm.state === 'mixed' ? 'official_1p' : imm.state === 'opensource_3p' ? 'opensource_3p' : 'unknown';

  let key;
  let confidence;
  if (kvvStatus === 'verified') {
    if (vendorMode === 'official_1p') {
      key = 'official';
      confidence = 'high';
    } else if (vendorMode === 'opensource_3p') {
      key = 'thirdparty';
      confidence = 'high';
    } else {
      key = 'unknown';
      confidence = 'low';
    }
  } else if (kvvStatus === 'failed') {
    key = 'unofficial';
    confidence = softland ? 'high' : 'medium';
  } else if (kvvStatus === 'suspicious') {
    key = 'suspicious';
    confidence = 'medium';
  } else {
    key = 'unknown';
    confidence = 'none';
  }
  // 报告 UI 的判定状态词表（official / suspicious / unofficial / unknown）：
  // 官方 1P → official；开源/第三方合法托管（3P）不填 state，由 key='thirdparty' 归为"非官 Key"（warn）；
  // 软着陆 / 核心校验失败 → unofficial；其余按 suspicious / unknown。
  const status = key === 'official' ? 'official' : key === 'thirdparty' ? undefined : key === 'suspicious' ? 'suspicious' : key === 'unofficial' ? 'unofficial' : 'unknown';

  const def = KIMI_CHANNELS[key];
  let label = def.label;
  let short = def.short;
  let summary = def.summary;
  if (key === 'unofficial') {
    label = softland ? '非官方 Kimi 兼容实现（非法参数 200 软着陆）' : '非官方 Kimi 兼容实现（未通过 KVV 核心校验）';
    summary = softland
      ? '越界参数被 HTTP 200 放行（软着陆），没有按 Kimi 官方口径做参数边界校验：判定为非官方兼容实现，不能认定为官方 1P Key。'
      : `KVV 核心校验仅通过 ${hardPassed}/${hardTotal}，接口实现偏离 Kimi 官方标准：不能认定为官方 1P Key。`;
  } else if (key === 'suspicious') {
    label = '疑似非官方 Kimi 兼容实现（部分 KVV 校验偏离）';
    summary = `KVV 核心校验通过 ${hardPassed}/${hardTotal}，有 1 项偏离：无法认定为官方 1P Key。`;
  } else if (key === 'unknown' && kvvStatus === 'verified') {
    label = 'Kimi 官方协议兼容通道（1P / 开源 3P 未能区分）';
    summary = 'KVV 核心校验全部通过，但 1P 不可变参数锁未测出：分不清是 Moonshot 官方 1P Key 还是开源 / 第三方托管。';
  }

  const officialRow =
    key === 'official'
      ? { value: '是', tone: 'ok', note: 'Moonshot 官方 1P API Key' }
      : key === 'thirdparty'
        ? { value: '否（开源 / 第三方托管）', tone: 'warn', note: 'KVV 全过，但放行非默认采样参数，符合 3P / 开源部署' }
        : key === 'unofficial'
          ? { value: '否', tone: 'warn', note: softland ? '非法参数 200 软着陆' : 'KVV 核心校验未通过' }
          : key === 'suspicious'
            ? { value: '否（疑似）', tone: 'warn', note: 'KVV 校验部分偏离' }
            : { value: '不定', tone: 'muted', note: '证据不足或 1P 参数锁未测出' };
  const pick = (map, state) => map[state] ?? ['不定', 'muted'];
  const pbRow = pick({ rejected: ['严格拒收', 'ok'], softland: ['软着陆', 'warn'], lenient: ['未严格', 'warn'], unknown: ['不定', 'muted'] }, pb.state);
  const immRow = pick({ official_1p: ['1P 锁', 'ok'], opensource_3p: ['开源 3P', 'warn'], mixed: ['部分锁', 'ok'], unknown: ['不定', 'muted'] }, imm.state);
  const t128Row = pick({ pass: ['通过', 'ok'], fail: ['未通过', 'warn'], skip: ['不定', 'muted'] }, t128.state);
  const patRow = pick({ pass: ['保真', 'ok'], fail: ['截断/失真', 'warn'], skip: ['不定', 'muted'] }, pat.state);
  const rfRow = pick({ pass: ['通过', 'ok'], fail: ['未通过', 'warn'], skip: ['不定', 'muted'] }, rf.state);
  const rows = [
    { key: 'official', label: '官方 Key', ...officialRow },
    { key: 'bounds', label: '参数边界', value: pbRow[0], tone: pbRow[1], note: pb.detail || 'temperature=-0.1 / top_p=1.5 / n=0 应被 400/422 拒收' },
    { key: 'immutable', label: '1P 参数锁', value: immRow[0], tone: immRow[1], note: imm.detail || 'top_p / presence_penalty 非默认值是否被拒' },
    { key: 'tool128', label: '128 字符工具名', value: t128Row[0], tone: t128Row[1], note: t128.detail || '128 字符工具名是否被完整回调' },
    { key: 'pattern', label: 'Schema 正则', value: patRow[0], tone: patRow[1], note: pat.detail || '未锚定正则 \\S 是否截断参数' },
    { key: 'format', label: '结构化输出', value: rfRow[0], tone: rfRow[1], note: rf.detail || '严格 json_schema 与非法 response_format 拒收' },
  ];

  return {
    key,
    label,
    short,
    tone: def.tone,
    confidence,
    summary,
    products: [],
    scores: { official: round1(score.official), thirdparty: round1(score.thirdparty) },
    evidence,
    rows,
    checks,
    status,
    kvvStatus,
    vendorMode,
    modelGeneration: gen,
    hardPassed,
    hardTotal,
    softland,
  };
}

// ── 通用兜底（没有专项鉴定的模型）─────────────────────────────────────────────
//
// 只报告协议类型、响应 ID 前缀、目标域名与第三方特征头；key 固定为 'generic'，
// 不给出"官方 Key"结论，避免把协议兼容误报成原厂鉴定。

const GENERIC_PROTOCOLS = {
  anthropic: { label: 'Anthropic Messages 原生协议通道', short: 'Anthropic', proto: 'Anthropic Messages' },
  'openai-chat': { label: 'OpenAI 兼容通道（未做原厂鉴定）', short: 'OpenAI 兼容', proto: 'OpenAI Chat Completions' },
  'openai-responses': { label: 'OpenAI Responses 兼容通道（未做原厂鉴定）', short: 'Responses', proto: 'OpenAI Responses' },
  gemini: { label: 'Gemini 原生协议通道', short: 'Gemini', proto: 'Gemini' },
  unknown: { label: '无法判定（未取得协议与响应特征）', short: '未知', proto: '未知' },
};

const OFFICIAL_HOST_RES = [
  /(^|\.)openai\.com$/i,
  /(^|\.)chatgpt\.com$/i,
  /(^|\.)anthropic\.com$/i,
  /(^|\.)googleapis\.com$/i,
  /(^|\.)deepseek\.com$/i,
  /(^|\.)moonshot\.cn$/i,
  /(^|\.)aliyuncs\.com$/i,
  /(^|\.)bigmodel\.cn$/i,
  /(^|\.)volces\.com$/i,
  /(^|\.)baidubce\.com$/i,
  /(^|\.)minimaxi\.com$/i,
  /(^|\.)mistral\.ai$/i,
  /(^|\.)x\.ai$/i,
];

export function isOfficialHost(host) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!h) return null;
  return OFFICIAL_HOST_RES.some((re) => re.test(h));
}

/**
 * @typedef {object} GenericFacts
 * @property {string|null} [protocol]
 * @property {string} [vendor]
 * @property {string} [vendorLabel]
 * @property {string} [familyLabel]
 * @property {string} [requestedModel]
 * @property {string|null} [returnedModel]
 * @property {string|null} [id]
 * @property {string[]} [headers]
 * @property {string|null} [host]
 * @property {{name: string, header: string, kind: string}|null} [thirdParty]
 */

/** @param {GenericFacts} f */
export function judgeGeneric(f = {}) {
  const base = GENERIC_PROTOCOLS[f.protocol] ?? GENERIC_PROTOCOLS.unknown;
  const headers = uniq(f.headers ?? []);
  const third = f.thirdParty ?? detectThirdPartyHeaders(headers);
  const id = f.id ?? null;
  const idInfo = idChannel(id);
  const host = f.host || null;
  const officialHost = isOfficialHost(host);
  const vendorLabel = f.vendorLabel || f.vendor || '未识别厂商';
  const family = f.familyLabel || f.requestedModel || '未知型号';
  const label = third ? (base.label.endsWith('）') ? base.label.replace(/）$/, `，${third.name}）`) : `${base.label}（${third.name}）`) : base.label;
  const evidence = [
    { text: `本次走 ${base.proto} 协议；响应 ID：${idInfo.label}${f.returnedModel ? `，返回型号 ${f.returnedModel}` : ''}。`, deltas: [] },
    { text: host ? `目标主机 ${host}：${officialHost ? '属于已知官方域名' : '不是已知官方域名，可能是中转、自建或第三方地址'}。` : '没有记录目标主机。', deltas: [] },
    { text: `响应头${third ? `带有 ${third.name} 的第三方平台特征（${third.header}）` : '未见已知第三方平台特征'}；本项是通用兜底，只报告协议与网络层特征，未做原厂 Key 鉴定。`, deltas: [] },
  ];
  const rows = [
    { key: 'official', label: '官方 Key', value: '未做原厂鉴定', tone: 'muted', note: '通用兜底不判定官方 Key；请对该模型跑专项渠道鉴定' },
    { key: 'protocol', label: '协议类型', value: base.proto, tone: 'muted', note: '网关对当前模型采用的线协议' },
    { key: 'family', label: '模型家族', value: vendorLabel, tone: 'muted', note: family },
    { key: 'id', label: '响应 ID', value: id ? idInfo.label : '缺失', tone: 'muted', note: id ? String(id).slice(0, 32) : '这次没有拿到响应 ID' },
    { key: 'third', label: '第三方特征', value: third ? third.name : '未发现', tone: third ? 'warn' : 'ok', note: third ? `响应头带有 ${third.header}` : '未发现已知第三方平台特征头' },
    { key: 'host', label: '目标域名', value: host ? (officialHost ? '官方域名' : '非官方域名') : '未知', tone: officialHost ? 'ok' : 'muted', note: host || '没有记录目标主机' },
  ];
  return {
    key: 'generic',
    label,
    short: base.short,
    tone: third ? 'warn' : 'muted',
    confidence: 'none',
    summary: `通用渠道兜底：只根据协议（${base.proto}）、响应 ID 前缀、目标域名与第三方特征头判断通道类型，不判定是否为官方 Key。${third ? `响应头带有 ${third.name} 的第三方平台特征。` : ''}`,
    products: [],
    scores: { generic: 0 },
    evidence,
    rows,
    checks: [],
    status: 'unknown',
    thirdParty: third ? { name: third.name, header: third.header, kind: third.kind } : null,
  };
}
