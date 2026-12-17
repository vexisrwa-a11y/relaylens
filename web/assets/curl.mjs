// 接口地址与 API Key 的输入清洗 + cURL 粘贴解析。
// 目标站允许把一条 curl 命令直接粘进"网关地址"框：这里解析出地址、密钥、模型和协议，填回表单。
// 纯函数，不碰 DOM，方便单独测试。

const stripMatchingQuotes = (input) => {
  let s = String(input ?? '').trim();
  while (s.length >= 2) {
    const a = s[0];
    const b = s[s.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'") || (a === '`' && b === '`')) s = s.slice(1, -1).trim();
    else break;
  }
  return s;
};

/** 去掉零宽字符、换行、成对引号，以及重复的 Authorization: / Bearer / x-api-key 前缀。 */
export function cleanApiKey(raw) {
  if (!raw) return { value: '', changed: false };
  let s = String(raw).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  s = stripMatchingQuotes(s);
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s.replace(/^(?:authorization\s*:\s*)/i, '');
    s = s.replace(/^(?:bearer\s+)/i, '');
    s = s.replace(/^(?:x-api-key|api-key)\s*[:=]\s*/i, '');
    s = stripMatchingQuotes(s);
  }
  s = s.replace(/[\r\n\t]+/g, '').trim();
  s = stripMatchingQuotes(s);
  return { value: s, changed: s !== raw };
}

const LOCAL_HOST_RE = /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/|$)/i;
const BARE_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+|localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[[0-9a-f:]+\])(?::\d+)?(?:\/.*)?$/i;

const ENDPOINT_SUFFIXES = [
  [/\/v1\/chat\/completions\/?$/i, 'openai-chat'],
  [/\/chat\/completions\/?$/i, 'openai-chat'],
  [/\/v1\/messages\/?$/i, 'anthropic'],
  [/\/messages\/?$/i, 'anthropic'],
  [/\/v1\/responses\/?$/i, 'openai-responses'],
  [/\/responses\/?$/i, 'openai-responses'],
];

/** 清洗网关地址：去掉引号/查询串，裸域名自动补协议，剥掉 /chat/completions 等端点后缀，并尽量推断协议。 */
export function cleanBaseUrl(raw) {
  if (!raw) return { value: '', changed: false };
  let s = String(raw).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  s = stripMatchingQuotes(s);
  s = s.replace(/[\r\n\t]+/g, '').trim();
  if (!s) return { value: '', changed: raw !== '' };
  const q = s.search(/[?#]/);
  if (q >= 0) s = s.slice(0, q).trim();
  if (!/^https?:\/\//i.test(s) && BARE_HOST_RE.test(s)) s = `${LOCAL_HOST_RE.test(s) ? 'http' : 'https'}://${s}`;
  let protocol;
  try {
    const u = new URL(s);
    let pathname = u.pathname;
    for (const [re, proto] of ENDPOINT_SUFFIXES) {
      if (re.test(pathname)) {
        pathname = pathname.replace(re, '');
        protocol = proto;
        break;
      }
    }
    pathname = pathname.replace(/\/+$/, '');
    s = pathname ? `${u.protocol}//${u.host}${pathname}` : `${u.protocol}//${u.host}`;
  } catch {
    for (const [re, proto] of ENDPOINT_SUFFIXES) {
      if (re.test(s)) {
        s = s.replace(re, '');
        protocol = proto;
        break;
      }
    }
    s = s.replace(/\/+$/, '');
  }
  return { value: s, protocol, changed: s !== raw };
}

/** 把 shell 里的单引号 / 双引号 / 续行拆成 token。 */
function tokenizeShell(input) {
  const joined = String(input).replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ');
  const tokens = [];
  let cur = '';
  let inToken = false;
  let quote = null;
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < joined.length && /["\\$`]/.test(joined[i + 1])) {
        cur += joined[++i];
        continue;
      }
      if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = '';
        inToken = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < joined.length) {
      cur += joined[++i];
      inToken = true;
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (inToken) tokens.push(cur);
  return tokens;
}

function modelFromBody(body) {
  const t = String(body ?? '').trim();
  if (!t) return undefined;
  try {
    const j = JSON.parse(t);
    if (typeof j?.model === 'string' && j.model.trim()) return j.model.trim();
  } catch {
    const m = /"model"\s*:\s*"([^"]+)"/.exec(t);
    if (m && m[1].trim()) return m[1].trim();
  }
  return undefined;
}

const SKIP_VALUE = new Set(['-X', '--request', '-u', '--user', '-A', '--user-agent', '-x', '--proxy', '-o', '--output', '-m', '--max-time', '--connect-timeout', '-w', '--write-out']);

/**
 * 解析一段 curl 命令。返回 {baseUrl, key, model, protocol}；不是 curl 或解析不出任何字段时返回 null。
 * @param {string} raw
 * @returns {{baseUrl?: string, key?: string, model?: string, protocol?: string}|null}
 */
export function parseCurlSnippet(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!/^curl(?:\.exe)?\s+/i.test(trimmed)) return null;
  const tokens = tokenizeShell(trimmed);
  if (tokens.length < 2) return null;
  let rawUrl = '';
  let key = '';
  let model = '';
  let protocolHint;
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (tok === '--url' && i + 1 < tokens.length) {
      rawUrl = tokens[++i];
      continue;
    }
    if (tok.startsWith('--url=')) {
      rawUrl = tok.slice(6);
      continue;
    }
    if (tok === '-H' || tok === '--header' || tok.startsWith('--header=')) {
      const header = tok.startsWith('--header=') ? tok.slice(9) : tokens[++i] || '';
      const colon = header.indexOf(':');
      if (colon > 0) {
        const name = header.slice(0, colon).trim().toLowerCase();
        const val = header.slice(colon + 1).trim();
        if (name === 'authorization' || name === 'x-api-key' || name === 'api-key') {
          const cleaned = cleanApiKey(val).value;
          if (cleaned) key = cleaned;
        } else if (name === 'anthropic-version' || name === 'anthropic-beta') {
          if (!protocolHint) protocolHint = 'anthropic';
        }
      }
      continue;
    }
    if (tok === '-d' || tok === '--data' || tok === '--data-raw' || tok === '--data-binary' || tok === '--data-ascii' || /^--data(?:-(?:raw|binary|ascii))?=/.test(tok)) {
      const data = tok.includes('=') ? tok.slice(tok.indexOf('=') + 1) : tokens[++i] || '';
      const found = modelFromBody(data);
      if (found) model = found;
      continue;
    }
    if (SKIP_VALUE.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith('-')) continue;
    if (!rawUrl && (/^https?:\/\//i.test(tok) || BARE_HOST_RE.test(tok))) rawUrl = tok;
  }
  let baseUrl;
  let protocol = protocolHint;
  if (rawUrl) {
    const c = cleanBaseUrl(rawUrl);
    if (c.value) baseUrl = c.value;
    if (c.protocol) protocol = c.protocol;
  }
  if (!baseUrl && !key && !model) return null;
  const out = {};
  if (baseUrl) out.baseUrl = baseUrl;
  if (key) out.key = key;
  if (model) out.model = model;
  if (protocol) out.protocol = protocol;
  return out;
}

/** 给表单用：判断输入是不是 cURL 命令（以 curl 开头，或粘贴了带 -H / --data 的整条命令）。 */
export const looksLikeCurl = (text) => /^\s*curl(?:\.exe)?\s+/i.test(String(text ?? ''));
