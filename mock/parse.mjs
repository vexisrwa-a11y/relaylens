// 模拟中转站 · 请求解析：把四种线协议的请求体统一成内部结构。
//
// 内部请求 N：
//   { protocol, model, stream, includeUsage, system, systemBlocks:[{text,cache}],
//     messages:[{role, parts:[…]}], maxTokens, stop:[], tools:[{name,schema,serverType}], toolChoice,
//     thinking:'adaptive'|'enabled'|'disabled'|null, display, effort, wantsSchema, temperature, raw }
//   part: {type:'text',text,cache} | {type:'image',mime,bytes} | {type:'document',bytes}
//       | {type:'tool_use',id,name,input} | {type:'tool_result',id,content} | {type:'thinking',text,signature}

const b64 = (s) => Buffer.from(String(s ?? ''), 'base64');

function fromDataUrl(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(String(url ?? ''));
  return m ? { mime: m[1], bytes: b64(m[2]) } : { mime: 'application/octet-stream', bytes: Buffer.alloc(0) };
}

const textOf = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : x?.text ?? '')).join('') : v == null ? '' : JSON.stringify(v));

function anthropicParts(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return (Array.isArray(content) ? content : []).map((b) => {
    switch (b?.type) {
      case 'text':
        return { type: 'text', text: b.text ?? '', cache: Boolean(b.cache_control) };
      case 'image':
        return { type: 'image', mime: b.source?.media_type, bytes: b64(b.source?.data), cache: Boolean(b.cache_control) };
      case 'document':
        return { type: 'document', bytes: b64(b.source?.data) };
      case 'tool_use':
        return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
      case 'tool_result':
        return { type: 'tool_result', id: b.tool_use_id, content: textOf(b.content) };
      case 'thinking':
        return { type: 'thinking', text: b.thinking ?? '', signature: b.signature ?? '' };
      default:
        return { type: 'other', value: b };
    }
  });
}

export function parseAnthropic(body) {
  const sysBlocks = typeof body.system === 'string' ? [{ text: body.system, cache: false }] : (Array.isArray(body.system) ? body.system : []).map((b) => ({ text: b.text ?? '', cache: Boolean(b.cache_control) }));
  const fmt = body.output_config?.format ?? body.output_format;
  return {
    protocol: 'anthropic',
    model: body.model,
    stream: Boolean(body.stream),
    includeUsage: true,
    system: sysBlocks.map((b) => b.text).join('\n'),
    systemBlocks: sysBlocks,
    messages: (Array.isArray(body.messages) ? body.messages : []).map((m) => ({ role: m.role, parts: anthropicParts(m.content) })),
    maxTokens: body.max_tokens,
    stop: body.stop_sequences ?? [],
    tools: (body.tools ?? []).map((t) => ({ name: t.name, schema: t.input_schema, serverType: t.input_schema ? null : t.type })),
    toolChoice: body.tool_choice?.type ?? null,
    thinking: body.thinking?.type ?? null,
    display: body.thinking?.display ?? null,
    effort: body.output_config?.effort ?? null,
    wantsSchema: fmt?.type === 'json_schema',
    temperature: body.temperature ?? null,
    raw: body,
  };
}

function chatParts(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return (Array.isArray(content) ? content : []).map((c) => {
    if (c?.type === 'text') return { type: 'text', text: c.text ?? '' };
    if (c?.type === 'image_url') return { type: 'image', ...fromDataUrl(c.image_url?.url) };
    if (c?.type === 'file') return { type: 'document', bytes: fromDataUrl(c.file?.file_data).bytes };
    return { type: 'other', value: c };
  });
}

export function parseChat(body) {
  const messages = [];
  const sys = [];
  for (const m of Array.isArray(body.messages) ? body.messages : []) {
    if (m.role === 'system' || m.role === 'developer') sys.push(textOf(m.content));
    else if (m.role === 'tool') messages.push({ role: 'user', parts: [{ type: 'tool_result', id: m.tool_call_id, content: textOf(m.content) }] });
    else if (m.role === 'assistant') {
      const parts = m.content ? chatParts(m.content) : [];
      for (const c of m.tool_calls ?? []) parts.push({ type: 'tool_use', id: c.id, name: c.function?.name, input: safeJson(c.function?.arguments) });
      messages.push({ role: 'assistant', parts });
    } else messages.push({ role: 'user', parts: chatParts(m.content) });
  }
  return {
    protocol: 'openai-chat',
    model: body.model,
    stream: Boolean(body.stream),
    includeUsage: Boolean(body.stream_options?.include_usage),
    system: sys.join('\n'),
    systemBlocks: sys.map((text) => ({ text, cache: false })),
    messages,
    maxTokens: body.max_completion_tokens ?? body.max_tokens ?? 4096,
    stop: body.stop ? [].concat(body.stop) : [],
    tools: (body.tools ?? []).map((t) => ({ name: t.function?.name, schema: t.function?.parameters, serverType: null })),
    toolChoice: typeof body.tool_choice === 'string' ? body.tool_choice : body.tool_choice ? 'tool' : null,
    thinking: null,
    display: null,
    effort: body.reasoning_effort ?? null,
    wantsSchema: body.response_format?.type === 'json_schema' || body.response_format?.type === 'json_object',
    temperature: body.temperature ?? null,
    raw: body,
  };
}

export function parseResponses(body) {
  const messages = [];
  const items = typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : Array.isArray(body.input) ? body.input : [];
  for (const it of items) {
    if (it.type === 'function_call') messages.push({ role: 'assistant', parts: [{ type: 'tool_use', id: it.call_id, name: it.name, input: safeJson(it.arguments) }] });
    else if (it.type === 'function_call_output') messages.push({ role: 'user', parts: [{ type: 'tool_result', id: it.call_id, content: textOf(it.output) }] });
    else if (it.role) {
      const parts = typeof it.content === 'string' ? [{ type: 'text', text: it.content }] : (it.content ?? []).map((c) => {
        if (c?.type === 'input_text' || c?.type === 'output_text') return { type: 'text', text: c.text ?? '' };
        if (c?.type === 'input_image') return { type: 'image', ...fromDataUrl(c.image_url) };
        if (c?.type === 'input_file') return { type: 'document', bytes: fromDataUrl(c.file_data).bytes };
        return { type: 'other', value: c };
      });
      messages.push({ role: it.role === 'assistant' ? 'assistant' : 'user', parts });
    }
  }
  return {
    protocol: 'openai-responses',
    model: body.model,
    stream: Boolean(body.stream),
    includeUsage: true,
    system: body.instructions ?? '',
    systemBlocks: body.instructions ? [{ text: body.instructions, cache: false }] : [],
    messages,
    maxTokens: body.max_output_tokens ?? 4096,
    stop: [],
    tools: (body.tools ?? []).map((t) => ({ name: t.name, schema: t.parameters, serverType: t.type === 'function' ? null : t.type })),
    toolChoice: typeof body.tool_choice === 'string' ? body.tool_choice : body.tool_choice ? 'tool' : null,
    thinking: body.reasoning ? 'adaptive' : null,
    display: body.reasoning?.summary ? 'summarized' : null,
    effort: body.reasoning?.effort ?? null,
    wantsSchema: body.text?.format?.type === 'json_schema',
    temperature: body.temperature ?? null,
    raw: body,
  };
}

export function parseGemini(body, model, stream) {
  const gc = body.generationConfig ?? {};
  const sys = (body.systemInstruction?.parts ?? []).map((p) => p.text ?? '').join('\n');
  return {
    protocol: 'gemini',
    model,
    stream,
    includeUsage: true,
    system: sys,
    systemBlocks: sys ? [{ text: sys, cache: false }] : [],
    messages: (Array.isArray(body.contents) ? body.contents : []).map((c) => ({
      role: c.role === 'model' ? 'assistant' : 'user',
      parts: (c.parts ?? []).map((p) => {
        if (p.functionCall) return { type: 'tool_use', id: p.functionCall.id ?? p.functionCall.name, name: p.functionCall.name, input: p.functionCall.args };
        if (p.functionResponse) return { type: 'tool_result', id: p.functionResponse.name, content: textOf(p.functionResponse.response?.result ?? p.functionResponse.response) };
        if (p.inlineData) return p.inlineData.mimeType === 'application/pdf' ? { type: 'document', bytes: b64(p.inlineData.data) } : { type: 'image', mime: p.inlineData.mimeType, bytes: b64(p.inlineData.data) };
        if (typeof p.text === 'string') return p.thought ? { type: 'thinking', text: p.text, signature: p.thoughtSignature ?? '' } : { type: 'text', text: p.text };
        return { type: 'other', value: p };
      }),
    })),
    maxTokens: gc.maxOutputTokens ?? 4096,
    stop: gc.stopSequences ?? [],
    tools: (body.tools ?? []).flatMap((t) => (t.functionDeclarations ? t.functionDeclarations.map((f) => ({ name: f.name, schema: f.parameters, serverType: null })) : [{ name: Object.keys(t)[0], schema: null, serverType: Object.keys(t)[0] }])),
    toolChoice: body.toolConfig?.functionCallingConfig?.mode?.toLowerCase() ?? null,
    thinking: gc.thinkingConfig ? 'adaptive' : null,
    display: gc.thinkingConfig?.includeThoughts ? 'summarized' : null,
    effort: null,
    wantsSchema: Boolean(gc.responseJsonSchema || gc.responseSchema || gc.responseMimeType === 'application/json'),
    temperature: gc.temperature ?? null,
    raw: body,
  };
}

function safeJson(s) {
  if (s && typeof s === 'object') return s;
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
