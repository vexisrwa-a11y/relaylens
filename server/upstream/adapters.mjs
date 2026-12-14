// 四种线协议的适配器：把"规范化请求"翻译成各家的线上 JSON，再把各家的响应翻译回"规范化响应"。
//
// 这里刻意直接拼线上报文而不走官方 SDK —— 检测站要审计的正是报文本身
// （原始 SSE 事件序列、响应头、错误体形状、被篡改的签名能否通过……），SDK 会把这些都藏起来。
//
// 规范化请求（NormalizedRequest）：
//   { system?, messages:[{role, content: string | Part[]}], maxTokens, stream?, tools?, toolChoice?,
//     thinking?: 'on'|'off', effort?, temperature?, topP?, stop?, jsonSchema?: {name, schema}, extraBody? }
//   Part: {type:'text', text, cache?} | {type:'image', mime, data} | {type:'document', mime, data, name?}
//       | {type:'tool_use', id, name, input} | {type:'tool_result', id, name?, content, isError?}
//       | {type:'native', value}   // 协议原生块，原样放进去（如带签名的 thinking 块）

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const dataUrl = (mime, data) => `data:${mime};base64,${data}`;
const asParts = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);

function safeParse(s) {
  if (typeof s !== 'string') return s;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function isPlainObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

/** 合并 extraBody：一层深的对象字段（output_config、generationConfig 等）做合并而不是覆盖。 */
function mergeBody(body, extra) {
  if (!extra) return body;
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) {
      delete body[k];
    } else if (isPlainObject(v) && isPlainObject(body[k])) {
      body[k] = { ...body[k], ...v };
    } else {
      body[k] = v;
    }
  }
  return body;
}

function emptyUsage(raw = null) {
  return {
    input: null,
    output: null,
    cacheRead: null,
    cacheWrite: null,
    reasoning: null,
    total: null,
    promptTotal: null,
    inputIncludesCache: null,
    outputIncludesReasoning: null,
    raw,
  };
}

const UNKNOWN_FIELD_RE = /extra inputs are not permitted|unknown (field|parameter|name)|unrecognized (field|request argument|parameter)|unexpected (field|keyword|parameter)|additional properties|not permitted|is not allowed|invalid parameter/i;
const UNSUPPORTED_RE = /not supported|unsupported|does not support|is not available|not enabled|only the default|not allowed|invalid/i;

// ═════════════════════════════════════════════════════════════════════════════
// Anthropic Messages
// ═════════════════════════════════════════════════════════════════════════════

function anthropicPart(p) {
  switch (p.type) {
    case 'text': {
      const b = { type: 'text', text: p.text };
      if (p.cache) b.cache_control = { type: 'ephemeral' };
      return b;
    }
    case 'image':
      return { type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } };
    case 'document':
      return { type: 'document', source: { type: 'base64', media_type: p.mime ?? 'application/pdf', data: p.data } };
    case 'tool_use':
      return { type: 'tool_use', id: p.id, name: p.name, input: p.input ?? {} };
    case 'tool_result': {
      const b = { type: 'tool_result', tool_use_id: p.id, content: String(p.content ?? '') };
      if (p.isError) b.is_error = true;
      return b;
    }
    case 'native':
      return p.value;
    default:
      throw new Error(`anthropic: 不支持的内容块类型 ${p.type}`);
  }
}

const ANTHROPIC_STOP = { end_turn: 'end', max_tokens: 'max_tokens', stop_sequence: 'stop_sequence', tool_use: 'tool_use', refusal: 'refusal', pause_turn: 'pause' };

export const anthropicAdapter = {
  id: 'anthropic',

  headers(env) {
    const h = {
      'content-type': 'application/json',
      accept: env.stream ? 'text/event-stream' : 'application/json',
      'anthropic-version': env.anthropicVersion ?? '2023-06-01',
    };
    if (env.betas?.length) h['anthropic-beta'] = env.betas.join(',');
    return h;
  },

  build(req, env) {
    const { family, quirks = {} } = env;
    const isClaude = family?.vendor === 'anthropic';
    const th = isClaude ? family.traits.thinking : null;
    const body = {
      model: env.model,
      max_tokens: req.maxTokens ?? 1024,
      messages: req.messages.map((m) => {
        const ps = asParts(m.content);
        // 纯文本且不带缓存标记时用字符串简写，和绝大多数真实客户端的报文一致
        if (ps.length === 1 && ps[0].type === 'text' && !ps[0].cache) return { role: m.role, content: ps[0].text };
        return { role: m.role, content: ps.map(anthropicPart) };
      }),
    };
    if (req.system != null) {
      body.system = Array.isArray(req.system) ? req.system.map(anthropicPart) : req.system;
    }
    if (req.stream) body.stream = true;
    if (req.tools?.length) {
      body.tools = req.tools.map((t) =>
        t.native ? t.native : { name: t.name, description: t.description, input_schema: t.schema, ...(t.strict ? { strict: true } : {}) },
      );
    }
    if (req.toolChoice && !quirks.autoToolChoice) {
      if (req.toolChoice === 'auto') body.tool_choice = { type: 'auto' };
      else if (req.toolChoice === 'none') body.tool_choice = { type: 'none' };
      else if (req.toolChoice === 'required') body.tool_choice = { type: 'any' };
      else if (req.toolChoice.name) body.tool_choice = { type: 'tool', name: req.toolChoice.name };
    }

    if (req.thinking === 'on' && !quirks.noThinking) {
      const mode = quirks.budgetThinking ? 'budget' : quirks.adaptiveThinking ? 'adaptive' : isClaude ? th.mode : 'budget';
      if (mode === 'adaptive') {
        body.thinking = quirks.noDisplay ? { type: 'adaptive' } : { type: 'adaptive', display: 'summarized' };
      } else if (mode === 'budget') {
        const budget = Math.max(1024, req.thinkingBudget ?? 2048);
        body.thinking = { type: 'enabled', budget_tokens: budget };
        body.max_tokens = Math.max(body.max_tokens, budget + (req.maxTokens ?? 1024)); // budget 必须小于 max_tokens
      }
    } else if (req.thinking === 'off' && th?.disable === 'allow' && !quirks.noThinking) {
      body.thinking = { type: 'disabled' };
    }
    if (req.effort && !quirks.noEffort && (th?.effort?.includes(req.effort) ?? false)) {
      body.output_config = { ...(body.output_config ?? {}), effort: req.effort };
    }
    if (!quirks.noSampling) {
      if (req.temperature != null) body.temperature = req.temperature;
      if (req.topP != null) body.top_p = req.topP;
    }
    if (req.stop?.length) body.stop_sequences = req.stop;
    if (req.jsonSchema && !quirks.noStructured) {
      body.output_config = { ...(body.output_config ?? {}), format: { type: 'json_schema', schema: req.jsonSchema.schema } };
    }
    if (quirks.maxTokensCap && body.max_tokens > quirks.maxTokensCap) body.max_tokens = quirks.maxTokensCap;
    return mergeBody(body, req.extraBody);
  },

  parse(json) {
    const content = Array.isArray(json?.content) ? json.content : [];
    const u = json?.usage ?? null;
    const usage = emptyUsage(u);
    if (u && typeof u === 'object') {
      usage.input = num(u.input_tokens);
      usage.output = num(u.output_tokens);
      usage.cacheRead = num(u.cache_read_input_tokens);
      usage.cacheWrite = num(u.cache_creation_input_tokens);
      usage.reasoning = num(u.output_tokens_details?.thinking_tokens);
      usage.inputIncludesCache = false;
      usage.outputIncludesReasoning = true;
      if (usage.input != null) usage.promptTotal = usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
      if (usage.input != null && usage.output != null) usage.total = usage.promptTotal + usage.output;
    }
    return {
      id: typeof json?.id === 'string' ? json.id : null,
      model: typeof json?.model === 'string' ? json.model : null,
      text: content.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join(''),
      thinking: content
        .filter((b) => b?.type === 'thinking' || b?.type === 'redacted_thinking')
        .map((b) => ({ text: b.thinking ?? '', signature: b.signature ?? null, redacted: b.type === 'redacted_thinking', native: b })),
      toolCalls: content.filter((b) => b?.type === 'tool_use').map((b) => ({ id: b.id ?? null, name: b.name ?? null, input: b.input, native: b })),
      serverTools: content.filter((b) => b?.type === 'server_tool_use' || (/_tool_result$/.test(b?.type ?? '') && b.type !== 'tool_result')),
      stopReason: ANTHROPIC_STOP[json?.stop_reason] ?? (json?.stop_reason ? 'other' : null),
      rawStopReason: json?.stop_reason ?? null,
      stopSequence: json?.stop_sequence ?? null,
      usage,
      content,
    };
  },

  /** 响应体结构合规检查（官方响应必然满足这些）。 */
  validate(json) {
    const issues = [];
    if (!isPlainObject(json)) return ['响应体不是 JSON 对象'];
    if (typeof json.id !== 'string' || !json.id) issues.push('缺少 id');
    if (json.type !== 'message') issues.push(`type 应为 "message"，实际为 ${JSON.stringify(json.type)}`);
    if (json.role !== 'assistant') issues.push(`role 应为 "assistant"，实际为 ${JSON.stringify(json.role)}`);
    if (typeof json.model !== 'string') issues.push('缺少 model');
    if (!Array.isArray(json.content)) issues.push('content 不是数组');
    if (!('stop_reason' in json)) issues.push('缺少 stop_reason');
    if (!('stop_sequence' in json)) issues.push('缺少 stop_sequence 字段（官方即使为 null 也会返回）');
    if (!isPlainObject(json.usage)) issues.push('缺少 usage');
    else {
      if (num(json.usage.input_tokens) == null) issues.push('usage.input_tokens 缺失或不是数字');
      if (num(json.usage.output_tokens) == null) issues.push('usage.output_tokens 缺失或不是数字');
    }
    return issues;
  },

  assembleStream(events) {
    const issues = [];
    const eventTypes = [];
    const deltaTimes = [];
    const deltaSizes = [];
    let message = null;
    const blocks = [];
    const partialJson = {};
    const open = new Set();
    let sawStop = false;
    let sawDelta = false;
    let streamError = null;
    let usageInStream = false;

    for (const ev of events) {
      if (ev.parseError) {
        issues.push(`第 ${eventTypes.length + 1} 个事件的 data 不是合法 JSON`);
        continue;
      }
      const d = ev.json;
      if (!d) continue;
      const type = d.type;
      eventTypes.push(type);
      if (ev.event && ev.event !== type) issues.push(`event 行（${ev.event}）与 data.type（${type}）不一致`);
      if (!ev.event) issues.push(`事件 ${type} 缺少 "event:" 行`);
      if (sawStop && type !== 'ping') issues.push(`message_stop 之后仍收到事件 ${type}`);
      switch (type) {
        case 'message_start':
          if (message) issues.push('重复的 message_start');
          message = { ...(d.message ?? {}), content: [] };
          if (d.message?.usage) usageInStream = true;
          break;
        case 'content_block_start':
          if (!message) issues.push('content_block_start 出现在 message_start 之前');
          if (open.has(d.index)) issues.push(`内容块 ${d.index} 被重复开启`);
          open.add(d.index);
          blocks[d.index] = structuredClone(d.content_block ?? {});
          break;
        case 'content_block_delta': {
          const b = blocks[d.index];
          if (!b || !open.has(d.index)) {
            issues.push(`内容块 ${d.index} 的增量出现在 start 之前或 stop 之后`);
            break;
          }
          const dl = d.delta ?? {};
          let size = 0;
          if (dl.type === 'text_delta') {
            b.text = (b.text ?? '') + (dl.text ?? '');
            size = (dl.text ?? '').length;
          } else if (dl.type === 'thinking_delta') {
            b.thinking = (b.thinking ?? '') + (dl.thinking ?? '');
            size = (dl.thinking ?? '').length;
          } else if (dl.type === 'signature_delta') {
            b.signature = (b.signature ?? '') + (dl.signature ?? '');
          } else if (dl.type === 'input_json_delta') {
            partialJson[d.index] = (partialJson[d.index] ?? '') + (dl.partial_json ?? '');
            size = (dl.partial_json ?? '').length;
          } else if (dl.type === 'citations_delta') {
            (b.citations ??= []).push(dl.citation);
          } else {
            issues.push(`未知的增量类型 ${dl.type}`);
          }
          if (size > 0) {
            deltaTimes.push(ev.t);
            deltaSizes.push(size);
          }
          break;
        }
        case 'content_block_stop': {
          if (!open.has(d.index)) issues.push(`内容块 ${d.index} 没有 start 就 stop`);
          open.delete(d.index);
          const b = blocks[d.index];
          if (b && partialJson[d.index] != null) {
            const parsed = safeParse(partialJson[d.index] || '{}');
            if (parsed === undefined) issues.push(`内容块 ${d.index} 的工具参数 JSON 拼接后无法解析`);
            else b.input = parsed;
          }
          break;
        }
        case 'message_delta':
          sawDelta = true;
          if (message) {
            Object.assign(message, d.delta ?? {});
            if (d.usage) {
              message.usage = { ...(message.usage ?? {}), ...d.usage };
              usageInStream = true;
            }
          }
          break;
        case 'message_stop':
          sawStop = true;
          break;
        case 'ping':
          break;
        case 'error':
          streamError = d.error ?? { type: 'error', message: '流内错误' };
          break;
        default:
          issues.push(`未知事件类型 ${type}`);
      }
    }
    if (!message) issues.push('流中没有 message_start');
    if (!sawDelta && !streamError) issues.push('流中没有 message_delta（缺少 stop_reason / 用量）');
    if (!sawStop && !streamError) issues.push('流没有以 message_stop 结束');
    if (open.size) issues.push(`内容块 ${[...open].join(',')} 没有收到 content_block_stop`);
    if (eventTypes.length && eventTypes[0] !== 'message_start' && eventTypes[0] !== 'ping') issues.push(`首个事件应为 message_start，实际为 ${eventTypes[0]}`);
    if (message) message.content = blocks.filter((b) => b != null);
    return { message, issues, eventTypes, deltaTimes, deltaSizes, terminal: sawStop, streamError, usageInStream };
  },

  /** 根据报错信息推断"哪个可选字段不被接受"，返回要打开的兼容开关。 */
  diagnose(err, body, quirks) {
    if (err.status !== 400 && err.status !== 422) return null;
    const msg = err.message ?? '';
    if (body.thinking?.display && /display/i.test(msg) && !quirks.noDisplay) return 'noDisplay';
    if (body.thinking?.type === 'adaptive' && /thinking|adaptive/i.test(msg) && !quirks.budgetThinking) return 'budgetThinking';
    if (body.thinking?.type === 'enabled' && /budget_tokens|thinking\.type\.enabled|adaptive/i.test(msg) && !quirks.adaptiveThinking && !quirks.budgetThinking) return 'adaptiveThinking';
    if (body.thinking && /thinking/i.test(msg) && !quirks.noThinking) return 'noThinking';
    if (body.output_config?.format && /format|json_schema|structured|schema/i.test(msg) && !quirks.noStructured) return 'noStructured';
    if (body.output_config?.effort && /output_config|effort/i.test(msg) && !quirks.noEffort) return 'noEffort';
    if ((body.temperature != null || body.top_p != null) && /temperature|top_p|top_k|sampling/i.test(msg) && !quirks.noSampling) return 'noSampling';
    if (body.tool_choice && body.tool_choice.type !== 'auto' && /tool_choice/i.test(msg) && !quirks.autoToolChoice) return 'autoToolChoice';
    if (/max_tokens/i.test(msg) && /(maximum|exceed|too large|at most|<=|less than or equal|greater than)/i.test(msg) && !quirks.maxTokensCap) return 'maxTokensCap';
    if (UNKNOWN_FIELD_RE.test(msg)) {
      if (body.output_config && /output_config/i.test(msg) && !quirks.noEffort) return 'noEffort';
      if (body.thinking && /thinking/i.test(msg) && !quirks.noThinking) return 'noThinking';
    }
    return null;
  },
};

// ═════════════════════════════════════════════════════════════════════════════
// OpenAI Chat Completions
// ═════════════════════════════════════════════════════════════════════════════

function chatMessages(m) {
  const ps = asParts(m.content);
  const out = [];
  if (m.role === 'assistant') {
    const text = ps.filter((p) => p.type === 'text').map((p) => p.text).join('');
    const calls = ps.filter((p) => p.type === 'tool_use');
    const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
    if (calls.length) {
      msg.tool_calls = calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } }));
    }
    for (const p of ps) if (p.type === 'native' && isPlainObject(p.value)) Object.assign(msg, p.value);
    out.push(msg);
    return out;
  }
  for (const p of ps) {
    if (p.type === 'tool_result') out.push({ role: 'tool', tool_call_id: p.id, content: String(p.content ?? '') });
  }
  const rest = ps.filter((p) => p.type !== 'tool_result');
  if (rest.length) {
    if (rest.every((p) => p.type === 'text')) {
      out.push({ role: m.role, content: rest.map((p) => p.text).join('') });
    } else {
      out.push({
        role: m.role,
        content: rest.map((p) => {
          if (p.type === 'text') return { type: 'text', text: p.text };
          if (p.type === 'image') {
            const img = { url: dataUrl(p.mime, p.data) };
            if (p.detail) img.detail = p.detail;
            return { type: 'image_url', image_url: img };
          }
          if (p.type === 'document') return { type: 'file', file: { filename: p.name ?? 'document.pdf', file_data: dataUrl(p.mime ?? 'application/pdf', p.data) } };
          if (p.type === 'native') return p.value;
          throw new Error(`openai-chat: 不支持的内容块类型 ${p.type}`);
        }),
      });
    }
  }
  return out;
}

const CHAT_STOP = { stop: 'end', length: 'max_tokens', tool_calls: 'tool_use', function_call: 'tool_use', content_filter: 'refusal' };

function chatUsage(u) {
  const usage = emptyUsage(u ?? null);
  if (!u || typeof u !== 'object') return usage;
  usage.input = num(u.prompt_tokens) ?? num(u.input_tokens);
  usage.output = num(u.completion_tokens) ?? num(u.output_tokens);
  usage.total = num(u.total_tokens);
  usage.cacheRead = num(u.prompt_tokens_details?.cached_tokens) ?? num(u.prompt_cache_hit_tokens) ?? num(u.cache_read_input_tokens) ?? num(u.input_tokens_details?.cached_tokens);
  usage.cacheWrite = num(u.prompt_tokens_details?.cache_creation_tokens) ?? num(u.cache_creation_input_tokens);
  usage.reasoning = num(u.completion_tokens_details?.reasoning_tokens) ?? num(u.output_tokens_details?.reasoning_tokens);
  usage.inputIncludesCache = true;
  usage.outputIncludesReasoning = true;
  usage.promptTotal = usage.input;
  return usage;
}

function chatText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('');
  return '';
}

export const openaiChatAdapter = {
  id: 'openai-chat',

  headers(env) {
    return { 'content-type': 'application/json', accept: env.stream ? 'text/event-stream' : 'application/json' };
  },

  build(req, env) {
    const { family, quirks = {} } = env;
    const messages = [];
    if (req.system != null) {
      const sys = Array.isArray(req.system) ? req.system.map((p) => p.text ?? '').join('\n') : req.system;
      messages.push({ role: 'system', content: sys });
    }
    for (const m of req.messages) messages.push(...chatMessages(m));
    const body = { model: env.model, messages };
    const useCompletion = quirks.maxTokens ? false : quirks.maxCompletionTokens || family?.traits?.useMaxCompletionTokens;
    body[useCompletion ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens ?? 1024;
    if (req.stream) {
      body.stream = true;
      if (!quirks.noStreamOptions) body.stream_options = { include_usage: true };
    }
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => (t.native ? t.native : { type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
      if (req.toolChoice && !quirks.autoToolChoice) {
        body.tool_choice = typeof req.toolChoice === 'string' ? req.toolChoice : { type: 'function', function: { name: req.toolChoice.name } };
      }
    }
    if (!quirks.noSampling) {
      if (req.temperature != null) body.temperature = req.temperature;
      if (req.topP != null) body.top_p = req.topP;
    }
    if (req.stop?.length && !quirks.noStop) body.stop = req.stop;
    if (req.jsonSchema && !quirks.noStructured) {
      body.response_format = quirks.jsonObject
        ? { type: 'json_object' }
        : { type: 'json_schema', json_schema: { name: req.jsonSchema.name ?? 'result', schema: req.jsonSchema.schema, strict: true } };
    }
    if (req.effort && !quirks.noEffort && family?.traits?.thinking?.mode === 'openai-reasoning') {
      body.reasoning_effort = { xhigh: 'high', max: 'high' }[req.effort] ?? req.effort;
    }
    return mergeBody(body, req.extraBody);
  },

  parse(json) {
    const choice = json?.choices?.[0] ?? null;
    const msg = choice?.message ?? {};
    const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : typeof msg.reasoning === 'string' ? msg.reasoning : '';
    const toolCalls = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((c) => ({ id: c.id ?? null, name: c.function?.name ?? null, input: safeParse(c.function?.arguments ?? ''), rawArgs: c.function?.arguments ?? null, native: c }))
      : [];
    return {
      id: typeof json?.id === 'string' ? json.id : null,
      model: typeof json?.model === 'string' ? json.model : null,
      text: chatText(msg.content),
      thinking: reasoning ? [{ text: reasoning, signature: null, redacted: false, native: null }] : [],
      toolCalls,
      serverTools: [],
      stopReason: CHAT_STOP[choice?.finish_reason] ?? (choice?.finish_reason ? 'other' : null),
      rawStopReason: choice?.finish_reason ?? null,
      stopSequence: null,
      usage: chatUsage(json?.usage),
      content: msg,
      systemFingerprint: json?.system_fingerprint ?? null,
      refusal: msg.refusal ?? null,
    };
  },

  validate(json) {
    const issues = [];
    if (!isPlainObject(json)) return ['响应体不是 JSON 对象'];
    if (typeof json.id !== 'string' || !json.id) issues.push('缺少 id');
    if (json.object !== 'chat.completion') issues.push(`object 应为 "chat.completion"，实际为 ${JSON.stringify(json.object)}`);
    if (num(json.created) == null) issues.push('缺少 created 时间戳');
    if (typeof json.model !== 'string') issues.push('缺少 model');
    if (!Array.isArray(json.choices) || !json.choices.length) issues.push('choices 为空');
    else {
      const c = json.choices[0];
      if (!isPlainObject(c.message)) issues.push('choices[0].message 缺失');
      else if (c.message.role !== 'assistant') issues.push(`message.role 应为 "assistant"，实际为 ${JSON.stringify(c.message.role)}`);
      if (!('finish_reason' in c)) issues.push('缺少 finish_reason');
    }
    if (!isPlainObject(json.usage)) issues.push('缺少 usage');
    else {
      const u = json.usage;
      if (num(u.prompt_tokens) == null) issues.push('usage.prompt_tokens 缺失或不是数字');
      if (num(u.completion_tokens) == null) issues.push('usage.completion_tokens 缺失或不是数字');
      if (num(u.prompt_tokens) != null && num(u.completion_tokens) != null && num(u.total_tokens) != null && u.total_tokens !== u.prompt_tokens + u.completion_tokens) {
        issues.push(`usage 自相矛盾：total_tokens(${u.total_tokens}) ≠ prompt(${u.prompt_tokens}) + completion(${u.completion_tokens})`);
      }
    }
    return issues;
  },

  assembleStream(events) {
    const issues = [];
    const eventTypes = [];
    const deltaTimes = [];
    const deltaSizes = [];
    let done = false;
    let id = null;
    let model = null;
    let fingerprint = null;
    let content = '';
    let reasoning = '';
    let finish = null;
    let finishCount = 0;
    let usage = null;
    const calls = [];
    let streamError = null;
    const ids = new Set();

    for (const ev of events) {
      if (ev.data === '[DONE]') {
        done = true;
        eventTypes.push('[DONE]');
        continue;
      }
      if (ev.parseError) {
        issues.push(`第 ${eventTypes.length + 1} 个数据块不是合法 JSON`);
        continue;
      }
      const d = ev.json;
      if (!d) continue;
      if (done) issues.push('[DONE] 之后仍有数据块');
      if (d.error) {
        streamError = isPlainObject(d.error) ? d.error : { message: String(d.error) };
        eventTypes.push('error');
        continue;
      }
      eventTypes.push(d.object ?? 'chunk');
      if (d.object && d.object !== 'chat.completion.chunk') issues.push(`数据块 object 应为 "chat.completion.chunk"，实际为 ${JSON.stringify(d.object)}`);
      if (typeof d.id === 'string' && d.id) {
        ids.add(d.id);
        id ??= d.id;
      }
      if (typeof d.model === 'string' && d.model) model ??= d.model;
      if (d.system_fingerprint) fingerprint = d.system_fingerprint;
      if (d.usage) usage = d.usage;
      const c = d.choices?.[0];
      if (!c) continue;
      const dl = c.delta ?? {};
      let size = 0;
      if (typeof dl.content === 'string' && dl.content) {
        content += dl.content;
        size += dl.content.length;
      }
      const r = typeof dl.reasoning_content === 'string' ? dl.reasoning_content : typeof dl.reasoning === 'string' ? dl.reasoning : '';
      if (r) {
        reasoning += r;
        size += r.length;
      }
      if (Array.isArray(dl.tool_calls)) {
        for (const tc of dl.tool_calls) {
          const i = tc.index ?? 0;
          const slot = (calls[i] ??= { id: null, type: 'function', function: { name: '', arguments: '' } });
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.function.name += tc.function.name;
          if (typeof tc.function?.arguments === 'string') {
            slot.function.arguments += tc.function.arguments;
            size += tc.function.arguments.length;
          }
        }
      }
      if (size > 0) {
        deltaTimes.push(ev.t);
        deltaSizes.push(size);
      }
      if (c.finish_reason) {
        finish = c.finish_reason;
        finishCount++;
      }
    }
    if (!done && !streamError) issues.push('流没有以 data: [DONE] 结束');
    if (finishCount === 0 && !streamError) issues.push('流中没有出现 finish_reason');
    if (finishCount > 1) issues.push(`finish_reason 出现了 ${finishCount} 次`);
    if (ids.size > 1) issues.push(`同一个流里出现了 ${ids.size} 个不同的 id`);
    const message = {
      id,
      object: 'chat.completion',
      model,
      system_fingerprint: fingerprint,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(calls.length ? { tool_calls: calls.filter(Boolean) } : {}) },
          finish_reason: finish,
        },
      ],
      usage,
    };
    return { message, issues, eventTypes, deltaTimes, deltaSizes, terminal: done, streamError, usageInStream: Boolean(usage) };
  },

  diagnose(err, body, quirks) {
    if (err.status !== 400 && err.status !== 422) return null;
    const msg = err.message ?? '';
    if (/max_completion_tokens/i.test(msg) && body.max_tokens != null && !quirks.maxCompletionTokens) return 'maxCompletionTokens';
    if (/max_completion_tokens/i.test(msg) && body.max_completion_tokens != null && !quirks.maxTokens) return 'maxTokens';
    if ((body.temperature != null || body.top_p != null) && /temperature|top_p/i.test(msg) && !quirks.noSampling) return 'noSampling';
    if (body.stream_options && /stream_options|include_usage/i.test(msg) && !quirks.noStreamOptions) return 'noStreamOptions';
    if (body.reasoning_effort && /reasoning_effort|reasoning/i.test(msg) && !quirks.noEffort) return 'noEffort';
    if (body.response_format && /response_format|json_schema|schema/i.test(msg)) {
      if (body.response_format.type === 'json_schema' && !quirks.jsonObject) return 'jsonObject';
      if (!quirks.noStructured) return 'noStructured';
    }
    if (body.stop && /\bstop\b/i.test(msg) && UNSUPPORTED_RE.test(msg) && !quirks.noStop) return 'noStop';
    if (body.tool_choice && typeof body.tool_choice !== 'string' && /tool_choice/i.test(msg) && !quirks.autoToolChoice) return 'autoToolChoice';
    return null;
  },
};

// ═════════════════════════════════════════════════════════════════════════════
// OpenAI Responses
// ═════════════════════════════════════════════════════════════════════════════

function responsesItems(m) {
  const ps = asParts(m.content);
  const out = [];
  if (m.role === 'assistant') {
    const text = ps.filter((p) => p.type === 'text').map((p) => p.text).join('');
    for (const p of ps) if (p.type === 'native') out.push(p.value);
    if (text) out.push({ role: 'assistant', content: [{ type: 'output_text', text }] });
    for (const p of ps) {
      if (p.type === 'tool_use') out.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: JSON.stringify(p.input ?? {}) });
    }
    return out;
  }
  for (const p of ps) {
    if (p.type === 'tool_result') out.push({ type: 'function_call_output', call_id: p.id, output: String(p.content ?? '') });
  }
  const rest = ps.filter((p) => p.type !== 'tool_result');
  if (rest.length) {
    out.push({
      role: m.role,
      content: rest.map((p) => {
        if (p.type === 'text') return { type: 'input_text', text: p.text };
        if (p.type === 'image') return { type: 'input_image', image_url: dataUrl(p.mime, p.data), ...(p.detail ? { detail: p.detail } : {}) };
        if (p.type === 'document') return { type: 'input_file', filename: p.name ?? 'document.pdf', file_data: dataUrl(p.mime ?? 'application/pdf', p.data) };
        if (p.type === 'native') return p.value;
        throw new Error(`openai-responses: 不支持的内容块类型 ${p.type}`);
      }),
    });
  }
  return out;
}

function responsesUsage(u) {
  const usage = emptyUsage(u ?? null);
  if (!u || typeof u !== 'object') return usage;
  usage.input = num(u.input_tokens) ?? num(u.prompt_tokens);
  usage.output = num(u.output_tokens) ?? num(u.completion_tokens);
  usage.total = num(u.total_tokens);
  usage.cacheRead = num(u.input_tokens_details?.cached_tokens) ?? num(u.prompt_tokens_details?.cached_tokens);
  usage.reasoning = num(u.output_tokens_details?.reasoning_tokens) ?? num(u.completion_tokens_details?.reasoning_tokens);
  usage.inputIncludesCache = true;
  usage.outputIncludesReasoning = true;
  usage.promptTotal = usage.input;
  return usage;
}

export const openaiResponsesAdapter = {
  id: 'openai-responses',

  headers(env) {
    return { 'content-type': 'application/json', accept: env.stream ? 'text/event-stream' : 'application/json' };
  },

  build(req, env) {
    const { family, quirks = {} } = env;
    const input = [];
    for (const m of req.messages) input.push(...responsesItems(m));
    const body = { model: env.model, input };
    if (req.system != null) body.instructions = Array.isArray(req.system) ? req.system.map((p) => p.text ?? '').join('\n') : req.system;
    body.max_output_tokens = Math.max(quirks.minMaxOutput ? 16 : 1, req.maxTokens ?? 1024);
    if (req.stream) body.stream = true;
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => (t.native ? t.native : { type: 'function', name: t.name, description: t.description, parameters: t.schema }));
      if (req.toolChoice && !quirks.autoToolChoice) {
        body.tool_choice = typeof req.toolChoice === 'string' ? req.toolChoice : { type: 'function', name: req.toolChoice.name };
      }
    }
    const reasoningFamily = family?.traits?.thinking?.mode === 'openai-reasoning';
    if (reasoningFamily && !quirks.noReasoning && (req.effort || req.thinking === 'on')) {
      body.reasoning = {};
      if (req.effort) body.reasoning.effort = { xhigh: 'high', max: 'high' }[req.effort] ?? req.effort;
      if (req.thinking === 'on' && !quirks.noReasoningSummary) body.reasoning.summary = 'auto';
    }
    if (!quirks.noSampling) {
      if (req.temperature != null) body.temperature = req.temperature;
      if (req.topP != null) body.top_p = req.topP;
    }
    if (req.jsonSchema && !quirks.noStructured) {
      body.text = { format: { type: 'json_schema', name: req.jsonSchema.name ?? 'result', schema: req.jsonSchema.schema, strict: true } };
    }
    return mergeBody(body, req.extraBody);
  },

  parse(json) {
    const output = Array.isArray(json?.output) ? json.output : [];
    let text = '';
    const thinking = [];
    const toolCalls = [];
    const serverTools = [];
    const citations = [];
    for (const item of output) {
      if (item?.type === 'message') {
        for (const c of item.content ?? []) {
          if (c?.type === 'output_text') {
            text += c.text ?? '';
            for (const a of c.annotations ?? []) if (a?.type === 'url_citation') citations.push(a);
          } else if (c?.type === 'refusal') {
            text += c.refusal ?? '';
          }
        }
      } else if (item?.type === 'reasoning') {
        const t = (item.summary ?? []).map((s) => s?.text ?? '').join('\n');
        thinking.push({ text: t, signature: item.encrypted_content ?? null, redacted: false, native: item });
      } else if (item?.type === 'function_call') {
        toolCalls.push({ id: item.call_id ?? item.id ?? null, itemId: item.id ?? null, name: item.name ?? null, input: safeParse(item.arguments ?? ''), rawArgs: item.arguments ?? null, native: item });
      } else if (/_call$/.test(item?.type ?? '')) {
        serverTools.push(item);
      }
    }
    let stopReason = null;
    if (json?.status === 'completed') stopReason = toolCalls.length ? 'tool_use' : 'end';
    else if (json?.status === 'incomplete') stopReason = json.incomplete_details?.reason === 'max_output_tokens' ? 'max_tokens' : json.incomplete_details?.reason === 'content_filter' ? 'refusal' : 'other';
    else if (json?.status) stopReason = 'other';
    return {
      id: typeof json?.id === 'string' ? json.id : null,
      model: typeof json?.model === 'string' ? json.model : null,
      text,
      thinking,
      toolCalls,
      serverTools,
      citations,
      stopReason,
      rawStopReason: json?.status ? `${json.status}${json.incomplete_details?.reason ? `:${json.incomplete_details.reason}` : ''}` : null,
      stopSequence: null,
      usage: responsesUsage(json?.usage),
      content: output,
    };
  },

  validate(json) {
    const issues = [];
    if (!isPlainObject(json)) return ['响应体不是 JSON 对象'];
    if (typeof json.id !== 'string' || !json.id) issues.push('缺少 id');
    if (json.object !== 'response') issues.push(`object 应为 "response"，实际为 ${JSON.stringify(json.object)}`);
    if (typeof json.status !== 'string') issues.push('缺少 status');
    if (typeof json.model !== 'string') issues.push('缺少 model');
    if (!Array.isArray(json.output)) issues.push('output 不是数组');
    if (!isPlainObject(json.usage)) issues.push('缺少 usage');
    else {
      if (num(json.usage.input_tokens) == null) issues.push('usage.input_tokens 缺失或不是数字');
      if (num(json.usage.output_tokens) == null) issues.push('usage.output_tokens 缺失或不是数字');
    }
    return issues;
  },

  assembleStream(events) {
    const issues = [];
    const eventTypes = [];
    const deltaTimes = [];
    const deltaSizes = [];
    let final = null;
    let terminal = false;
    let streamError = null;
    let text = '';
    let lastSeq = -1;
    const fnArgs = {};
    const items = [];

    for (const ev of events) {
      if (ev.data === '[DONE]') {
        eventTypes.push('[DONE]');
        continue;
      }
      if (ev.parseError) {
        issues.push(`第 ${eventTypes.length + 1} 个事件的 data 不是合法 JSON`);
        continue;
      }
      const d = ev.json;
      if (!d) continue;
      const type = d.type ?? ev.event;
      eventTypes.push(type);
      if (ev.event && d.type && ev.event !== d.type) issues.push(`event 行（${ev.event}）与 data.type（${d.type}）不一致`);
      if (typeof d.sequence_number === 'number') {
        if (d.sequence_number <= lastSeq) issues.push(`sequence_number 没有递增（${lastSeq} → ${d.sequence_number}）`);
        lastSeq = d.sequence_number;
      }
      if (terminal) issues.push(`终止事件之后仍收到 ${type}`);
      let size = 0;
      switch (type) {
        case 'response.output_text.delta':
          text += d.delta ?? '';
          size = (d.delta ?? '').length;
          break;
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta':
          size = (d.delta ?? '').length;
          break;
        case 'response.function_call_arguments.delta':
          fnArgs[d.item_id] = (fnArgs[d.item_id] ?? '') + (d.delta ?? '');
          size = (d.delta ?? '').length;
          break;
        case 'response.output_item.done':
          if (d.item) items.push(d.item);
          break;
        case 'response.completed':
        case 'response.incomplete':
          final = d.response ?? null;
          terminal = true;
          break;
        case 'response.failed':
          final = d.response ?? null;
          terminal = true;
          streamError = d.response?.error ?? { message: 'response.failed' };
          break;
        case 'error':
          streamError = { message: d.message ?? 'error', code: d.code ?? null };
          break;
        default:
          break;
      }
      if (size > 0) {
        deltaTimes.push(ev.t);
        deltaSizes.push(size);
      }
    }
    if (eventTypes.length && eventTypes[0] !== 'response.created') issues.push(`首个事件应为 response.created，实际为 ${eventTypes[0]}`);
    if (!terminal && !streamError) issues.push('流没有以 response.completed / response.incomplete 结束');
    let message = final;
    if (!message) {
      // 没有终止事件时，用增量拼一个尽量完整的对象，保留证据
      message = { id: null, object: 'response', status: null, model: null, output: items.length ? items : text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] : [], usage: null };
    } else if (final && typeof final === 'object') {
      const finalText = (final.output ?? []).filter((i) => i?.type === 'message').flatMap((i) => i.content ?? []).filter((c) => c?.type === 'output_text').map((c) => c.text ?? '').join('');
      if (text && finalText && text !== finalText) issues.push('增量拼接出的文本与 response.completed 里的最终文本不一致');
    }
    return { message, issues, eventTypes, deltaTimes, deltaSizes, terminal, streamError, usageInStream: Boolean(final?.usage) };
  },

  diagnose(err, body, quirks) {
    if (err.status !== 400 && err.status !== 422) return null;
    const msg = err.message ?? '';
    if ((body.temperature != null || body.top_p != null) && /temperature|top_p/i.test(msg) && !quirks.noSampling) return 'noSampling';
    if (body.reasoning?.summary && /summary/i.test(msg) && !quirks.noReasoningSummary) return 'noReasoningSummary';
    if (body.reasoning && /reasoning/i.test(msg) && !quirks.noReasoning) return 'noReasoning';
    if (/max_output_tokens/i.test(msg) && /(minimum|below|>=|at least)/i.test(msg) && !quirks.minMaxOutput) return 'minMaxOutput';
    if (body.text?.format && /format|json_schema|schema/i.test(msg) && !quirks.noStructured) return 'noStructured';
    if (body.tool_choice && typeof body.tool_choice !== 'string' && /tool_choice/i.test(msg) && !quirks.autoToolChoice) return 'autoToolChoice';
    return null;
  },
};

// ═════════════════════════════════════════════════════════════════════════════
// Gemini generateContent
// ═════════════════════════════════════════════════════════════════════════════

function geminiContent(m) {
  const ps = asParts(m.content);
  const role = m.role === 'assistant' ? 'model' : 'user';
  const parts = ps.map((p) => {
    if (p.type === 'text') return { text: p.text };
    if (p.type === 'image' || p.type === 'document') return { inlineData: { mimeType: p.mime ?? 'application/pdf', data: p.data } };
    if (p.type === 'tool_use') return { functionCall: { name: p.name, args: p.input ?? {} } };
    if (p.type === 'tool_result') return { functionResponse: { name: p.name ?? 'tool', response: { result: String(p.content ?? '') } } };
    if (p.type === 'native') return p.value;
    throw new Error(`gemini: 不支持的内容块类型 ${p.type}`);
  });
  return { role, parts };
}

/** Gemini 的 responseSchema 是 OpenAPI 子集，不认 additionalProperties。 */
function stripAdditionalProperties(schema) {
  if (Array.isArray(schema)) return schema.map(stripAdditionalProperties);
  if (!isPlainObject(schema)) return schema;
  const o = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'additionalProperties') continue;
    o[k] = stripAdditionalProperties(v);
  }
  return o;
}

const GEMINI_STOP = { STOP: 'end', MAX_TOKENS: 'max_tokens', SAFETY: 'refusal', RECITATION: 'refusal', PROHIBITED_CONTENT: 'refusal', BLOCKLIST: 'refusal', SPII: 'refusal' };

function geminiUsage(u) {
  const usage = emptyUsage(u ?? null);
  if (!u || typeof u !== 'object') return usage;
  usage.input = num(u.promptTokenCount);
  usage.output = num(u.candidatesTokenCount);
  usage.reasoning = num(u.thoughtsTokenCount);
  usage.cacheRead = num(u.cachedContentTokenCount);
  usage.total = num(u.totalTokenCount);
  usage.inputIncludesCache = true;
  usage.outputIncludesReasoning = false; // Gemini 的 candidatesTokenCount 不含思考 token
  usage.promptTotal = usage.input;
  if (Array.isArray(u.promptTokensDetails)) {
    usage.modalities = Object.fromEntries(u.promptTokensDetails.map((d) => [String(d.modality ?? '').toLowerCase(), num(d.tokenCount)]));
  }
  return usage;
}

function geminiParse(json) {
  const cand = json?.candidates?.[0] ?? null;
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  let text = '';
  const thinking = [];
  const toolCalls = [];
  for (const p of parts) {
    if (p?.functionCall) {
      toolCalls.push({ id: p.functionCall.id ?? null, name: p.functionCall.name ?? null, input: p.functionCall.args ?? {}, native: p });
    } else if (typeof p?.text === 'string') {
      if (p.thought) thinking.push({ text: p.text, signature: p.thoughtSignature ?? null, redacted: false, native: p });
      else text += p.text;
    }
  }
  const serverTools = cand?.groundingMetadata ? [{ type: 'grounding', ...cand.groundingMetadata }] : [];
  const fr = cand?.finishReason ?? null;
  return {
    id: typeof json?.responseId === 'string' ? json.responseId : null,
    model: typeof json?.modelVersion === 'string' ? json.modelVersion : null,
    text,
    thinking,
    toolCalls,
    serverTools,
    stopReason: fr ? (toolCalls.length && fr === 'STOP' ? 'tool_use' : GEMINI_STOP[fr] ?? 'other') : null,
    rawStopReason: fr,
    stopSequence: null,
    usage: geminiUsage(json?.usageMetadata),
    content: parts,
    blockReason: json?.promptFeedback?.blockReason ?? null,
  };
}

export const geminiAdapter = {
  id: 'gemini',

  headers() {
    return { 'content-type': 'application/json', accept: 'application/json' };
  },

  build(req, env) {
    const { quirks = {} } = env;
    const body = { contents: req.messages.map(geminiContent) };
    if (req.system != null) {
      const sys = Array.isArray(req.system) ? req.system.map((p) => p.text ?? '').join('\n') : req.system;
      body.systemInstruction = { parts: [{ text: sys }] };
    }
    const gc = { maxOutputTokens: req.maxTokens ?? 1024 };
    if (!quirks.noSampling) {
      if (req.temperature != null) gc.temperature = req.temperature;
      if (req.topP != null) gc.topP = req.topP;
    }
    if (req.stop?.length) gc.stopSequences = req.stop;
    if (req.jsonSchema && !quirks.noStructured) {
      gc.responseMimeType = 'application/json';
      if (quirks.responseSchema) gc.responseSchema = stripAdditionalProperties(req.jsonSchema.schema);
      else gc.responseJsonSchema = req.jsonSchema.schema;
    }
    if (req.thinking === 'on' && !quirks.noThinking) gc.thinkingConfig = { includeThoughts: true };
    body.generationConfig = gc;
    if (req.tools?.length) {
      const fns = req.tools.filter((t) => !t.native).map((t) => ({ name: t.name, description: t.description, parameters: stripAdditionalProperties(t.schema) }));
      body.tools = [...(fns.length ? [{ functionDeclarations: fns }] : []), ...req.tools.filter((t) => t.native).map((t) => t.native)];
      if (req.toolChoice && fns.length) {
        const mode = req.toolChoice === 'none' ? 'NONE' : req.toolChoice === 'auto' ? 'AUTO' : 'ANY';
        body.toolConfig = { functionCallingConfig: { mode, ...(req.toolChoice?.name ? { allowedFunctionNames: [req.toolChoice.name] } : {}) } };
      }
    }
    return mergeBody(body, req.extraBody);
  },

  parse: geminiParse,

  validate(json) {
    const issues = [];
    if (!isPlainObject(json)) return ['响应体不是 JSON 对象'];
    if (!Array.isArray(json.candidates) || !json.candidates.length) issues.push('candidates 为空');
    else if (!json.candidates[0].finishReason) issues.push('缺少 finishReason');
    if (!isPlainObject(json.usageMetadata)) issues.push('缺少 usageMetadata');
    else if (num(json.usageMetadata.promptTokenCount) == null) issues.push('usageMetadata.promptTokenCount 缺失或不是数字');
    return issues;
  },

  assembleStream(events) {
    const issues = [];
    const eventTypes = [];
    const deltaTimes = [];
    const deltaSizes = [];
    const parts = [];
    let last = null;
    let finish = null;
    let usage = null;
    let streamError = null;
    for (const ev of events) {
      if (ev.data === '[DONE]') {
        eventTypes.push('[DONE]');
        continue;
      }
      if (ev.parseError) {
        issues.push(`第 ${eventTypes.length + 1} 个数据块不是合法 JSON`);
        continue;
      }
      const d = ev.json;
      if (!d) continue;
      if (d.error) {
        streamError = d.error;
        eventTypes.push('error');
        continue;
      }
      eventTypes.push('chunk');
      last = d;
      if (d.usageMetadata) usage = d.usageMetadata;
      const cand = d.candidates?.[0];
      let size = 0;
      for (const p of cand?.content?.parts ?? []) {
        // 相邻的同类文本片段合并，其余原样追加
        const prev = parts[parts.length - 1];
        if (typeof p.text === 'string' && prev && typeof prev.text === 'string' && Boolean(prev.thought) === Boolean(p.thought) && !p.functionCall) {
          prev.text += p.text;
          if (p.thoughtSignature) prev.thoughtSignature = p.thoughtSignature;
        } else {
          parts.push(structuredClone(p));
        }
        size += typeof p.text === 'string' ? p.text.length : p.functionCall ? JSON.stringify(p.functionCall).length : 0;
      }
      if (size > 0) {
        deltaTimes.push(ev.t);
        deltaSizes.push(size);
      }
      if (cand?.finishReason) finish = cand.finishReason;
    }
    if (!finish && !streamError) issues.push('流中没有出现 finishReason');
    const message = {
      candidates: [{ content: { role: 'model', parts }, finishReason: finish, ...(last?.candidates?.[0]?.groundingMetadata ? { groundingMetadata: last.candidates[0].groundingMetadata } : {}) }],
      usageMetadata: usage,
      modelVersion: last?.modelVersion ?? null,
      responseId: last?.responseId ?? null,
    };
    return { message, issues, eventTypes, deltaTimes, deltaSizes, terminal: Boolean(finish), streamError, usageInStream: Boolean(usage) };
  },

  diagnose(err, body, quirks) {
    if (err.status !== 400) return null;
    const msg = err.message ?? '';
    const gc = body.generationConfig ?? {};
    if (gc.thinkingConfig && /thinking/i.test(msg) && !quirks.noThinking) return 'noThinking';
    if (gc.responseJsonSchema && /responseJsonSchema|response_json_schema|schema/i.test(msg) && !quirks.responseSchema) return 'responseSchema';
    if ((gc.responseSchema || gc.responseJsonSchema) && /schema|responseMimeType/i.test(msg) && !quirks.noStructured) return 'noStructured';
    if ((gc.temperature != null || gc.topP != null) && /temperature|topP|top_p/i.test(msg) && !quirks.noSampling) return 'noSampling';
    return null;
  },
};

export const ADAPTERS = {
  anthropic: anthropicAdapter,
  'openai-chat': openaiChatAdapter,
  'openai-responses': openaiResponsesAdapter,
  gemini: geminiAdapter,
};

export const QUIRK_LABELS = {
  noDisplay: '不接受 thinking.display 字段',
  budgetThinking: '不接受自适应思考（adaptive），已改用 budget_tokens 形式',
  adaptiveThinking: '不接受 budget_tokens 形式的思考配置，已改用 adaptive',
  noThinking: '不接受 thinking 参数',
  noEffort: '不接受 effort / reasoning_effort 参数',
  noStructured: '不接受结构化输出参数',
  jsonObject: '不接受 json_schema，已降级为 json_object',
  noSampling: '不接受 temperature / top_p 采样参数',
  autoToolChoice: '不接受强制 tool_choice，已改为 auto',
  maxTokensCap: '拒绝了较大的 max_tokens，已下调上限',
  maxCompletionTokens: '要求使用 max_completion_tokens 而不是 max_tokens',
  maxTokens: '不认识 max_completion_tokens，已改回 max_tokens',
  noStreamOptions: '不接受 stream_options.include_usage',
  noStop: '不接受 stop 参数',
  noReasoning: '不接受 reasoning 参数',
  noReasoningSummary: '不接受 reasoning.summary',
  minMaxOutput: 'max_output_tokens 有最小值限制',
  responseSchema: '不接受 responseJsonSchema，已改用 responseSchema',
};
