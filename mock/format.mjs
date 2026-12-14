// 模拟中转站 · 响应格式化：把内部结果 R 写成四种协议的 JSON 响应或 SSE 事件序列。
//
// R: { id, model, text, thinking:{text,signature}|null, toolCalls:[{id,name,input}], serverBlocks:[],
//      stopReason:'end'|'max_tokens'|'stop_sequence'|'tool_use', stopSequence,
//      usage:{input, output, cacheRead, cacheWrite, reasoning, searches} }   // cacheRead===undefined → 不输出缓存字段
import { randomBytes } from 'node:crypto';

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const rid = (n = 24) => Array.from(randomBytes(n), (b) => B62[b % 62]).join('');
const now = () => Math.floor(Date.now() / 1000);

/** 把文本切成"像 token 一样"的小段，用于流式增量。 */
export function chunksOf(text) {
  return String(text ?? '').match(/[一-鿿]{1,3}|[^\s一-鿿]+\s*|\s+/g) ?? [];
}

const jsonChunks = (obj) => JSON.stringify(obj ?? {}).match(/.{1,12}/gs) ?? ['{}'];

// ── Anthropic ────────────────────────────────────────────────────────────────

const A_STOP = { end: 'end_turn', max_tokens: 'max_tokens', stop_sequence: 'stop_sequence', tool_use: 'tool_use' };

function anthropicUsage(u, final = true) {
  const out = { input_tokens: u.input };
  if (u.cacheRead !== undefined) {
    out.cache_creation_input_tokens = u.cacheWrite ?? 0;
    out.cache_read_input_tokens = u.cacheRead ?? 0;
  }
  out.output_tokens = final ? u.output : 1;
  if (final && u.searches) out.server_tool_use = { web_search_requests: u.searches };
  if (u.extra) Object.assign(out, u.extra);
  return out;
}

function anthropicBlocks(R) {
  const blocks = [];
  if (R.thinking) blocks.push({ type: 'thinking', thinking: R.thinking.text, ...(R.thinking.signature != null ? { signature: R.thinking.signature } : {}) });
  blocks.push(...(R.serverBlocks ?? []));
  if (R.text || !R.toolCalls.length) blocks.push({ type: 'text', text: R.text });
  for (const c of R.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input });
  return blocks;
}

export const anthropicFormat = {
  json(R) {
    return { id: R.id, type: 'message', role: 'assistant', model: R.model, content: anthropicBlocks(R), stop_reason: A_STOP[R.stopReason], stop_sequence: R.stopSequence ?? null, usage: anthropicUsage(R.usage) };
  },
  sse(R) {
    const ev = [];
    const push = (type, data, wait = 0) => ev.push({ event: type, data: { type, ...data }, wait });
    push('message_start', { message: { id: R.id, type: 'message', role: 'assistant', model: R.model, content: [], stop_reason: null, stop_sequence: null, usage: anthropicUsage(R.usage, false) } });
    anthropicBlocks(R).forEach((b, index) => {
      if (b.type === 'text') {
        push('content_block_start', { index, content_block: { type: 'text', text: '' } });
        for (const c of chunksOf(b.text)) push('content_block_delta', { index, delta: { type: 'text_delta', text: c } }, 1);
      } else if (b.type === 'thinking') {
        push('content_block_start', { index, content_block: { type: 'thinking', thinking: '', ...(b.signature != null ? { signature: '' } : {}) } });
        for (const c of chunksOf(b.thinking)) push('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: c } }, 1);
        if (b.signature != null) push('content_block_delta', { index, delta: { type: 'signature_delta', signature: b.signature } });
      } else if (b.type === 'tool_use') {
        push('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
        for (const c of jsonChunks(b.input)) push('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: c } }, 1);
      } else {
        push('content_block_start', { index, content_block: b });
      }
      push('content_block_stop', { index });
    });
    push('message_delta', { delta: { stop_reason: A_STOP[R.stopReason], stop_sequence: R.stopSequence ?? null }, usage: { output_tokens: R.usage.output } });
    push('message_stop', {});
    return ev;
  },
  error(status, type, message) {
    return { type: 'error', error: { type, message }, request_id: `req_011C${rid(20)}` };
  },
  headers() {
    return { 'request-id': `req_011C${rid(20)}`, 'anthropic-organization-id': '7f2c1e0a-5b1d-4c7e-9a3f-2d6b8e4c1a90', 'anthropic-ratelimit-requests-limit': '4000', 'anthropic-ratelimit-requests-remaining': '3999', 'anthropic-ratelimit-tokens-limit': '400000', 'anthropic-ratelimit-input-tokens-limit': '2000000' };
  },
};

// ── OpenAI Chat ──────────────────────────────────────────────────────────────

const C_STOP = { end: 'stop', max_tokens: 'length', stop_sequence: 'stop', tool_use: 'tool_calls' };

function chatUsage(u, deepseek = false) {
  const prompt = u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  const out = { prompt_tokens: prompt, completion_tokens: u.output, total_tokens: prompt + u.output, prompt_tokens_details: { cached_tokens: u.cacheRead ?? 0 }, completion_tokens_details: { reasoning_tokens: u.reasoning ?? 0 } };
  // DeepSeek 官方接口特有的两个字段：命中与未命中之和等于 prompt_tokens
  if (deepseek) Object.assign(out, { prompt_cache_hit_tokens: u.cacheRead ?? 0, prompt_cache_miss_tokens: prompt - (u.cacheRead ?? 0) });
  return out;
}

export const chatFormat = {
  json(R) {
    const message = { role: 'assistant', content: R.text || (R.toolCalls.length ? null : '') };
    if (R.thinking?.text) message.reasoning_content = R.thinking.text;
    if (R.toolCalls.length) message.tool_calls = R.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } }));
    return { id: R.id, object: 'chat.completion', created: now(), model: R.model, choices: [{ index: 0, message, finish_reason: C_STOP[R.stopReason] }], usage: chatUsage(R.usage, R.style === 'deepseek'), system_fingerprint: R.systemFingerprint ?? 'fp_mock0001' };
  },
  sse(R, N) {
    const ev = [];
    const base = { id: R.id, object: 'chat.completion.chunk', created: now(), model: R.model, system_fingerprint: R.systemFingerprint ?? 'fp_mock0001' };
    const push = (delta, finish = null, wait = 0) => ev.push({ data: { ...base, choices: [{ index: 0, delta, finish_reason: finish }] }, wait });
    push({ role: 'assistant', content: '' });
    for (const c of chunksOf(R.thinking?.text ?? '')) push({ reasoning_content: c }, null, 1);
    for (const c of chunksOf(R.text)) push({ content: c }, null, 1);
    R.toolCalls.forEach((c, index) => {
      push({ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.name, arguments: '' } }] });
      for (const part of jsonChunks(c.input)) push({ tool_calls: [{ index, function: { arguments: part } }] }, null, 1);
    });
    push({}, C_STOP[R.stopReason]);
    if (N.includeUsage) ev.push({ data: { ...base, choices: [], usage: chatUsage(R.usage, R.style === 'deepseek') }, wait: 0 });
    ev.push({ data: '[DONE]', wait: 0 });
    return ev;
  },
  error(status, type, message, code = null) {
    return { error: { message, type, param: null, code } };
  },
  headers(R) {
    // 中转站通常不透传 DeepSeek 官方的 x-ds-trace-id，这里也不带：判定要靠响应体里的特征
    if (R?.style === 'deepseek') return { 'x-request-id': `req_${rid(32).toLowerCase()}` };
    return { 'x-request-id': `req_${rid(32).toLowerCase()}`, 'openai-organization': 'org-mock', 'openai-processing-ms': '412', 'openai-version': '2020-10-01', 'x-ratelimit-limit-requests': '10000' };
  },
};

// ── OpenAI Responses ─────────────────────────────────────────────────────────

function responsesBody(R, status = null) {
  const output = [];
  if (R.thinking) output.push({ id: `rs_${rid(24)}`, type: 'reasoning', summary: R.thinking.text ? [{ type: 'summary_text', text: R.thinking.text }] : [] });
  if (R.text || !R.toolCalls.length) output.push({ id: `msg_${rid(24)}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: R.text, annotations: [] }] });
  for (const c of R.toolCalls) output.push({ id: `fc_${rid(24)}`, type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.input), status: 'completed' });
  const u = R.usage;
  const input = u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  const incomplete = R.stopReason === 'max_tokens';
  return {
    id: R.id,
    object: 'response',
    created_at: now(),
    status: status ?? (incomplete ? 'incomplete' : 'completed'),
    incomplete_details: incomplete ? { reason: 'max_output_tokens' } : null,
    model: R.model,
    output,
    usage: { input_tokens: input, input_tokens_details: { cached_tokens: u.cacheRead ?? 0 }, output_tokens: u.output, output_tokens_details: { reasoning_tokens: u.reasoning ?? 0 }, total_tokens: input + u.output },
  };
}

export const responsesFormat = {
  json: (R) => responsesBody(R),
  sse(R) {
    const ev = [];
    let seq = 0;
    const push = (type, data, wait = 0) => ev.push({ event: type, data: { type, sequence_number: seq++, ...data }, wait });
    const final = responsesBody(R);
    push('response.created', { response: { ...final, status: 'in_progress', output: [], usage: null } });
    final.output.forEach((item, output_index) => {
      push('response.output_item.added', { output_index, item: { ...item, ...(item.type === 'message' ? { content: [] } : {}), ...(item.type === 'function_call' ? { arguments: '' } : {}) } });
      if (item.type === 'message') for (const c of chunksOf(R.text)) push('response.output_text.delta', { item_id: item.id, output_index, content_index: 0, delta: c }, 1);
      if (item.type === 'function_call') for (const c of jsonChunks(JSON.parse(item.arguments))) push('response.function_call_arguments.delta', { item_id: item.id, output_index, delta: c }, 1);
      push('response.output_item.done', { output_index, item });
    });
    push(final.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: final });
    return ev;
  },
  error: chatFormat.error,
  headers: chatFormat.headers,
};

// ── Gemini ───────────────────────────────────────────────────────────────────

const G_STOP = { end: 'STOP', max_tokens: 'MAX_TOKENS', stop_sequence: 'STOP', tool_use: 'STOP' };

function geminiUsage(u) {
  const prompt = u.input + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  const out = u.output - (u.reasoning ?? 0);
  return { promptTokenCount: prompt, candidatesTokenCount: out, totalTokenCount: prompt + u.output, ...(u.reasoning ? { thoughtsTokenCount: u.reasoning } : {}) };
}

function geminiParts(R) {
  const parts = [];
  if (R.thinking?.text) parts.push({ text: R.thinking.text, thought: true });
  if (R.text || !R.toolCalls.length) parts.push({ text: R.text });
  for (const c of R.toolCalls) parts.push({ functionCall: { name: c.name, args: c.input } });
  return parts;
}

export const geminiFormat = {
  json(R) {
    return { candidates: [{ content: { role: 'model', parts: geminiParts(R) }, finishReason: G_STOP[R.stopReason], index: 0, ...(R.grounding ? { groundingMetadata: R.grounding } : {}) }], usageMetadata: geminiUsage(R.usage), modelVersion: R.model, responseId: R.id };
  },
  sse(R) {
    const ev = [];
    const meta = { modelVersion: R.model, responseId: R.id };
    for (const p of geminiParts(R)) {
      if (typeof p.text === 'string' && !p.thought) for (const c of chunksOf(p.text)) ev.push({ data: { candidates: [{ content: { role: 'model', parts: [{ text: c }] }, index: 0 }], ...meta }, wait: 1 });
      else ev.push({ data: { candidates: [{ content: { role: 'model', parts: [p] }, index: 0 }], ...meta }, wait: 1 });
    }
    ev.push({ data: { candidates: [{ content: { role: 'model', parts: [] }, finishReason: G_STOP[R.stopReason], index: 0 }], usageMetadata: geminiUsage(R.usage), ...meta }, wait: 0 });
    return ev;
  },
  error(status, type, message) {
    return { error: { code: status, message, status: type } };
  },
  headers() {
    return { 'server-timing': 'gfet4t7; dur=412', 'x-gemini-service-tier': 'standard' };
  },
};

export const FORMATS = { anthropic: anthropicFormat, 'openai-chat': chatFormat, 'openai-responses': responsesFormat, gemini: geminiFormat };

/** 把一条 SSE 事件写成线上文本。 */
export function sseLine(ev) {
  const data = typeof ev.data === 'string' ? ev.data : JSON.stringify(ev.data);
  return `${ev.event ? `event: ${ev.event}\n` : ''}data: ${data}\n\n`;
}
