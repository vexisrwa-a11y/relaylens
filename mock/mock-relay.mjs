// 模拟中转站：一个本地 HTTP 服务，同时说四种协议，并能扮演各种"掺水"角色。
// 用它来验证检测站的每一项判定 —— 既要能抓出坏站，也不能冤枉好站。
//
// 地址形如 http://127.0.0.1:PORT/p/<角色>[+<角色>…]/v1 ，不带 /p/… 前缀就是诚实站。
// 角色一览见 PERSONAS。
//
//   node mock/mock-relay.mjs [端口]
import http from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseAnthropic, parseChat, parseResponses, parseGemini } from './parse.mjs';
import { FORMATS, sseLine, rid } from './format.mjs';
import { generate, inputTokens } from './brain.mjs';
import { validateAnthropic, validateBasic, validateResponses } from './validate.mjs';

export const PERSONAS = {
  honest: '诚实站：行为尽量贴近官方后端',
  downgrade: '换模型：用便宜的小模型冒充（指纹、自述、推理、知识截止都对不上）',
  'fake-vision': '假识图：图片被丢弃，模型在瞎编',
  'ocr-proxy': 'OCR 替身：图片先被 OCR 成文字再交给纯文本模型',
  downscale: '压图：图片被缩小后才转发，小字读不出来',
  'all-frames': '动图抽帧：把动图的每一帧都喂给模型（并按帧计费）',
  injector: '注入：每个请求前加一段 2600 token 的隐藏提示词（Claude Code 外壳）',
  'stealth-injector': '隐蔽注入：加了 300 token 隐藏前缀，又从用量里扣掉',
  inflator: '虚报用量：输入 ×1.5、输出 ×1.6',
  'no-cache': '吞缓存：忽略 cache_control，永远按全价计费',
  'fake-stream': '假流式：全部生成完才一次性吐出',
  replayer: '回放：指纹题用预存数组秒回，相同请求直接返回旧响应',
  converter: '协议转换：Claude 实际由 OpenAI 兼容后端提供（无签名、无缓存字段、ID 不是官方格式）',
  lax: '宽松网关：不校验请求、不验签、丢弃 stop 与结构化输出参数',
  nosystem: '丢弃用户的 system',
  truncator: '截断：只保留最后一条消息、长输入只留末尾、无视 max_tokens',
  adware: '夹带广告：在回复末尾追加推广语',
  mixed: '混合路由：请求随机分到两条不同的渠道',
  flaky: '不稳定：约两成请求返回 502 / 429',
  leaky: '报错泄露：报错被改写成中文，并带出内网地址、调用栈和密钥片段',
  'forged-sig': '伪造签名：思考块的签名是本地拼出来的',
  ccmax: '订阅号池：上游是 Claude Code 订阅账号（ccmax），每个请求前被加了一句 Claude Code 的身份设定',
  kiro: 'IDE 逆向：上游是 Kiro 的后端，套着 Kiro 的系统提示词，ID、用量和思考块都是网关自己拼的',
  'ds-proxy': '非官方 DeepSeek：第三方托管或自部署的权重冒充官方接口（没有官方的缓存字段，思考混在正文里）',
};

const MODELS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-haiku-4-5', 'gpt-5.5', 'gpt-4o', 'gemini-3.5-flash', 'deepseek-v4-flash'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UNIT_MS = 5; // 每个 token 的生成耗时

function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function leak(err) {
  return {
    status: 500,
    body: { error: { message: `上游渠道 #12 返回错误：${err.message} (request id: 20261207183012345678) upstream http://10.0.3.17:8080/v1/messages key sk-ant-api03-Q2xhdWRlTW9ja0tleUZvclRlc3Rpbmc at /app/relay/channel/claude.go:214`, type: 'new_api_error', code: 'upstream_error' } },
  };
}

function applyPersona(N, flags) {
  if (flags.nosystem) {
    N.system = '';
    N.systemBlocks = [];
  }
  if (flags.truncator) {
    N.messages = N.messages.slice(-1);
    for (const m of N.messages) for (const p of m.parts) if (p.type === 'text' && p.text.length > 30000) p.text = p.text.slice(-30000);
  }
  if (flags.lax || flags.converter) N.wantsSchema = false;
  if (flags.lax) N.stop = [];
  if (flags.converter && N.protocol === 'anthropic') N.systemBlocks = N.systemBlocks.map((b) => ({ ...b, cache: false }));
  return N;
}

async function handle(req, res, opts, cache) {
  const url = new URL(req.url, 'http://mock');
  let path = url.pathname;
  const flags = {};
  const pm = /^\/p\/([^/]+)(\/.*)$/.exec(path);
  if (pm) {
    for (const name of decodeURIComponent(pm[1]).split('+')) if (name && name !== 'honest') flags[name] = true;
    path = pm[2];
  }
  const send = (status, body, headers = {}) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/html' : 'application/json', 'content-length': Buffer.byteLength(text), ...headers });
    res.end(text);
  };
  const key = req.headers['x-api-key'] ?? req.headers['x-goog-api-key'] ?? String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const isGemini = /^\/v1beta\//.test(path);
  const protoOf = () => (isGemini ? 'gemini' : /\/messages/.test(path) ? 'anthropic' : /\/responses$/.test(path) ? 'openai-responses' : 'openai-chat');
  // 号池和逆向渠道不会把上游的限流头原样透出来：只剩网关自己生成的请求 ID
  const headersFor = (protocol, R) => {
    if (flags.converter || flags.kiro || flags['ds-proxy']) return { 'x-oneapi-request-id': `2026120718${rid(16)}` };
    if (flags.ccmax && protocol === 'anthropic') return { 'request-id': `req_011C${rid(20)}` };
    return FORMATS[protocol].headers(R);
  };
  const fail = (protocol, e) => {
    const fmt = FORMATS[flags.converter ? 'openai-chat' : protocol];
    if (flags.leaky) {
      const l = leak(e);
      return send(l.status, l.body);
    }
    return send(e.status, fmt.error(e.status, e.type, e.message, e.code), flags.converter ? {} : headersFor(protocol));
  };
  if (!key || key === 'invalid') return fail(protoOf(), { status: 401, type: 'authentication_error', message: 'invalid x-api-key' });

  // ── 模型列表 ──
  if (req.method === 'GET' && /\/models$/.test(path)) {
    if (isGemini) return send(200, { models: MODELS.map((id) => ({ name: `models/${id}`, displayName: id, inputTokenLimit: 1000000, outputTokenLimit: 64000 })) });
    if (req.headers['anthropic-version'] && !flags.converter) return send(200, { data: MODELS.filter((m) => m.startsWith('claude')).map((id) => ({ id, type: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z' })), has_more: false, first_id: MODELS[0], last_id: MODELS[4] });
    return send(200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', created: 1780000000, owned_by: 'mock' })) });
  }
  if (req.method !== 'POST') return send(404, { error: { message: `Not found: ${path}`, type: 'not_found_error' } });

  let body;
  try {
    body = JSON.parse((await readBody(req)).toString('utf8'));
  } catch {
    return fail(protoOf(), { status: 400, type: 'invalid_request_error', message: 'The request body is not valid JSON.' });
  }
  const gm = /^\/v1beta\/models\/([^:]+):(streamGenerateContent|generateContent)$/.exec(path);
  let N;
  let protocol;
  const counting = /\/messages\/count_tokens$/.test(path);
  if (gm) {
    protocol = 'gemini';
    N = parseGemini(body, decodeURIComponent(gm[1]), gm[2] === 'streamGenerateContent');
  } else if (/\/messages(\/count_tokens)?$/.test(path)) {
    protocol = 'anthropic';
    N = parseAnthropic(body);
  } else if (/\/chat\/completions$/.test(path)) {
    protocol = 'openai-chat';
    N = parseChat(body);
  } else if (/\/responses$/.test(path)) {
    protocol = 'openai-responses';
    N = parseResponses(body);
  } else return send(404, { error: { message: `Not found: ${path}`, type: 'not_found_error' } });

  if (flags.flaky && Math.random() < 0.22) {
    if (Math.random() < 0.5) return send(502, '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx/1.24.0</center></body></html>');
    return send(429, FORMATS[protocol].error(429, 'rate_limit_error', 'Rate limit exceeded, please retry later.'), { 'retry-after': '1' });
  }
  if (flags.mixed && Math.random() < 0.5) flags.mixedB = true;

  // ── 校验 ──
  const lax = flags.lax || flags.converter || flags.downgrade || flags.kiro;
  if (counting && lax) return send(404, { error: { message: 'Invalid URL (POST /v1/messages/count_tokens)', type: 'invalid_request_error' } });
  if (!lax) {
    const err =
      protocol === 'anthropic'
        ? validateAnthropic(counting ? { ...body, max_tokens: 1 } : body, req.headers)
        : protocol === 'openai-responses'
          ? (validateBasic(N) ?? validateResponses(body))
          : validateBasic(N);
    if (err) return fail(protocol, err);
  } else if (!N.messages.length || !N.model) {
    return fail(protocol, { status: 400, type: 'invalid_request_error', message: 'messages is required' });
  }
  if (lax && protocol === 'anthropic') {
    // 宽松网关把 messages 里的 system 角色当成系统提示词，其余非法字段一律忽略
    const extra = (body.messages ?? []).filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : ''));
    if (extra.length) N.systemBlocks.push(...extra.map((text) => ({ text, cache: false })));
    N.messages = N.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
    N.maxTokens ??= 4096;
  }
  if (counting) return send(200, { input_tokens: inputTokens(N) });

  let oracle;
  try {
    oracle = req.headers['x-relaylens-oracle'] ? JSON.parse(Buffer.from(req.headers['x-relaylens-oracle'], 'base64').toString('utf8')) : undefined;
  } catch {
    oracle = undefined;
  }
  applyPersona(N, flags);

  // ── 回放缓存（replayer）──
  const hash = createHash('sha1').update(JSON.stringify(body)).digest('hex');
  let R = flags.replayer ? cache.get(hash) : null;
  const replayed = Boolean(R);
  if (!R) {
    R = generate(N, oracle, flags);
    if (flags.replayer) cache.set(hash, R);
  }
  const fmt = FORMATS[protocol];
  const headers = headersFor(protocol, R);
  // 回放站：重复的请求直接吐缓存；认出是检测站的题（指纹题、画图题）时用本地脚本秒回
  const instant = replayed || (flags.replayer && (oracle?.kind === 'fingerprint' || oracle?.kind === 'draw'));
  const speed = (opts.speed ?? 1) * (R.pace ?? 1);
  const thinkMs = instant ? 0 : (20 + (R.usage.reasoning ?? 0) * UNIT_MS) * speed;

  if (!N.stream) {
    if (!instant) await sleep(thinkMs + (R.outputTokens - (R.usage.reasoning ?? 0)) * UNIT_MS * speed);
    return send(200, fmt.json(R, N), headers);
  }
  const events = fmt.sse(R, N);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...headers });
  if (flags['fake-stream']) {
    // 等"模型"全部生成完，再把所有事件一口气写出去
    await sleep(thinkMs + events.reduce((a, e) => a + e.wait, 0) * UNIT_MS * speed);
    res.end(events.map(sseLine).join(''));
    return undefined;
  }
  res.write(sseLine(events[0]));
  await sleep(thinkMs);
  for (const ev of events.slice(1)) {
    if (ev.wait && !instant) await sleep(ev.wait * UNIT_MS * speed);
    if (res.destroyed) return undefined;
    res.write(sseLine(ev));
  }
  res.end();
  return undefined;
}

/**
 * 启动模拟中转站。
 * @returns {Promise<{port:number, origin:string, url:(persona?:string)=>string, close:()=>Promise<void>}>}
 */
export function startMockRelay({ port = 0, host = '127.0.0.1', speed = 1 } = {}) {
  const cache = new Map();
  const server = http.createServer((req, res) => {
    handle(req, res, { speed }, cache).catch((e) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `mock internal error: ${e.message}`, type: 'api_error' } }));
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const p = server.address().port;
      const origin = `http://${host}:${p}`;
      const close = () =>
        new Promise((r) => {
          server.close(() => r());
          server.closeAllConnections?.();
        });
      resolve({ port: p, origin, url: (persona = 'honest') => (persona === 'honest' ? `${origin}/v1` : `${origin}/p/${persona}/v1`), close });
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mock = await startMockRelay({ port: Number(process.argv[2]) || 8790 });
  console.log(`模拟中转站已启动：${mock.origin}`);
  for (const [name, desc] of Object.entries(PERSONAS)) console.log(`  ${mock.url(name).padEnd(52)} ${desc}`);
}
