// 上游客户端：一次检测任务对一个网关的全部请求都从这里走。
// 负责：端点拼装、认证回退、兼容性降级（quirk）、瞬时错误重试、并发限流、
// 用量/时延记账、密钥脱敏，以及把每次请求整理成可以直接放进报告的"证据"。
import { request, createAgents, HttpError } from './http.mjs';
import { SSEParser, streamTimingStats } from './sse.mjs';
import { ADAPTERS, QUIRK_LABELS } from './adapters.mjs';
import { analyzeBaseUrl, endpointFor, modelsEndpoint, countTokensEndpoint, authHeaders, AUTH_FALLBACKS, PROTOCOL_LABELS } from './endpoints.mjs';
import { parseErrorBody, makeRedactor, truncate, elideBinary } from './errors.mjs';

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529]);
const RETRYABLE_NET = new Set(['connect', 'reset', 'dns']);

export const STATION_UA = 'RelayLens/0.1 (+self-hosted LLM gateway audit)';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(t);
        reject(new HttpError('aborted', '请求已取消'));
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** 计数信号量：限制同时在途的上游请求数。 */
export class Limiter {
  constructor(max) {
    this.max = Math.max(1, max | 0);
    this.active = 0;
    this.queue = [];
  }

  async run(fn) {
    if (this.active >= this.max) await new Promise((r) => this.queue.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export class UpstreamClient {
  /**
   * @param {object} o
   * @param {string} o.baseUrl
   * @param {string} o.apiKey
   * @param {string} o.model
   * @param {object} o.family resolveFamily() 的结果
   * @param {string} [o.protocol] 默认协议（探测完成后由引擎设置）
   * @param {number} [o.concurrency=4]
   * @param {number} [o.timeoutMs=180000]
   * @param {Record<string,string>} [o.extraHeaders]
   * @param {string} [o.userAgent]
   * @param {boolean} [o.allowPrivate=false]
   * @param {boolean} [o.insecureTLS=false]
   * @param {boolean} [o.oracle=false] 仅测试用：把标准答案通过请求头告诉模拟网关
   * @param {AbortSignal} [o.signal]
   */
  constructor(o) {
    this.info = analyzeBaseUrl(o.baseUrl);
    this.apiKey = String(o.apiKey ?? '');
    this.model = String(o.model ?? '');
    this.family = o.family;
    this.protocol = o.protocol ?? null;
    this.timeoutMs = o.timeoutMs ?? 180000;
    this.extraHeaders = o.extraHeaders ?? {};
    this.userAgent = o.userAgent ?? STATION_UA;
    this.allowPrivate = Boolean(o.allowPrivate);
    this.insecureTLS = Boolean(o.insecureTLS);
    this.oracle = Boolean(o.oracle);
    this.signal = o.signal;
    this.anthropicVersion = o.anthropicVersion ?? '2023-06-01';
    this.limiter = new Limiter(o.concurrency ?? 4);
    this.agents = createAgents(Math.max(4, (o.concurrency ?? 4) * 2));
    this.redact = makeRedactor([this.apiKey]);
    this.quirks = { anthropic: {}, 'openai-chat': {}, 'openai-responses': {}, gemini: {} };
    this.quirkLog = []; // {protocol, quirk, label, trigger}
    this.authMode = { anthropic: 'default', 'openai-chat': 'default', 'openai-responses': 'default', gemini: 'default' };
    this.authProbed = {};
    this.stats = {
      requests: 0,
      ok: 0,
      httpErrors: 0,
      netErrors: 0,
      retries: 0,
      rateLimited: 0,
      serverErrors: 0,
      timeouts: 0,
      inputTokens: 0,
      outputTokens: 0,
      latencies: [],
      ttfts: [],
      byStatus: {},
    };
    this.headerSamples = []; // 取证用的响应头样本
    this.tls = null;
    this.remote = null;
  }

  destroy() {
    this.agents.destroy();
  }

  endpoint(protocol, opts) {
    return endpointFor(protocol, this.info, this.model, opts);
  }

  /** 路径部分（不含主机），用于报告展示。 */
  static pathOf(url) {
    try {
      const u = new URL(url);
      return u.pathname + (u.search ? u.search.replace(/key=[^&]+/i, 'key=[已脱敏]') : '');
    } catch {
      return String(url);
    }
  }

  baseHeaders(protocol, env, extra = {}) {
    const adapter = ADAPTERS[protocol];
    const h = {
      ...adapter.headers(env),
      'user-agent': this.userAgent,
      'accept-encoding': env.stream ? 'identity' : 'gzip, br',
      ...authHeaders(protocol, this.apiKey, this.authMode[protocol]),
      ...this.extraHeaders,
      ...extra,
    };
    for (const k of Object.keys(h)) if (h[k] == null) delete h[k];
    return h;
  }

  /**
   * 发一次模型调用。
   *
   * @param {object} req 规范化请求（见 adapters.mjs），或在 opts.rawBody 里直接给线上报文
   * @param {object} [opts]
   * @param {string} [opts.protocol] 默认用 this.protocol
   * @param {string} [opts.label] 在报告里显示的请求名
   * @param {boolean} [opts.adapt=true] 遇到"字段不被接受"的 400 时是否自动降级重试。
   *   严格性探针要观察原始行为，必须传 false。
   * @param {number} [opts.retries=2] 瞬时错误重试次数
   * @param {object} [opts.rawBody] 跳过适配器，直接发送这个报文
   * @param {string[]} [opts.betas]
   * @param {Record<string,string>} [opts.headers]
   * @param {number} [opts.timeoutMs]
   * @param {any} [opts.oracle] 测试用标准答案
   * @param {string} [opts.model] 覆盖模型名
   * @returns {Promise<CallResult>}
   */
  async call(req, opts = {}) {
    const protocol = opts.protocol ?? this.protocol;
    if (!protocol) throw new Error('UpstreamClient.call: 尚未确定协议');
    const adapter = ADAPTERS[protocol];
    const stream = Boolean(opts.rawBody ? opts.rawBody.stream || opts.stream : req.stream);
    const maxRetries = opts.retries ?? 2;
    const adapt = opts.adapt !== false;
    const model = opts.model ?? this.model;
    const quirksApplied = [];
    const retried = [];
    let attempt = 0;
    let quirkRounds = 0;
    let authIndex = AUTH_FALLBACKS[protocol].indexOf(this.authMode[protocol]);

    for (;;) {
      attempt++;
      const env = { model, family: this.family, quirks: this.quirks[protocol], stream, betas: opts.betas, anthropicVersion: opts.anthropicVersion ?? this.anthropicVersion };
      const body = opts.rawBody ? structuredClone(opts.rawBody) : adapter.build(req, env);
      const url = opts.url ?? endpointFor(protocol, this.info, model, { stream });
      const headers = this.baseHeaders(protocol, env, opts.headers);
      if (this.oracle && opts.oracle !== undefined) {
        headers['x-relaylens-oracle'] = Buffer.from(JSON.stringify(opts.oracle), 'utf8').toString('base64');
      }
      const send = () => this._send({ protocol, adapter, url, headers, body, stream, opts });
      // burst：并发突发探针要绕开限流器，真的同时打到网关上
      const result = opts.burst ? await send() : await this.limiter.run(send);
      result.attempts = attempt;
      result.quirksApplied = quirksApplied;
      result.retried = retried;
      result.label = opts.label ?? null;

      // 1) 认证方式回退（只在该协议第一次遇到 401/403 时尝试）
      if (!result.ok && (result.status === 401 || result.status === 403) && !this.authProbed[protocol] && authIndex + 1 < AUTH_FALLBACKS[protocol].length) {
        authIndex++;
        this.authMode[protocol] = AUTH_FALLBACKS[protocol][authIndex];
        retried.push({ reason: `HTTP ${result.status}，改用 ${this.authMode[protocol]} 认证方式重试` });
        continue;
      }
      if (result.status && result.status !== 401 && result.status !== 403) this.authProbed[protocol] = true;

      // 2) 兼容性降级
      if (!result.ok && adapt && !opts.rawBody && result.error && quirkRounds < 4) {
        const quirk = adapter.diagnose(result.error, body, this.quirks[protocol]);
        if (quirk) {
          quirkRounds++;
          if (quirk === 'maxTokensCap') {
            const m = /(\d{3,7})\s*(?:,|\)|\.|\s)*(?:which is the maximum|is the maximum|maximum)/i.exec(result.error.message ?? '') ?? /maximum[^\d]{0,40}(\d{3,7})/i.exec(result.error.message ?? '');
            this.quirks[protocol].maxTokensCap = m ? Number(m[1]) : Math.max(256, Math.floor((body.max_tokens ?? 4096) / 2));
          } else {
            this.quirks[protocol][quirk] = true;
          }
          const entry = { protocol, quirk, label: QUIRK_LABELS[quirk] ?? quirk, trigger: truncate(this.redact(result.error.message ?? ''), 300), status: result.status };
          this.quirkLog.push(entry);
          quirksApplied.push(entry);
          continue;
        }
      }

      // 3) 瞬时错误重试
      const transient = result.netError ? RETRYABLE_NET.has(result.netError.kind) : RETRYABLE_STATUS.has(result.status);
      if (!result.ok && transient && attempt - quirkRounds <= maxRetries && !this.signal?.aborted) {
        this.stats.retries++;
        const ra = Number(result.headers?.['retry-after']);
        const wait = Number.isFinite(ra) && ra > 0 ? Math.min(20000, ra * 1000) : Math.min(8000, 1200 * 2 ** (retried.length));
        retried.push({ reason: result.netError ? `网络错误（${result.netError.kind}）` : `HTTP ${result.status}`, waitMs: wait });
        await sleep(wait, this.signal);
        continue;
      }
      return result;
    }
  }

  async _send({ protocol, adapter, url, headers, body, stream, opts }) {
    const st = this.stats;
    st.requests++;
    const payload = JSON.stringify(body);
    const parser = stream ? new SSEParser() : null;
    const result = {
      ok: false,
      protocol,
      url: this.redact(url),
      path: UpstreamClient.pathOf(url),
      status: 0,
      headers: {},
      timing: null,
      request: { body: this.redact(elideBinary(body)), bytes: payload.length },
      json: null,
      rawText: '',
      error: null,
      netError: null,
      response: null,
      validateIssues: [],
      stream: null,
    };

    let res;
    try {
      res = await request({
        url,
        method: 'POST',
        headers,
        body: payload,
        timeoutMs: opts.timeoutMs ?? this.timeoutMs,
        idleTimeoutMs: stream ? Math.min(120000, opts.timeoutMs ?? this.timeoutMs) : 0,
        signal: this.signal,
        agent: this.agents.for(url),
        allowPrivate: this.allowPrivate,
        insecureTLS: this.insecureTLS,
        onData: parser ? (chunk, t) => parser.feed(chunk, t) : undefined,
      });
    } catch (e) {
      const kind = e instanceof HttpError ? e.kind : 'connect';
      result.netError = { kind, message: this.redact(e.message ?? String(e)) };
      result.timing = e.timing ?? null;
      st.netErrors++;
      if (kind === 'timeout') st.timeouts++;
      return result;
    }

    result.status = res.status;
    result.headers = this.redact(res.headers);
    result.timing = res.timing;
    result.httpVersion = res.httpVersion;
    result.interrupted = res.interrupted;
    if (res.tls) this.tls ??= res.tls;
    if (res.remote) this.remote ??= res.remote;
    if (this.headerSamples.length < 6) this.headerSamples.push({ status: res.status, headers: result.headers, path: result.path });
    st.byStatus[res.status] = (st.byStatus[res.status] ?? 0) + 1;
    if (res.timing?.totalMs != null) st.latencies.push(res.timing.totalMs);

    const text = res.body.toString('utf8');
    result.rawText = truncate(this.redact(text), 6000);
    const contentType = String(res.headers['content-type'] ?? '').toLowerCase();

    if (res.status < 200 || res.status >= 300) {
      result.error = parseErrorBody(res.status, this.redact(text), res.headers);
      st.httpErrors++;
      if (res.status === 429) st.rateLimited++;
      if (res.status >= 500) st.serverErrors++;
      return result;
    }

    if (stream && (contentType.includes('text/event-stream') || /^\s*(event:|data:|:)/.test(text))) {
      parser.end(res.timing.totalMs ?? 0);
      const asm = adapter.assembleStream(parser.events);
      const stats = streamTimingStats(asm.deltaTimes, asm.deltaSizes, res.timing.totalMs ?? 0);
      result.stream = {
        sse: true,
        events: parser.events.length,
        eventTypes: asm.eventTypes,
        issues: asm.issues,
        terminal: asm.terminal,
        interrupted: res.interrupted,
        interruptReason: res.error ? this.redact(res.error.message) : null,
        malformedLines: parser.malformed,
        comments: parser.comments,
        usageInStream: asm.usageInStream,
        stats,
        networkChunks: res.chunkLog.length,
        // 报告里展示的原始事件样本：开头几条 + 结尾几条
        sample: sampleEvents(parser.events, this.redact),
        deltaTimeline: compressTimeline(asm.deltaTimes, asm.deltaSizes),
      };
      result.json = asm.message;
      if (asm.streamError) {
        result.error = { status: res.status, shape: 'stream', type: asm.streamError.type ?? null, message: this.redact(String(asm.streamError.message ?? '流内错误')), code: asm.streamError.code ?? null, raw: truncate(this.redact(JSON.stringify(asm.streamError)), 800) };
        st.httpErrors++;
        return result;
      }
      if (stats.firstMs != null) st.ttfts.push(stats.firstMs);
    } else {
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        result.error = { status: res.status, shape: /^\s*</.test(text) ? 'html' : 'text', type: 'invalid_json', message: `HTTP ${res.status} 但响应体不是 JSON：${truncate(this.redact(text.trim()), 200)}`, raw: result.rawText };
        st.httpErrors++;
        return result;
      }
      // 有的网关用 200 包一个错误体
      if (json && typeof json === 'object' && json.error && !json.choices && !json.content && !json.output && !json.candidates) {
        result.error = parseErrorBody(res.status, this.redact(text), res.headers);
        result.error.wrappedIn200 = true;
        st.httpErrors++;
        return result;
      }
      result.json = json;
      if (stream) result.stream = { sse: false, issues: ['请求了流式输出，但网关返回的是普通 JSON（忽略了 stream 参数）'], events: 0, eventTypes: [], terminal: false };
    }

    result.response = adapter.parse(result.json);
    result.validateIssues = adapter.validate ? adapter.validate(result.json) : [];
    result.ok = true;
    st.ok++;
    const u = result.response.usage;
    if (u.promptTotal != null) st.inputTokens += u.promptTotal;
    if (u.output != null) st.outputTokens += u.output + (u.outputIncludesReasoning === false && u.reasoning ? u.reasoning : 0);
    return result;
  }

  /** 拉取模型列表。 */
  async listModels(protocol = this.protocol ?? 'openai-chat') {
    const url = modelsEndpoint(protocol, this.info);
    const headers = {
      accept: 'application/json',
      'user-agent': this.userAgent,
      'accept-encoding': 'gzip, br',
      ...(protocol === 'anthropic' ? { 'anthropic-version': this.anthropicVersion } : {}),
      ...authHeaders(protocol, this.apiKey, this.authMode[protocol]),
      ...this.extraHeaders,
    };
    this.stats.requests++;
    try {
      const res = await this.limiter.run(() =>
        request({ url, method: 'GET', headers, timeoutMs: Math.min(30000, this.timeoutMs), signal: this.signal, agent: this.agents.for(url), allowPrivate: this.allowPrivate, insecureTLS: this.insecureTLS }),
      );
      const text = res.body.toString('utf8');
      const out = { ok: false, status: res.status, path: UpstreamClient.pathOf(url), headers: this.redact(res.headers), models: [], raw: truncate(this.redact(text), 1500), shape: null, timing: res.timing };
      if (res.status < 200 || res.status >= 300) {
        out.error = parseErrorBody(res.status, this.redact(text), res.headers);
        return out;
      }
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        out.error = { status: res.status, shape: 'text', message: '模型列表不是 JSON' };
        return out;
      }
      const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
      out.models = list
        .map((m) => (typeof m === 'string' ? { id: m } : { id: String(m?.id ?? m?.name ?? '').replace(/^models\//, ''), ownedBy: m?.owned_by ?? null, displayName: m?.display_name ?? m?.displayName ?? null, maxInputTokens: m?.max_input_tokens ?? m?.inputTokenLimit ?? null, maxTokens: m?.max_tokens ?? m?.outputTokenLimit ?? null, hasCapabilities: Boolean(m?.capabilities) }))
        .filter((m) => m.id);
      out.shape = json?.object === 'list' ? 'openai' : Array.isArray(json?.models) ? 'gemini' : json?.has_more !== undefined || json?.first_id !== undefined ? 'anthropic' : 'other';
      out.ok = true;
      return out;
    } catch (e) {
      this.stats.netErrors++;
      return { ok: false, status: 0, path: UpstreamClient.pathOf(url), models: [], netError: { kind: e.kind ?? 'connect', message: this.redact(e.message ?? String(e)) } };
    }
  }

  /** Anthropic 的 count_tokens 端点。很多中转站不代理它 —— 那就如实返回"不支持"。 */
  async countTokens(req, opts = {}) {
    const adapter = ADAPTERS.anthropic;
    const env = { model: this.model, family: this.family, quirks: this.quirks.anthropic, stream: false, anthropicVersion: this.anthropicVersion };
    const body = adapter.build({ ...req, maxTokens: 1024 }, env);
    delete body.max_tokens;
    delete body.stream;
    delete body.temperature;
    delete body.stop_sequences;
    const url = countTokensEndpoint(this.info);
    const headers = this.baseHeaders('anthropic', env, opts.headers);
    this.stats.requests++;
    try {
      const res = await this.limiter.run(() =>
        request({ url, method: 'POST', headers, body: JSON.stringify(body), timeoutMs: Math.min(60000, this.timeoutMs), signal: this.signal, agent: this.agents.for(url), allowPrivate: this.allowPrivate, insecureTLS: this.insecureTLS }),
      );
      const text = res.body.toString('utf8');
      const out = { ok: false, status: res.status, path: UpstreamClient.pathOf(url), inputTokens: null, raw: truncate(this.redact(text), 600), timing: res.timing };
      if (res.status < 200 || res.status >= 300) {
        out.error = parseErrorBody(res.status, this.redact(text), res.headers);
        return out;
      }
      try {
        const json = JSON.parse(text);
        if (typeof json?.input_tokens === 'number') {
          out.inputTokens = json.input_tokens;
          out.ok = true;
        } else {
          out.error = { status: res.status, shape: 'custom', message: '响应里没有 input_tokens 字段' };
        }
      } catch {
        out.error = { status: res.status, shape: 'text', message: 'count_tokens 响应不是 JSON' };
      }
      return out;
    } catch (e) {
      this.stats.netErrors++;
      return { ok: false, status: 0, path: UpstreamClient.pathOf(url), inputTokens: null, netError: { kind: e.kind ?? 'connect', message: this.redact(e.message ?? String(e)) } };
    }
  }

  protocolLabel(protocol = this.protocol) {
    return PROTOCOL_LABELS[protocol] ?? protocol;
  }
}

function sampleEvents(events, redact) {
  const pick = (ev) => ({ t: ev.t, event: ev.event, data: truncate(redact(ev.data), 260) });
  if (events.length <= 14) return events.map(pick);
  return [...events.slice(0, 8).map(pick), { t: null, event: '…', data: `（中间省略 ${events.length - 12} 个事件）` }, ...events.slice(-4).map(pick)];
}

/** 把增量到达时间线压成最多 120 个点，供报告画图。 */
function compressTimeline(times, sizes) {
  const n = times.length;
  if (n === 0) return [];
  const step = Math.max(1, Math.ceil(n / 120));
  const out = [];
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += sizes[i];
    if (i % step === step - 1 || i === n - 1) out.push([Math.round(times[i]), acc]);
  }
  return out;
}

/**
 * 把一次调用整理成报告里的"请求证据"条目（体积可控、已脱敏）。
 */
export function traceOf(result) {
  const r = result.response;
  const entry = {
    label: result.label ?? null,
    protocol: result.protocol,
    path: result.path,
    status: result.status || null,
    ok: result.ok,
    attempts: result.attempts ?? 1,
    latencyMs: result.timing?.totalMs != null ? Math.round(result.timing.totalMs) : null,
    ttfbMs: result.timing?.ttfbMs != null ? Math.round(result.timing.ttfbMs) : null,
    request: truncate(JSON.stringify(result.request?.body ?? null), 2400),
    requestBytes: result.request?.bytes ?? null,
  };
  if (result.netError) entry.error = `网络错误（${result.netError.kind}）：${result.netError.message}`;
  else if (result.error) entry.error = `${result.error.type ? `${result.error.type}：` : ''}${truncate(result.error.message ?? '', 500)}`;
  if (r) {
    entry.id = r.id;
    entry.model = r.model;
    entry.stopReason = r.rawStopReason;
    entry.text = truncate(r.text ?? '', 1600);
    if (r.thinking?.length) {
      entry.thinking = truncate(r.thinking.map((t) => t.text).join('\n'), 600);
      entry.signatureChars = r.thinking.reduce((a, t) => a + (t.signature ? t.signature.length : 0), 0) || null;
    }
    if (r.toolCalls?.length) entry.toolCalls = r.toolCalls.map((c) => ({ id: c.id, name: c.name, input: c.input }));
    const u = r.usage;
    entry.usage = { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, reasoning: u.reasoning };
  }
  if (result.stream) {
    entry.stream = {
      sse: result.stream.sse,
      events: result.stream.events,
      firstMs: result.stream.stats?.firstMs ?? null,
      spanMs: result.stream.stats?.spanMs ?? null,
      chunks: result.stream.stats?.chunks ?? null,
      issues: result.stream.issues?.slice(0, 6) ?? [],
    };
  }
  if (result.retried?.length) entry.retried = result.retried.map((x) => x.reason);
  if (result.quirksApplied?.length) entry.quirks = result.quirksApplied.map((q) => q.label);
  return entry;
}
