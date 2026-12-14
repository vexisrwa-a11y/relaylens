// 错误体解析与脱敏。
//
// 错误体的"形状"本身就是证据：声称是 Anthropic 官方渠道，报错却是 OpenAI 的结构，
// 说明中间有协议转换层；带 "(request id: 2025…)" 尾巴的是 one-api / new-api 系网关。

/** 把密钥从任意文本里抹掉。报告、日志、错误信息落盘前都要过这一道。 */
export function makeRedactor(secrets) {
  const list = [...new Set((secrets ?? []).filter((s) => typeof s === 'string' && s.length >= 6))];
  // 长的先替换，避免短串把长串切碎
  list.sort((a, b) => b.length - a.length);
  const variants = [];
  for (const s of list) {
    variants.push(s);
    try {
      variants.push(encodeURIComponent(s));
      variants.push(Buffer.from(s, 'utf8').toString('base64'));
    } catch {
      /* ignore */
    }
  }
  return function redact(value) {
    if (value == null) return value;
    if (typeof value === 'string') {
      let out = value;
      for (const v of variants) if (v && out.includes(v)) out = out.split(v).join('[已脱敏]');
      return out;
    }
    if (Array.isArray(value)) return value.map(redact);
    if (typeof value === 'object') {
      const o = {};
      for (const [k, v] of Object.entries(value)) {
        o[k] = /^(authorization|x-api-key|x-goog-api-key|api-key|proxy-authorization|cookie|set-cookie)$/i.test(k) ? '[已脱敏]' : redact(v);
      }
      return o;
    }
    return value;
  };
}

export function truncate(text, max = 2000) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}…（共 ${s.length} 字符，已截断）` : s;
}

/** 把超长的 base64 数据替换成占位符，避免证据里塞进几十 KB 的图片数据。 */
export function elideBinary(value, depth = 0) {
  if (depth > 12) return value;
  if (typeof value === 'string') {
    if (value.length > 400 && /^data:[\w/+.-]+;base64,/.test(value)) {
      return `${value.slice(0, value.indexOf(',') + 1)}…（base64 ${value.length} 字符）`;
    }
    if (value.length > 1200 && /^[A-Za-z0-9+/=_-]+$/.test(value)) return `…（base64/密文 ${value.length} 字符）`;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => elideBinary(v, depth + 1));
  if (value && typeof value === 'object') {
    const o = {};
    for (const [k, v] of Object.entries(value)) o[k] = elideBinary(v, depth + 1);
    return o;
  }
  return value;
}

const GATEWAY_SIGNATURES = [
  { id: 'new-api', label: 'new-api / one-api 系', re: /new_api_error|one_api_error|\(request id: \d{10,}/i },
  { id: 'new-api', label: 'new-api / one-api 系', re: /当前分组.*负载.*饱和|该令牌状态不可用|无可用渠道|用户额度不足|令牌额度|当前分组 .* 下对于模型/ },
  { id: 'litellm', label: 'LiteLLM', re: /litellm\.|LiteLLM|litellm_params/ },
  { id: 'openrouter', label: 'OpenRouter', re: /openrouter/i },
  { id: 'cloudflare', label: 'Cloudflare', re: /cloudflare|cf-ray|error code: 5\d\d/i },
  { id: 'bedrock', label: 'AWS Bedrock', re: /bedrock|ValidationException|ThrottlingException|AccessDeniedException|amazonaws/i },
  { id: 'vertex', label: 'Google Vertex AI', re: /vertex|aiplatform\.googleapis|publishers\/anthropic/i },
  { id: 'azure', label: 'Azure OpenAI', re: /azure|content_filter_result|DeploymentNotFound/i },
  { id: 'kiro', label: 'Kiro / Amazon Q 逆向渠道', re: /kiro|codewhisperer|amazon ?q|q developer/i },
  { id: 'nginx', label: 'nginx', re: /<center>nginx|nginx\/\d/i },
];

/** 从一段文本（错误信息/响应头拼接）里找网关或上游渠道的蛛丝马迹。 */
export function detectGatewaySignatures(text) {
  const hits = [];
  const s = String(text ?? '');
  for (const sig of GATEWAY_SIGNATURES) {
    if (sig.re.test(s) && !hits.some((h) => h.id === sig.id)) hits.push({ id: sig.id, label: sig.label });
  }
  return hits;
}

/**
 * 解析非 2xx 响应体。
 * @returns {{status, shape, type, message, code, param, requestId, raw}}
 *   shape: anthropic | openai | gemini | newapi | custom | html | text | empty
 */
export function parseErrorBody(status, bodyText, headers = {}) {
  const raw = String(bodyText ?? '');
  const out = { status, shape: 'empty', type: null, message: '', code: null, param: null, requestId: null, raw: truncate(raw, 1500) };
  out.requestId = headers['request-id'] ?? headers['x-request-id'] ?? null;
  if (!raw.trim()) {
    out.message = `HTTP ${status}（空响应体）`;
    return out;
  }
  if (/^\s*</.test(raw)) {
    out.shape = 'html';
    const title = /<title>([^<]*)<\/title>/i.exec(raw);
    out.message = `HTTP ${status}（返回了 HTML 页面${title ? `：${title[1].trim()}` : ''}）`;
    return out;
  }
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    out.shape = 'text';
    out.message = truncate(raw.trim(), 400);
    return out;
  }
  const e = json?.error;
  if (json?.type === 'error' && e && typeof e === 'object') {
    out.shape = 'anthropic';
    out.type = e.type ?? null;
    out.message = String(e.message ?? '');
    out.code = e.details?.error_code ?? null;
    out.requestId = json.request_id ?? out.requestId;
  } else if (e && typeof e === 'object') {
    out.type = e.type ?? e.status ?? null;
    out.message = String(e.message ?? '');
    out.code = e.code ?? null;
    out.param = e.param ?? null;
    if (typeof e.code === 'number' && typeof e.status === 'string') out.shape = 'gemini';
    else if (/new_api_error|one_api_error|upstream_error/.test(String(e.type ?? ''))) out.shape = 'newapi';
    else out.shape = 'openai';
  } else if (typeof e === 'string') {
    out.shape = 'custom';
    out.message = e;
  } else {
    out.shape = 'custom';
    out.message = String(json?.message ?? json?.msg ?? json?.detail ?? json?.error_description ?? truncate(raw, 400));
    out.code = json?.code ?? null;
    out.type = json?.type ?? null;
  }
  if (!out.message) out.message = `HTTP ${status}`;
  if (out.shape !== 'newapi' && /\(request id: \d{10,}/.test(out.message)) out.gatewayTail = true;
  return out;
}

/** 给人看的一行错误描述。 */
export function describeError(err) {
  if (!err) return '';
  const parts = [`HTTP ${err.status}`];
  if (err.type) parts.push(err.type);
  if (err.message) parts.push(truncate(err.message, 300));
  return parts.join(' · ');
}
