// 网关地址解析。用户会填各种写法：
//   https://relay.example            https://relay.example/v1
//   https://relay.example/v1/chat/completions      https://relay.example/v1/messages
//   https://open.bigmodel.cn/api/paas/v4           https://generativelanguage.googleapis.com/v1beta
// 这里把它们统一成"根地址 + 是否自带版本段"，再按协议拼出真正的端点。

export const PROTOCOLS = ['anthropic', 'openai-chat', 'openai-responses', 'gemini'];

export const PROTOCOL_LABELS = {
  anthropic: 'Anthropic Messages',
  'openai-chat': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  gemini: 'Gemini generateContent',
};

/**
 * @returns {{ origin: string, base: string, root: string, version: string|null, hint: string|null, href: string }}
 *   base  = 去掉已知端点后缀后的地址（保留版本段）
 *   root  = 再去掉版本段的地址
 *   hint  = 从用户填的后缀里看出来的协议（没有则为 null）
 */
export function analyzeBaseUrl(raw) {
  let s = String(raw ?? '').trim();
  if (!s) throw new Error('接口地址不能为空');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`接口地址不是合法的 URL：${String(raw).slice(0, 200)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('接口地址只支持 http / https');
  if (u.username || u.password) throw new Error('接口地址中不要包含用户名或密码');

  let path = u.pathname.replace(/\/+$/, '');
  let hint = null;
  const strip = (re, protocol) => {
    if (re.test(path)) {
      path = path.replace(re, '');
      if (protocol) hint = protocol;
      return true;
    }
    return false;
  };
  strip(/\/chat\/completions$/i, 'openai-chat') ||
    strip(/\/messages(\/count_tokens)?$/i, 'anthropic') ||
    strip(/\/responses$/i, 'openai-responses') ||
    strip(/\/models\/[^/]+:(stream)?generatecontent$/i, 'gemini') ||
    strip(/\/completions$/i, 'openai-chat') ||
    strip(/\/models$/i, null);
  path = path.replace(/\/+$/, '');

  const vm = /\/(v\d+(?:(?:alpha|beta)\d*)?)$/i.exec(path);
  const version = vm ? vm[1].toLowerCase() : null;
  const rootPath = vm ? path.slice(0, vm.index) : path;
  const origin = u.origin;
  if (!hint && /generativelanguage\.googleapis\.com$/i.test(u.hostname)) hint = 'gemini';
  if (!hint && /(^|\.)anthropic\.com$/i.test(u.hostname)) hint = 'anthropic';
  return { origin, base: origin + path, root: origin + rootPath, version, hint, href: origin + path, host: u.host, secure: u.protocol === 'https:' };
}

/** 某协议的主端点。 */
export function endpointFor(protocol, info, model, { stream = false } = {}) {
  const versionedBase = info.version ? info.base : `${info.root}/v1`;
  switch (protocol) {
    case 'anthropic':
      return `${versionedBase}/messages`;
    case 'openai-chat':
      return `${versionedBase}/chat/completions`;
    case 'openai-responses':
      return `${versionedBase}/responses`;
    case 'gemini': {
      const gbase = info.version && /beta|alpha/.test(info.version) ? info.base : `${info.root}/v1beta`;
      const name = encodeURIComponent(String(model).replace(/^models\//, ''));
      return stream ? `${gbase}/models/${name}:streamGenerateContent?alt=sse` : `${gbase}/models/${name}:generateContent`;
    }
    default:
      throw new Error(`未知协议：${protocol}`);
  }
}

export function modelsEndpoint(protocol, info) {
  if (protocol === 'gemini') {
    const gbase = info.version && /beta|alpha/.test(info.version) ? info.base : `${info.root}/v1beta`;
    return `${gbase}/models`;
  }
  return `${info.version ? info.base : `${info.root}/v1`}/models`;
}

export function countTokensEndpoint(info) {
  return `${info.version ? info.base : `${info.root}/v1`}/messages/count_tokens`;
}

/** 认证头。mode 用于 401 时的回退尝试。 */
export function authHeaders(protocol, apiKey, mode = 'default') {
  switch (protocol) {
    case 'anthropic':
      if (mode === 'bearer') return { authorization: `Bearer ${apiKey}` };
      if (mode === 'x-api-key') return { 'x-api-key': apiKey };
      // 官方接口两者同时出现时以 x-api-key 为准；中转站则两种都有人用
      return { 'x-api-key': apiKey, authorization: `Bearer ${apiKey}` };
    case 'gemini':
      if (mode === 'bearer') return { authorization: `Bearer ${apiKey}` };
      if (mode === 'both') return { 'x-goog-api-key': apiKey, authorization: `Bearer ${apiKey}` };
      return { 'x-goog-api-key': apiKey };
    default:
      return { authorization: `Bearer ${apiKey}` };
  }
}

export const AUTH_FALLBACKS = {
  anthropic: ['default', 'x-api-key', 'bearer'],
  gemini: ['default', 'both', 'bearer'],
  'openai-chat': ['default'],
  'openai-responses': ['default'],
};
