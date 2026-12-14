// 连通与协议维度：这个网关说的是哪种协议、说得标不标准、从响应头和报错里能看出它背后是什么。
import { PROTOCOLS, PROTOCOL_LABELS } from '../upstream/endpoints.mjs';
import { detectGatewaySignatures } from '../upstream/errors.mjs';
import { sameModel } from '../engine/families.mjs';
import { failureText } from '../engine/task.mjs';
import { clip } from '../lib/answers.mjs';
import { nonce } from '../util/rng.mjs';
import { userText } from './common.mjs';

// 各协议官方响应里不会出现的顶层字段：出现了说明响应是从别的协议转换来的
const FOREIGN_KEYS = {
  anthropic: ['choices', 'object', 'created', 'system_fingerprint', 'candidates', 'output'],
  'openai-chat': ['content', 'stop_reason', 'stop_sequence', 'candidates'],
  'openai-responses': ['choices', 'content', 'stop_reason', 'candidates'],
  gemini: ['choices', 'content', 'stop_reason', 'id'],
};

const OFFICIAL_HEADERS = {
  anthropic: ['request-id', 'anthropic-organization-id', 'anthropic-ratelimit-requests-limit', 'anthropic-ratelimit-tokens-limit', 'anthropic-ratelimit-input-tokens-limit'],
  'openai-chat': ['x-request-id', 'openai-organization', 'openai-processing-ms', 'openai-version', 'x-ratelimit-limit-requests'],
  'openai-responses': ['x-request-id', 'openai-organization', 'openai-processing-ms', 'openai-version', 'x-ratelimit-limit-requests'],
  gemini: ['x-goog-api-client', 'server-timing', 'x-gemini-service-tier'],
};

const HEADER_HINTS = [
  [/^x-(oneapi|new-api)-/i, 'new-api / one-api 系'],
  [/^x-litellm-/i, 'LiteLLM'],
  [/^x-openrouter-|^x-or-/i, 'OpenRouter'],
  [/^cf-ray$|^cf-cache-status$/i, 'Cloudflare'],
  [/^x-amzn-|^x-amz-/i, 'AWS（Bedrock / API Gateway）'],
  [/^apim-request-id$|^x-ms-/i, 'Azure'],
  [/^x-vercel-/i, 'Vercel'],
  [/^x-kong-|^via$/i, '反向代理 / API 网关'],
  [/^x-envoy-/i, 'Envoy'],
  [/^x-powered-by$/i, '应用框架（x-powered-by）'],
];

export const probes = [
  {
    id: 'connect.protocol',
    group: 'connect',
    title: '协议探测',
    desc: '依次尝试 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini 四种线协议，确定这个网关用哪一种对外服务，以及它是不是该模型的原生协议。',
    level: 'quick',
    weight: 2,
    severity: 'soft',
    comparable: false,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const attempts = t.shared.data.protocolAttempts ?? [];
      const table = { head: ['协议', '结果'], rows: attempts.map((a) => [a.label, a.ok ? '✓ 可用' : `✗ ${clip(a.error, 90)}`]) };
      const native = t.family.nativeProtocol;
      const kv = { 采用协议: PROTOCOL_LABELS[t.protocol], 该模型的原生协议: t.family.vendor === 'unknown' ? '（未识别厂商）' : PROTOCOL_LABELS[native], 认证方式: t.client.authMode[t.protocol] };
      const x = { table, kv, metrics: { protocol: t.protocol } };
      if (t.protocol === native || t.family.vendor === 'unknown' || (t.family.vendor === 'openai' && t.protocol.startsWith('openai')))
        return t.pass(`通过 ${PROTOCOL_LABELS[t.protocol]} 协议调通，这是该模型的原生协议。`, x);
      if (t.family.vendor === 'anthropic')
        return t.warn(`这个网关上 Claude 只能走 ${PROTOCOL_LABELS[t.protocol]} 协议，不是原生的 Anthropic Messages。中间一定有协议转换层：缓存控制、思维链签名、PDF、官方联网工具等原生能力无法使用，相关检测项也无从验证。`, {
          ...x,
          score: 0.5,
          finding: { tone: 'warn', text: `Claude 只能通过 ${PROTOCOL_LABELS[t.protocol]} 访问（非原生协议，存在协议转换层）` },
        });
      return t.pass(`通过 ${PROTOCOL_LABELS[t.protocol]} 协议调通（该模型的原生协议是 ${PROTOCOL_LABELS[native]}，用兼容协议访问很常见）。`, x);
    },
  },

  {
    id: 'connect.protocols',
    group: 'connect',
    title: '协议支持矩阵',
    desc: '用同一个密钥把另外几种协议也各试一次，看这个网关还支持哪些调用方式。仅记录，不计分。',
    level: 'standard',
    weight: 1,
    severity: 'info',
    comparable: false,
    cost: { req: 3, tin: 60, tout: 30 },
    async run(t) {
      const tried = new Map((t.shared.data.protocolAttempts ?? []).map((a) => [a.protocol, a]));
      const rest = PROTOCOLS.filter((p) => !tried.has(p));
      const rs = await Promise.all(
        rest.map((protocol) => t.call({ messages: userText('Reply with exactly: OK'), maxTokens: 32 }, { protocol, label: PROTOCOL_LABELS[protocol], retries: 0, expectError: true, timeoutMs: 45000, oracle: { kind: 'plain', text: 'OK' } })),
      );
      const rows = PROTOCOLS.map((p) => {
        const prior = tried.get(p);
        if (prior) return [PROTOCOL_LABELS[p], prior.ok ? '✓ 可用' : '✗ 不可用', prior.ok ? '（当前采用）' : clip(prior.error, 70)];
        const r = rs[rest.indexOf(p)];
        return [PROTOCOL_LABELS[p], r.ok ? '✓ 可用' : '✗ 不可用', r.ok ? `返回型号 ${r.response.model ?? '—'}` : clip(failureText(r), 70)];
      });
      const okList = rows.filter((r) => r[1].startsWith('✓')).map((r) => r[0]);
      return t.info(`支持 ${okList.length}/4 种协议：${okList.join('、')}。`, { table: { head: ['协议', '状态', '说明'], rows }, metrics: { protocolsOk: okList.length } });
    },
  },

  {
    id: 'connect.models',
    group: 'connect',
    title: '模型列表',
    desc: '拉取网关的模型列表，核对被测型号是否在列。能调用却不在列表里（或反过来），说明列表和实际路由是两套东西。',
    level: 'quick',
    weight: 1,
    severity: 'soft',
    comparable: false,
    cost: { req: 1, tin: 0, tout: 0 },
    async run(t) {
      const res = await t.client.listModels(t.protocol);
      t.countRequest(1);
      if (!res.ok) {
        const why = res.netError ? `网络错误（${res.netError.kind}）` : `HTTP ${res.status}`;
        return t.info(`网关没有提供可用的模型列表接口（${why}）。`, { kv: { 路径: res.path } });
      }
      const ids = res.models.map((m) => m.id);
      const exact = ids.includes(t.client.model);
      const loose = exact || ids.some((id) => sameModel(t.client.model, id)?.same);
      const vendors = new Set(ids.map((id) => sameModel(id, id)?.a.vendor).filter((v) => v && v !== 'unknown'));
      const kv = { 模型总数: ids.length, 列表格式: res.shape, 涉及厂商数: vendors.size, 示例: ids.slice(0, 8).join('、') + (ids.length > 8 ? ' …' : '') };
      t.shared.data.modelList = ids;
      const x = { kv, metrics: { modelListed: loose } };
      if (!ids.length) return t.info('模型列表接口返回了空列表。', x);
      if (exact) return t.pass(`模型列表里有 ${t.client.model}（共 ${ids.length} 个模型，来自 ${vendors.size} 家厂商）。`, x);
      if (loose) return t.pass(`模型列表里有同型号的另一种写法（共 ${ids.length} 个模型）。`, x);
      return t.warn(`${t.client.model} 能调用，却不在网关公布的 ${ids.length} 个模型里：列表与实际路由不一致。`, { ...x, score: 0.6 });
    },
  },

  {
    id: 'connect.shape',
    group: 'connect',
    title: '响应结构合规',
    desc: '逐项核对响应 JSON 的结构是否符合该协议的官方规范：必备字段、字段类型，以及有没有混入别的协议的字段。结构不标准的响应，通常是从另一种协议转换来的。',
    level: 'quick',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const pre = t.shared.data.preflight;
      if (!pre) return t.skip('没有可用的预检响应。');
      const issues = [...(pre.validateIssues ?? [])];
      const foreign = (FOREIGN_KEYS[t.protocol] ?? []).filter((k) => pre.keys.includes(k));
      if (foreign.length) issues.push(`混入了其他协议的字段：${foreign.join('、')}`);
      const rawUsage = pre.usage?.raw;
      if (t.isAnthropic && rawUsage && typeof rawUsage === 'object') {
        const extra = ['prompt_tokens', 'completion_tokens', 'total_tokens'].filter((k) => k in rawUsage);
        if (extra.length) issues.push(`usage 里混有 OpenAI 风格的字段：${extra.join('、')}`);
        if (!('cache_read_input_tokens' in rawUsage) && !('cache_creation_input_tokens' in rawUsage)) issues.push('usage 缺少缓存字段（cache_read_input_tokens / cache_creation_input_tokens），官方响应总会带上');
      }
      const kv = { 顶层字段: pre.keys.join('、') };
      const x = { kv, details: issues, metrics: { shapeIssues: issues.length } };
      if (!issues.length) return t.pass(`响应结构完全符合 ${PROTOCOL_LABELS[t.protocol]} 官方规范。`, x);
      if (issues.length <= 2) return t.warn(`响应结构有 ${issues.length} 处不合规：${issues.join('；')}。`, { ...x, score: 0.5 });
      return t.fail(`响应结构有 ${issues.length} 处不合规，不像官方接口的原样返回。`, { ...x, score: 0.1, finding: { tone: 'warn', text: `响应结构有 ${issues.length} 处不符合官方规范（疑似协议转换）` } });
    },
  },

  {
    id: 'connect.headers',
    group: 'connect',
    title: '响应头取证',
    desc: '从响应头里找线索：官方接口特有的头是否还在、有没有网关软件 / CDN / 云厂商留下的痕迹。仅用于溯源，不计分。',
    level: 'quick',
    weight: 1,
    severity: 'info',
    comparable: false,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const sample = t.client.headerSamples.find((h) => h.status >= 200 && h.status < 300) ?? t.client.headerSamples[0];
      if (!sample) return t.skip('没有采集到响应头。');
      const names = Object.keys(sample.headers);
      // DeepSeek 官方接口不带 OpenAI 的那几个头，它自己的特征头是链路追踪 ID
      const official = (t.family.vendor === 'deepseek' ? ['x-ds-trace-id'] : OFFICIAL_HEADERS[t.protocol] ?? []).filter((h) => names.includes(h));
      const hints = new Set();
      for (const n of names) for (const [re, label] of HEADER_HINTS) if (re.test(n)) hints.add(label);
      const text = names.map((n) => `${n}: ${sample.headers[n]}`).join('\n');
      for (const s of detectGatewaySignatures(text)) hints.add(s.label);
      const server = sample.headers.server ?? null;
      const kv = { 官方特征头: official.length ? official.join('、') : '（一个都没有）', 网关或中间层痕迹: hints.size ? [...hints].join('、') : '（未发现）', Server: server ?? '（无）', 全部响应头: names.join('、') };
      t.shared.data.headerHints = [...hints];
      const parts = [];
      parts.push(official.length ? `保留了 ${official.length} 个官方特征头` : '没有任何官方特征头（响应头是网关自己生成的）');
      if (hints.size) parts.push(`发现 ${[...hints].join('、')} 的痕迹`);
      return t.info(`${parts.join('；')}。`, { kv, metrics: { officialHeaders: official.length } });
    },
  },

  {
    id: 'connect.errors',
    group: 'connect',
    title: '报错形态',
    desc: '故意发两个非法请求（不存在的模型名、空消息列表），看网关怎么报错。官方接口会返回 4xx 和该协议固定格式的错误体；返回 200、5xx、HTML 页面或别的协议的错误格式，都说明中间有东西改写过。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 2, tin: 30, tout: 20 },
    async run(t) {
      const bogus = `relaylens-no-such-model-${nonce(4)}`;
      const [r1, r2] = await Promise.all([
        t.call({ messages: userText('Reply with exactly: OK'), maxTokens: 32 }, { model: bogus, label: '不存在的模型', adapt: false, retries: 0, expectError: true, oracle: { kind: 'plain', text: 'OK' } }),
        t.call({ messages: [], maxTokens: 32 }, { label: '空消息列表', adapt: false, retries: 0, expectError: true, oracle: { kind: 'plain', text: 'OK' } }),
      ]);
      const wantShape = { anthropic: 'anthropic', 'openai-chat': 'openai', 'openai-responses': 'openai', gemini: 'gemini' }[t.protocol];
      const samples = (t.shared.data.errorSamples ??= []);
      const judge = (r, label) => {
        if (r.ok) return { label, state: 'accepted', text: `HTTP 200，被当成正常请求处理（返回型号 ${r.response.model ?? '—'}）`, ok: false };
        // 5xx 且没有可读的错误说明才算临时故障；带着明确说明的 5xx 是网关把 4xx 改写了
        if (r.netError || [408, 425, 429].includes(r.status) || (r.status >= 500 && ['html', 'empty', 'text'].includes(r.error?.shape))) return { label, state: 'unknown', text: failureText(r), ok: null };
        const e = r.error;
        samples.push({ label, status: e.status, shape: e.shape, type: e.type, message: e.message, raw: e.raw });
        const problems = [];
        if (e.status >= 500) problems.push(`状态码是 ${e.status}（应为 4xx）`);
        if (e.shape !== wantShape) problems.push(`错误体是 ${e.shape} 格式（应为 ${wantShape}）`);
        if (/[一-鿿]/.test(e.message ?? '')) problems.push('报错被改写成了中文');
        if (e.gatewayTail || e.shape === 'newapi') problems.push('带有 new-api / one-api 网关的标记');
        return { label, state: problems.length ? 'altered' : 'native', text: `HTTP ${e.status} · ${e.type ?? '—'} · ${clip(e.message, 100)}`, problems, ok: problems.length === 0 };
      };
      const items = [judge(r1, '不存在的模型'), judge(r2, '空消息列表')];
      const table = { head: ['非法请求', '网关的反应', '判定'], rows: items.map((i) => [i.label, i.text, i.ok === null ? '无法判定' : i.ok ? '✓ 官方形态' : `✗ ${i.state === 'accepted' ? '被放行' : i.problems.join('；')}`]) };
      const judged = items.filter((i) => i.ok !== null);
      if (!judged.length) return t.error('两个请求都遇到了上游临时故障，无法判定报错形态。', { table, transient: true });
      const good = judged.filter((i) => i.ok).length;
      const x = { table, score: good / judged.length, metrics: { errorNative: good, unknownModelAccepted: items[0].state === 'accepted' } };
      if (items[0].state === 'accepted')
        return t.fail(`不存在的模型名 ${bogus} 也能调通：网关会把不认识的型号悄悄映射到别的模型上。你填错型号、或者某个型号下线后，拿到的会是替代品而不是报错。`, {
          ...x,
          score: Math.min(x.score, 0.3),
          finding: { tone: 'warn', text: '不存在的模型名也能调通：网关会把未知型号悄悄映射到别的模型' },
        });
      if (good === judged.length) return t.pass('非法请求得到的是该协议官方格式的 4xx 报错。', x);
      return t.warn(`报错不是官方原样返回的：${judged.filter((i) => !i.ok).map((i) => `${i.label}——${i.state === 'accepted' ? '被放行' : i.problems.join('、')}`).join('；')}。`, x);
    },
  },
];
