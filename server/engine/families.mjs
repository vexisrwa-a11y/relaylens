// 模型家族知识库：把"用户声称的模型名"解析成厂商/系列/版本，并给出该型号在官方接口上的
// 已知行为（哪些参数会被拒、思维链怎么开、缓存下限、图片分辨率档位……）。
//
// 原则：
//   - 只写有把握的官方行为。拿不准的一律填 null（= 无基线），探针遇到 null 只记录观察值，
//     不下"通过/不通过"的结论。宁可少判，不可冤判。
//   - Claude 部分依据 Anthropic 官方文档（模型目录 / 迁移指南 / 错误码表，缓存于 2026-11）。
//   - 其他厂商只收录公开文档中稳定的行为。
//
// 更新这张表不需要改任何探针代码。

/** 去掉各种渠道前后缀，得到便于匹配的规范化模型名。 */
export function normalizeModelName(raw) {
  let s = String(raw ?? '').trim().toLowerCase();
  s = s.replace(/^(models\/|openai\/|anthropic\/|google\/|vertex_ai\/|bedrock\/|azure\/|openrouter\/|deepseek\/|x-ai\/|xai\/|moonshotai\/|z-ai\/|qwen\/|meta-llama\/|mistralai\/)/, '');
  s = s.replace(/^((us|eu|apac|global|au|jp)\.)?anthropic\./, '');
  s = s.replace(/^[\[【(（][^\]】)）]{1,12}[\]】)）]\s*/, ''); // 中转站爱加的前缀："[满血]claude-…"
  s = s.replace(/\[1m\]$/, '');
  s = s.replace(/[:@](thinking|free|beta|extended|nitro|floor|online)$/, '');
  s = s.replace(/-v\d+:\d+$/, ''); // bedrock: -v1:0
  // 反复剥掉尾部的日期快照与渠道装饰词（不动 max / preview / mini 这类属于型号本身的词）
  const DATE = /[@-](20\d{6}|20\d{2}-\d{2}-\d{2})$/;
  const DECOR = /-(latest|thinking|think|nothinking|fast|c|cc|aws|gcp|az|official)$/;
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(DATE, '').replace(DECOR, '');
    if (s === before) break;
  }
  return s.replace(/\./g, '-');
}

// ── Claude ───────────────────────────────────────────────────────────────────

const CLAUDE_NEW_VISION = { maxEdge: 2576, maxTokens: 4784 };
const CLAUDE_STD_VISION = { maxEdge: 1568, maxTokens: 1568 };

/**
 * Claude 各型号在官方 API（anthropic-version: 2023-06-01）上的行为。
 * thinking.mode: adaptive = 只接受 {type:"adaptive"}；budget = 需要 {type:"enabled",budget_tokens}
 * 'reject' = 官方会返回 400；'allow' = 官方接受。
 */
const CLAUDE_TABLE = {
  'fable-5-2': { label: 'Claude Fable 5.2', tier: 'flagship', gen: 'new', disable: 'reject', forced: 'reject', sampling: 'reject', cacheMin: 512 },
  'fable-5-1': { label: 'Claude Fable 5.1', tier: 'flagship', gen: 'new', disable: 'reject', forced: 'reject', sampling: 'reject', cacheMin: 512 },
  'fable-5': { label: 'Claude Fable 5', tier: 'flagship', gen: 'new', disable: 'reject', forced: 'allow', sampling: 'reject', cacheMin: 512 },
  'opus-5-5': { label: 'Claude Opus 5.5', tier: 'flagship', gen: 'new', disable: 'reject', forced: 'reject', sampling: 'reject', cacheMin: 512 },
  'opus-5': { label: 'Claude Opus 5', tier: 'flagship', gen: 'new', disable: 'allow', forced: 'allow', sampling: 'reject', cacheMin: 512 },
  'opus-4-8': { label: 'Claude Opus 4.8', tier: 'flagship', gen: 'new', disable: 'allow', forced: 'allow', sampling: 'reject', cacheMin: 1024, thinkingDefaultOff: true },
  'opus-4-7': { label: 'Claude Opus 4.7', tier: 'flagship', gen: 'new', disable: 'allow', forced: 'allow', sampling: 'reject', cacheMin: 2048, thinkingDefaultOff: true },
  'opus-4-6': { label: 'Claude Opus 4.6', tier: 'flagship', gen: 'mid', disable: 'allow', forced: 'allow', sampling: 'allow', cacheMin: 4096 },
  'opus-4-5': { label: 'Claude Opus 4.5', tier: 'flagship', gen: 'old', effort: ['low', 'medium', 'high'], cacheMin: 4096, deprecated: '2027-01-22' },
  'opus-4-1': { label: 'Claude Opus 4.1', tier: 'flagship', gen: 'old', cacheMin: 1024, retired: '2026-08-05' },
  'opus-4': { label: 'Claude Opus 4', tier: 'flagship', gen: 'old', cacheMin: 1024, retired: '2026-06-15' },
  'opus-3': { label: 'Claude Opus 3', tier: 'flagship', gen: 'legacy', cacheMin: 1024, retired: '2026-01-05' },
  'sonnet-5-5': { label: 'Claude Sonnet 5.5', tier: 'mid', gen: 'new', disable: 'reject', forced: 'reject', sampling: 'default-only', cacheMin: 512 },
  'sonnet-5': { label: 'Claude Sonnet 5', tier: 'mid', gen: 'new', disable: 'allow', forced: 'allow', sampling: 'reject', cacheMin: 1024 },
  'sonnet-4-6': { label: 'Claude Sonnet 4.6', tier: 'mid', gen: 'mid', disable: 'allow', forced: 'allow', sampling: 'allow', cacheMin: 1024 },
  'sonnet-4-5': { label: 'Claude Sonnet 4.5', tier: 'mid', gen: 'old', cacheMin: 1024, retired: '2026-11-30', retiredNote: 'Amazon Bedrock 仍在提供' },
  'sonnet-4': { label: 'Claude Sonnet 4', tier: 'mid', gen: 'old', cacheMin: 1024, retired: '2026-06-15' },
  'sonnet-3-7': { label: 'Claude Sonnet 3.7', tier: 'mid', gen: 'old', cacheMin: 1024, retired: '2026-02-19' },
  'sonnet-3-5': { label: 'Claude Sonnet 3.5', tier: 'mid', gen: 'legacy', cacheMin: 1024, retired: '2025-10-28' },
  'sonnet-3': { label: 'Claude Sonnet 3', tier: 'mid', gen: 'legacy', cacheMin: 1024, retired: '2025-07-21' },
  'haiku-5-5': { label: 'Claude Haiku 5.5', tier: 'small', gen: 'new', disable: 'allow', forced: 'allow', sampling: 'default-only', cacheMin: 512 },
  'haiku-4-5': { label: 'Claude Haiku 4.5', tier: 'small', gen: 'old', cacheMin: 4096, contextK: 200, maxOutputK: 64 },
  'haiku-3-5': { label: 'Claude Haiku 3.5', tier: 'small', gen: 'legacy', cacheMin: 2048, retired: '2026-02-19' },
  'haiku-3': { label: 'Claude Haiku 3', tier: 'small', gen: 'legacy', cacheMin: 2048, retired: '2026-04-20' },
};

function claudeTraits(key, entry, version) {
  // 没收录的新型号：按版本号推断代际（≥4.7 视为新一代接口）
  const gen = entry?.gen ?? (version >= 4.7 ? 'new' : version >= 4.6 ? 'mid' : version >= 3.7 ? 'old' : 'legacy');
  const isNew = gen === 'new';
  const isMid = gen === 'mid';
  const known = Boolean(entry);
  const k = (v) => (known ? v : null); // 未收录型号的严格性预期一律视为无基线
  return {
    vision: true,
    tools: true,
    pdf: gen !== 'legacy' ? true : null,
    streaming: true,
    imageFormats: ['png', 'jpeg', 'gif', 'webp'],
    imageTier: version >= 4.7 ? CLAUDE_NEW_VISION : CLAUDE_STD_VISION,
    imageTokenFormula: 'claude-28',
    // 官方文档未明示动图行为；业内共识是只处理首帧。标为"参考基线"，不一票否决。
    animatedImage: { expected: 'first-frame', confidence: 'reference' },
    thinking: {
      supported: gen !== 'legacy',
      mode: isNew || isMid ? 'adaptive' : gen === 'old' ? 'budget' : 'none',
      // 不传 thinking 参数时是否会思考
      defaultOn: isNew && !entry?.thinkingDefaultOff,
      // 新一代默认 display=omitted：思考文本为空串，必须显式请求 summarized
      defaultDisplay: isNew ? 'omitted' : 'summarized',
      disable: k(entry?.disable ?? (gen === 'old' ? 'allow' : null)),
      budgetTokens: isNew ? k('reject') : isMid ? 'deprecated' : gen === 'old' ? 'required' : null,
      effort: entry?.effort ?? (isNew ? ['low', 'medium', 'high', 'xhigh', 'max'] : isMid ? ['low', 'medium', 'high', 'max'] : null),
    },
    strict: {
      // 非默认采样参数（如 temperature=0.3）
      sampling: k(entry?.sampling ?? (gen === 'old' || gen === 'legacy' ? 'allow' : null)),
      forcedToolChoice: k(entry?.forced ?? 'allow'),
      // 助手预填：4.6 及之后全部拒绝
      prefill: k(isNew || isMid ? 'reject' : 'allow'),
    },
    cacheMinTokens: entry?.cacheMin ?? null,
    webSearchTool: gen === 'legacy' ? null : isNew || isMid ? 'web_search_20260318' : 'web_search_20250305',
    structuredOutput: isNew || isMid || key === 'opus-4-5' || key === 'haiku-4-5' ? true : null,
    contextK: entry?.contextK ?? (isNew || isMid ? 1000 : 200),
    maxOutputK: entry?.maxOutputK ?? (isNew || isMid ? 128 : null),
    retired: entry?.retired ?? null,
    retiredNote: entry?.retiredNote ?? null,
    deprecated: entry?.deprecated ?? null,
    idPatterns: { message: /^msg_(01|bdrk_01|vrtx_01)[A-Za-z0-9]{20,}$/, toolUse: /^(toolu_(01|bdrk_01|vrtx_01)[A-Za-z0-9]{20,}|srvtoolu_[A-Za-z0-9]{20,})$/ },
  };
}

function parseClaude(norm) {
  const line = /(opus|sonnet|haiku|fable|mythos)/.exec(norm);
  if (!line) {
    if (/^claude-(2|instant)/.test(norm)) {
      return { key: 'claude-2', label: 'Claude 2.x', line: 'legacy', version: 2, traits: { ...claudeTraits('claude-2', null, 2), retired: '2025-07-21', vision: false } };
    }
    return { key: 'claude-unknown', label: 'Claude（未识别型号）', line: 'unknown', version: null, traits: claudeTraits('unknown', null, 99) };
  }
  const name = line[1] === 'mythos' ? 'fable' : line[1];
  // 取紧邻系列名前后的 1~2 段小整数作为版本号：claude-3-5-sonnet / claude-sonnet-4-5 / claude-opus-4
  const after = new RegExp(`${line[1]}-(\\d{1,2})(?:-(\\d{1,2}))?(?:$|-)`).exec(norm);
  const before = new RegExp(`(\\d{1,2})(?:-(\\d{1,2}))?-${line[1]}`).exec(norm);
  const m = after ?? before;
  let major = m ? Number(m[1]) : null;
  let minor = m && m[2] != null ? Number(m[2]) : null;
  if (major == null) return { key: `claude-${name}`, label: `Claude ${name}（未识别版本）`, line: name, version: null, traits: claudeTraits(name, null, 99) };
  const key = `${name}-${major}${minor != null ? `-${minor}` : ''}`;
  const version = major + (minor ?? 0) / 10;
  const entry = CLAUDE_TABLE[key] ?? null;
  const label = entry?.label ?? `Claude ${name[0].toUpperCase()}${name.slice(1)} ${major}${minor != null ? `.${minor}` : ''}`;
  return { key: `claude-${key}`, label, line: name, version, tier: entry?.tier ?? { opus: 'flagship', fable: 'flagship', sonnet: 'mid', haiku: 'small' }[name], known: Boolean(entry), traits: claudeTraits(key, entry, version) };
}

// ── OpenAI ───────────────────────────────────────────────────────────────────

function parseOpenAI(norm) {
  const reasoning = /^(o[1-9](-|$)|gpt-5|gpt-6|codex)/.test(norm) || /-codex/.test(norm);
  const small = /(mini|nano)/.test(norm);
  const noVision = /^(gpt-3|o1-mini|o3-mini|o1-preview)/.test(norm);
  let label = norm.replace(/^gpt-/, 'GPT-').replace(/^chatgpt-/, 'ChatGPT-');
  return {
    key: `openai-${norm}`,
    label,
    line: reasoning ? 'reasoning' : 'chat',
    tier: small ? 'small' : 'flagship',
    known: /^(gpt-(3-5|4|4o|4-1|5)|o[134])/.test(norm),
    traits: {
      vision: noVision ? false : true,
      tools: true,
      pdf: noVision ? null : true,
      streaming: true,
      imageFormats: ['png', 'jpeg', 'gif', 'webp'],
      imageTokenFormula: null, // 各型号口径不同（瓦片制 / patch 制），只做"像哪家"的匹配，不做硬判
      animatedImage: { expected: null, confidence: 'none' }, // 官方只承诺"非动画 GIF"
      thinking: {
        supported: reasoning,
        mode: reasoning ? 'openai-reasoning' : 'none',
        defaultOn: reasoning,
      },
      strict: {
        sampling: null, // 推理模型官方只接受默认 temperature，但很多网关会代为剥离参数，不作硬判
        forcedToolChoice: 'allow',
        prefill: null,
      },
      useMaxCompletionTokens: reasoning,
      cacheMinTokens: 1024,
      webSearchTool: null,
      structuredOutput: /^gpt-3/.test(norm) ? null : true,
      contextK: null,
      maxOutputK: null,
      idPatterns: { message: /^(chatcmpl-[A-Za-z0-9_-]{20,}|resp_[A-Za-z0-9]{20,})$/, toolUse: /^(call_[A-Za-z0-9]{20,}|fc_[A-Za-z0-9]{20,})$/ },
    },
  };
}

// ── Gemini ───────────────────────────────────────────────────────────────────

function parseGemini(norm) {
  const small = /(flash-lite|flash-8b|nano)/.test(norm);
  return {
    key: `google-${norm}`,
    label: norm.replace(/^gemini-/, 'Gemini ').replace(/-/g, ' '),
    line: /pro/.test(norm) ? 'pro' : /flash/.test(norm) ? 'flash' : 'other',
    tier: /pro/.test(norm) ? 'flagship' : small ? 'small' : 'mid',
    known: /^gemini-(1-5|2|3)/.test(norm),
    traits: {
      vision: /embedding|aqa|tts/.test(norm) ? false : true,
      tools: true,
      pdf: true,
      streaming: true,
      imageFormats: ['png', 'jpeg', 'webp'], // 官方列表：PNG/JPEG/WEBP/HEIC/HEIF，不含 GIF
      imageTokenFormula: null,
      animatedImage: { expected: null, confidence: 'none' },
      thinking: { supported: /^gemini-(2-5|3)/.test(norm), mode: 'gemini', defaultOn: /^gemini-(2-5|3)/.test(norm) },
      strict: { sampling: 'allow', forcedToolChoice: 'allow', prefill: null },
      cacheMinTokens: null,
      webSearchTool: 'google_search',
      structuredOutput: true,
      contextK: 1000,
      maxOutputK: null,
      idPatterns: null,
    },
  };
}

// ── 其他厂商（多数只有通用行为，视觉等能力按名称推断或留空）────────────────────

const OTHER_VENDORS = [
  { vendor: 'deepseek', label: 'DeepSeek', re: /deepseek/, self: /deepseek|深度求索/i, vision: false, reasoning: /reasoner|r1|think/ },
  { vendor: 'xai', label: 'xAI Grok', re: /grok/, self: /grok|xai/i, vision: null, reasoning: /reason|think|grok-[4-9]/ },
  { vendor: 'zhipu', label: '智谱 GLM', re: /(^|[^a-z])glm|chatglm|zhipu/, self: /glm|智谱|zhipu|chatglm/i, vision: (n) => (/\dv|vision/.test(n) ? true : null) },
  { vendor: 'moonshot', label: 'Moonshot Kimi', re: /kimi|moonshot/, self: /kimi|moonshot|月之暗面/i, vision: (n) => (/vision|k2-5|k3/.test(n) ? true : null) },
  { vendor: 'alibaba', label: '阿里通义 Qwen', re: /qwen|qwq|tongyi/, self: /qwen|通义|tongyi|阿里/i, vision: (n) => (/vl|omni|vision/.test(n) ? true : null), reasoning: /qwq|think/ },
  { vendor: 'bytedance', label: '字节豆包', re: /doubao|skylark/, self: /doubao|豆包|字节/i, vision: (n) => (/vision|seed/.test(n) ? true : null) },
  { vendor: 'baidu', label: '百度文心', re: /ernie|wenxin/, self: /ernie|文心|百度/i, vision: null },
  { vendor: 'minimax', label: 'MiniMax', re: /minimax|abab/, self: /minimax|海螺/i, vision: null },
  { vendor: 'meta', label: 'Meta Llama', re: /llama/, self: /llama|meta/i, vision: (n) => (/vision/.test(n) ? true : null) },
  { vendor: 'mistral', label: 'Mistral', re: /mistral|mixtral|codestral|pixtral|magistral/, self: /mistral/i, vision: (n) => (/pixtral/.test(n) ? true : null) },
  { vendor: 'tencent', label: '腾讯混元', re: /hunyuan/, self: /hunyuan|混元|腾讯/i, vision: null },
  { vendor: 'stepfun', label: '阶跃星辰', re: /^step-/, self: /step|阶跃/i, vision: null },
];

function parseOther(norm, v) {
  const vision = typeof v.vision === 'function' ? v.vision(norm) : v.vision;
  const reasoning = v.reasoning ? v.reasoning.test(norm) : false;
  return {
    key: `${v.vendor}-${norm}`,
    label: `${v.label} · ${norm}`,
    line: 'chat',
    tier: /(mini|lite|flash|small|nano|turbo|air|tiny)/.test(norm) ? 'small' : 'flagship',
    known: false,
    traits: {
      vision,
      tools: true,
      pdf: null,
      streaming: true,
      imageFormats: vision ? ['png', 'jpeg'] : [],
      imageTokenFormula: null,
      animatedImage: { expected: null, confidence: 'none' },
      thinking: { supported: reasoning, mode: reasoning ? 'reasoning-content' : 'none', defaultOn: reasoning },
      strict: { sampling: 'allow', forcedToolChoice: null, prefill: null },
      cacheMinTokens: null,
      webSearchTool: null,
      structuredOutput: null,
      contextK: null,
      maxOutputK: null,
      idPatterns: null,
    },
  };
}

// 各厂商"自称"关键词，用于身份自述探针识别"声称 A 实为 B"
export const VENDOR_SELF_PATTERNS = {
  anthropic: /claude|anthropic/i,
  openai: /\bgpt\b|gpt-|chatgpt|openai|\bo[134]\b/i,
  google: /gemini|google|bard|palm/i,
  ...Object.fromEntries(OTHER_VENDORS.map((v) => [v.vendor, v.self])),
};

export const VENDOR_LABELS = {
  anthropic: 'Anthropic Claude',
  openai: 'OpenAI',
  google: 'Google Gemini',
  ...Object.fromEntries(OTHER_VENDORS.map((v) => [v.vendor, v.label])),
  unknown: '未识别厂商',
};

/**
 * 把用户填写的模型名解析为家族信息。
 * @returns {{vendor, vendorLabel, key, label, line, tier, known, nativeProtocol, norm, traits}}
 */
export function resolveFamily(modelName) {
  const norm = normalizeModelName(modelName);
  let vendor = 'unknown';
  let nativeProtocol = 'openai-chat';
  let parsed = null;

  if (/claude|(^|[^a-z])(opus|sonnet|haiku|fable|mythos)([^a-z]|$)/.test(norm)) {
    vendor = 'anthropic';
    nativeProtocol = 'anthropic';
    parsed = parseClaude(norm);
  } else if (/^(gpt|chatgpt|o[1-9](-|$)|text-davinci|davinci|codex)|-codex/.test(norm)) {
    vendor = 'openai';
    parsed = parseOpenAI(norm);
  } else if (/gemini|^(gemma|learnlm)/.test(norm)) {
    vendor = 'google';
    nativeProtocol = 'gemini';
    parsed = parseGemini(norm);
  } else {
    const v = OTHER_VENDORS.find((o) => o.re.test(norm));
    if (v) {
      vendor = v.vendor;
      parsed = parseOther(norm, v);
    }
  }

  if (!parsed) {
    parsed = {
      key: `unknown-${norm}`,
      label: String(modelName),
      line: 'unknown',
      tier: null,
      known: false,
      traits: {
        vision: null,
        tools: null,
        pdf: null,
        streaming: true,
        imageFormats: [],
        imageTokenFormula: null,
        animatedImage: { expected: null, confidence: 'none' },
        thinking: { supported: null, mode: 'none', defaultOn: false },
        strict: { sampling: null, forcedToolChoice: null, prefill: null },
        cacheMinTokens: null,
        webSearchTool: null,
        structuredOutput: null,
        contextK: null,
        maxOutputK: null,
        idPatterns: null,
      },
    };
  }

  return {
    vendor,
    vendorLabel: VENDOR_LABELS[vendor],
    nativeProtocol,
    norm,
    requested: String(modelName),
    known: Boolean(parsed.known),
    ...parsed,
  };
}

/** 响应里返回的 model 字段是否与请求的模型属于同一型号（容忍日期后缀、渠道前缀等写法差异）。 */
export function sameModel(requested, returned) {
  if (!returned) return null;
  const a = resolveFamily(requested);
  const b = resolveFamily(returned);
  if (a.norm === b.norm) return { same: true, sameVendor: true, a, b };
  if (a.vendor !== b.vendor) return { same: false, sameVendor: a.vendor === 'unknown' || b.vendor === 'unknown' ? null : false, a, b };
  return { same: a.key === b.key, sameVendor: true, a, b };
}

// ── Claude 图片计费 ───────────────────────────────────────────────────────────

/**
 * Claude 官方的图片 token 口径：ceil(w/28) × ceil(h/28)，超限的图先等比缩小。
 * 移植自官方 vision-coordinates 文档中的 resized_size()。
 */
export function claudeImageTokens(width, height, tier = CLAUDE_STD_VISION) {
  const { maxEdge, maxTokens } = tier;
  const fits = (w, h) =>
    Math.ceil(w / 28) * 28 <= maxEdge && Math.ceil(h / 28) * 28 <= maxEdge && Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;
  // Python 的 round() 是"四舍六入五成双"，官方实现依赖这一点
  const pyRound = (x) => {
    const f = Math.floor(x);
    const d = x - f;
    if (d < 0.5) return f;
    if (d > 0.5) return f + 1;
    return f % 2 === 0 ? f : f + 1;
  };
  const resized = (w, h) => {
    if (fits(w, h)) return [w, h];
    if (h > w) {
      const [rh, rw] = resized(h, w);
      return [rw, rh];
    }
    const aspect = w / h;
    let lo = 1;
    let hi = w;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (fits(mid, Math.max(pyRound(mid / aspect), 1))) lo = mid;
      else hi = mid;
    }
    return [lo, Math.max(pyRound(lo / aspect), 1)];
  };
  const [w, h] = resized(width, height);
  return { tokens: Math.ceil(w / 28) * Math.ceil(h / 28), width: w, height: h, resized: w !== width || h !== height };
}

/**
 * 其他厂商公开过的图片计费口径，用来回答"这个图片 token 数像是哪家的算法"。
 * 只用于溯源提示，不作为硬证据。
 */
export function imageTokenCandidates(width, height) {
  const out = [];
  out.push({ id: 'claude-28', label: 'Claude（28px 网格）', tokens: claudeImageTokens(width, height, CLAUDE_NEW_VISION).tokens });
  // OpenAI 瓦片制（GPT-4o / 4.1 / 4-turbo，detail=high）：先缩到 2048 框内，再把短边缩到 768，按 512 瓦片计
  {
    let w = width;
    let h = height;
    const s1 = Math.min(1, 2048 / Math.max(w, h));
    w *= s1;
    h *= s1;
    const s2 = Math.min(1, 768 / Math.min(w, h));
    w *= s2;
    h *= s2;
    const tiles = Math.ceil(w / 512) * Math.ceil(h / 512);
    out.push({ id: 'openai-tile', label: 'OpenAI 瓦片制（85 + 170×瓦片）', tokens: 85 + 170 * tiles });
    out.push({ id: 'openai-low', label: 'OpenAI detail=low（固定 85）', tokens: 85 });
  }
  // OpenAI patch 制（32px patch，上限 1536）
  {
    let patches = Math.ceil(width / 32) * Math.ceil(height / 32);
    if (patches > 1536) patches = 1536;
    out.push({ id: 'openai-patch', label: 'OpenAI patch 制（32px，未乘系数）', tokens: patches });
  }
  // Gemini 2.x：两边都 ≤384 记 258，否则按 768 瓦片 ×258
  {
    let tokens = 258;
    if (width > 384 || height > 384) {
      const unit = Math.floor(Math.min(width, height) / 1.5);
      const size = Math.max(256, Math.min(768, unit));
      tokens = 258 * Math.ceil(width / size) * Math.ceil(height / size);
    }
    out.push({ id: 'gemini-258', label: 'Gemini（258×瓦片）', tokens });
  }
  return out;
}
