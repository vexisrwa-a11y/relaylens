// 模拟中转站 · 官方后端式的请求校验（仅 Anthropic Messages 做全套；其余协议只查必填项）。
// 这些规则对应检测站"协议严格性"探针里的每一项：诚实的模拟站必须全部拒绝。
import { resolveFamily } from '../server/engine/families.mjs';
import { imageInfo } from '../server/media/inspect.mjs';
import { verifyThinking } from './brain.mjs';

const TOP_KEYS = new Set(['model', 'max_tokens', 'messages', 'system', 'stream', 'tools', 'tool_choice', 'thinking', 'output_config', 'output_format', 'temperature', 'top_p', 'top_k', 'stop_sequences', 'metadata', 'service_tier', 'context_management', 'mcp_servers', 'container']);
const BLOCK_KEYS = {
  text: ['type', 'text', 'cache_control', 'citations'],
  image: ['type', 'source', 'cache_control'],
  document: ['type', 'source', 'cache_control', 'title', 'context', 'citations'],
  tool_use: ['type', 'id', 'name', 'input', 'cache_control'],
  tool_result: ['type', 'tool_use_id', 'content', 'is_error', 'cache_control'],
  thinking: ['type', 'thinking', 'signature'],
  redacted_thinking: ['type', 'data'],
};

const bad = (message, status = 400, type = 'invalid_request_error') => ({ status, type, message });

export function validateAnthropic(body, headers, { verifySignatures = true } = {}) {
  for (const beta of String(headers['anthropic-beta'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!/^[a-z0-9-]+-20\d{2}-\d{2}-\d{2}$/.test(beta)) return bad(`Unexpected value(s) \`${beta}\` for the \`anthropic-beta\` header. Please consult our documentation at docs.anthropic.com or try again without the header.`);
  }
  for (const k of Object.keys(body)) if (!TOP_KEYS.has(k)) return bad(`${k}: Extra inputs are not permitted`);
  if (typeof body.model !== 'string' || !body.model) return bad('model: Field required');
  const family = resolveFamily(body.model);
  if (family.vendor === 'unknown') return bad(`model: ${body.model}`, 404, 'not_found_error');
  const tr = family.traits;
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1) return bad(body.max_tokens == null ? 'max_tokens: Field required' : 'max_tokens: Input should be greater than or equal to 1');
  if (!Array.isArray(body.messages) || !body.messages.length) return bad('messages: at least one message is required');

  let breakpoints = 0;
  const countCache = (b) => {
    if (b && typeof b === 'object' && b.cache_control) breakpoints++;
  };
  if (Array.isArray(body.system)) body.system.forEach(countCache);
  for (const [i, m] of body.messages.entries()) {
    for (const k of Object.keys(m)) if (k !== 'role' && k !== 'content') return bad(`messages.${i}.${k}: Extra inputs are not permitted`);
    if (m.role === 'system') return bad('messages: Unexpected role "system". The Messages API accepts a top-level `system` parameter, not "system" as an input message role.');
    if (m.role !== 'user' && m.role !== 'assistant') return bad(`messages.${i}.role: Input should be 'user' or 'assistant'`);
    if (typeof m.content === 'string') continue;
    if (!Array.isArray(m.content)) return bad(`messages.${i}.content: Input should be a valid list`);
    for (const [j, b] of m.content.entries()) {
      const allowed = BLOCK_KEYS[b?.type];
      if (!allowed) continue; // 其余块类型（服务端工具等）不细查
      for (const k of Object.keys(b)) if (!allowed.includes(k)) return bad(`messages.${i}.content.${j}.${b.type}.${k}: Extra inputs are not permitted`);
      countCache(b);
      if (b.type === 'image' && b.source?.type === 'base64' && !imageInfo(Buffer.from(String(b.source.data ?? ''), 'base64'))) return bad(`messages.${i}.content.${j}.image.source.base64: Could not process image`);
      if (b.type === 'thinking' && verifySignatures && !verifyThinking(b.thinking ?? '', b.signature)) return bad(`messages.${i}.content.${j}: Invalid \`signature\` in \`thinking\` block`);
    }
  }
  if (breakpoints > 4) return bad(`A maximum of 4 blocks with cache_control may be provided. Found ${breakpoints}.`);

  if (body.temperature != null) {
    if (typeof body.temperature !== 'number' || body.temperature < 0 || body.temperature > 1) return bad('temperature: Input should be less than or equal to 1');
    if (tr.strict.sampling === 'reject' || (tr.strict.sampling === 'default-only' && body.temperature !== 1)) return bad('`temperature` is deprecated for this model.');
  }
  const th = body.thinking;
  if (th) {
    if (th.type === 'enabled') {
      if (tr.thinking.budgetTokens === 'reject') return bad('"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior.');
      if (!(th.budget_tokens >= 1024)) return bad('thinking.enabled.budget_tokens: Input should be greater than or equal to 1024');
      if (th.budget_tokens >= body.max_tokens) return bad('`max_tokens` must be greater than `thinking.budget_tokens`.');
    } else if (th.type === 'adaptive') {
      if (tr.thinking.mode !== 'adaptive') return bad('thinking.type.adaptive is not supported for this model.');
    } else if (th.type === 'disabled') {
      if (tr.thinking.disable === 'reject') return bad('thinking.type.disabled is not supported for this model.');
    } else return bad('thinking.type: Input should be \'enabled\', \'disabled\' or \'adaptive\'');
  }
  if (body.messages[body.messages.length - 1].role === 'assistant' && tr.strict.prefill === 'reject') return bad('This model does not support assistant message prefill. The conversation must end with a user message.');
  if (['tool', 'any'].includes(body.tool_choice?.type) && tr.strict.forcedToolChoice === 'reject') return bad('tool_choice: forced tool use is not supported while thinking is enabled for this model.');
  const effort = body.output_config?.effort;
  if (effort && !(tr.thinking.effort ?? []).includes(effort)) return bad(`output_config.effort: '${effort}' is not supported for this model.`);
  return null;
}

/** OpenAI / Gemini 协议的最小校验。 */
export function validateBasic(N) {
  if (typeof N.model !== 'string' || !N.model) return { status: 400, type: 'invalid_request_error', message: 'you must provide a model parameter' };
  if (resolveFamily(N.model).vendor === 'unknown') return { status: 404, type: N.protocol === 'gemini' ? 'NOT_FOUND' : 'invalid_request_error', message: `The model \`${N.model}\` does not exist or you do not have access to it.`, code: 'model_not_found' };
  if (!N.messages.length) return { status: 400, type: N.protocol === 'gemini' ? 'INVALID_ARGUMENT' : 'invalid_request_error', message: N.protocol === 'gemini' ? 'contents is not specified' : "Invalid 'messages': empty array. Expected an array with minimum length 1, but got an empty array instead." };
  return null;
}
