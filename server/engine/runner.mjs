// 检测任务的调度：预检与协议探测 → 并行跑探针 → （可选）官方对照组 → 反作弊 → 评分 → 出报告。
import { randomBytes } from 'node:crypto';
import { UpstreamClient, Limiter, traceOf } from '../upstream/client.mjs';
import { PROTOCOLS, PROTOCOL_LABELS } from '../upstream/endpoints.mjs';
import { detectGatewaySignatures } from '../upstream/errors.mjs';
import { resolveFamily } from './families.mjs';
import { Rng, randomSeed } from '../util/rng.mjs';
import { Task, failureText, isTransient } from './task.mjs';
import { ALL_PROBES, LAB_PROBES } from '../probes/index.mjs';
import { compareDrawings } from '../probes/draw.mjs';
import { SUITE_LEVEL, VERSION, SCORING_VERSION, DIMENSIONS, LABS, STATUS_LABEL } from './defs.mjs';
import { buildScore, applyControl } from './scoring.mjs';
import { settleDrawVerdict } from './lab-verdict.mjs';
import { crossProbeSignals } from './anticheat.mjs';
import { percentile } from '../lib/answers.mjs';
import { judgeGeneric, CONFIDENCE_LABEL } from '../lib/channel.mjs';

/** 某个套餐 / 维度选择下要跑哪些探针。suite='draw' 是"绘图对比"：只跑实验项，only 可以再从中挑几项。 */
export function selectProbes(suite = 'standard', groups = null, only = null) {
  if (suite === 'draw') return LAB_PROBES.filter((d) => d.group === 'draw' && (!only?.length || only.includes(d.id)));
  const level = SUITE_LEVEL[suite] ?? 1;
  const allow = groups?.length ? new Set(groups) : null;
  return ALL_PROBES.filter((d) => SUITE_LEVEL[d.level] <= level && (!allow || allow.has(d.group)));
}

/** 预估消耗（请求数与 token），给前端的"大约要花多少"提示用。 */
export function estimateCost(suite, groups = null, only = null) {
  const defs = selectProbes(suite, groups, only);
  const sum = (k) => defs.reduce((a, d) => a + (d.cost?.[k] ?? 0), 0);
  return { probes: defs.length, requests: sum('req') + 1, inputTokens: sum('tin'), outputTokens: sum('tout') };
}

function makeContext(cfg, role, signal) {
  const family = resolveFamily(cfg.model);
  const client = new UpstreamClient({
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    model: cfg.model,
    family,
    concurrency: cfg.concurrency ?? 4,
    timeoutMs: (cfg.timeoutSec ?? 180) * 1000,
    extraHeaders: cfg.headers,
    userAgent: cfg.userAgent || undefined,
    allowPrivate: cfg.allowPrivate,
    insecureTLS: cfg.insecureTLS,
    oracle: cfg.oracle,
    signal,
  });
  return { role, client, family, shared: { data: {}, calls: [] }, media: {} };
}

/** 依次尝试各协议，找到第一个能用的。 */
async function detectProtocol(ctx, wanted) {
  const { client, family } = ctx;
  const order = wanted && wanted !== 'auto' ? [wanted] : [...new Set([client.info.hint, family.nativeProtocol, 'openai-chat', 'anthropic', 'openai-responses', 'gemini'].filter((p) => PROTOCOLS.includes(p)))];
  const attempts = [];
  for (const protocol of order) {
    const r = await client.call(
      { messages: [{ role: 'user', content: 'Reply with exactly: OK' }], maxTokens: 32 },
      { protocol, label: `预检（${PROTOCOL_LABELS[protocol]}）`, retries: 1, timeoutMs: Math.min(client.timeoutMs, 60000), oracle: { kind: 'plain', text: 'OK' } },
    );
    attempts.push({ protocol, label: PROTOCOL_LABELS[protocol], ok: r.ok, status: r.status || null, error: r.ok ? null : failureText(r), net: r.netError?.kind ?? null, trace: traceOf(r) });
    if (r.ok) {
      client.protocol = protocol;
      return { ok: true, protocol, result: r, attempts };
    }
    // 连都连不上，就不用再换协议试了
    if (r.netError && ['dns', 'connect', 'tls', 'blocked', 'invalid_url', 'aborted'].includes(r.netError.kind)) break;
  }
  return { ok: false, attempts };
}

function preflightFailureReason(attempts) {
  const a = attempts.find((x) => x.status === 401 || x.status === 403) ?? attempts.find((x) => x.status === 402) ?? attempts.find((x) => x.net) ?? attempts.find((x) => x.status === 429) ?? attempts.find((x) => x.status >= 500) ?? attempts[0];
  if (!a) return '没有可尝试的协议';
  if (a.status === 401 || a.status === 403) return `密钥无效或没有权限（${a.error}）`;
  if (a.status === 402) return `账户余额不足（${a.error}）`;
  if (a.net === 'blocked') return `目标地址不允许访问：${a.error}`;
  if (a.net) return `连不上目标网关：${a.error}`;
  if (a.status === 429) return `网关一直在限流（${a.error}）`;
  if (attempts.length > 1) return `四种协议都没有调通。最接近成功的一次：${a.label} → ${a.error}`;
  return `${a.label} 调用失败：${a.error}`;
}

function gateReason(def, t) {
  if (def.protocols && !def.protocols.includes(t.protocol)) return `这一项只适用于 ${def.protocols.map((p) => PROTOCOL_LABELS[p]).join(' / ')} 协议（当前是 ${PROTOCOL_LABELS[t.protocol]}）。`;
  if (def.vendors && !def.vendors.includes(t.family.vendor)) return `这一项只适用于 ${def.vendors.join(' / ')} 的模型。`;
  return def.needs?.(t) ?? null;
}

async function runOne(ctx, def, seedRng, config, emit) {
  const t = new Task({ def, client: ctx.client, family: ctx.family, rng: seedRng.fork(def.id), config, shared: ctx.shared, role: ctx.role, media: ctx.media });
  const t0 = Date.now();
  emit({ type: 'probe', role: ctx.role, id: def.id, state: 'running' });
  let out;
  try {
    if (ctx.client.signal?.aborted) out = t.error('检测已取消');
    else {
      const gate = gateReason(def, t);
      out = gate ? t.skip(gate) : await def.run(t);
    }
  } catch (e) {
    if (ctx.client.signal?.aborted) out = t.error('检测已取消');
    else {
      console.error(`[probe ${def.id}]`, e);
      out = t.error(`探针内部错误：${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  if (!out || !STATUS_LABEL[out.status]) out = t.error('探针没有返回有效结论');
  const { status, summary, score, finding, critical, ...rest } = out;
  const result = {
    id: def.id,
    group: def.group,
    title: def.title,
    desc: def.desc,
    level: def.level,
    weight: def.weight,
    severity: def.severity,
    status,
    score: ['pass', 'warn', 'fail'].includes(status) ? (typeof score === 'number' ? Math.round(score * 100) / 100 : { pass: 1, warn: 0.5, fail: 0 }[status]) : null,
    summary,
    finding: finding ?? null,
    critical: Boolean(critical),
    ...rest,
    requests: t.requests,
    omittedRequests: t.omitted,
    images: t.images,
    durationMs: Date.now() - t0,
    tokens: t.tokens,
    requestCount: t.requestCount,
  };
  emit({ type: 'probe', role: ctx.role, id: def.id, state: 'done', status, summary, durationMs: result.durationMs });
  return result;
}

/** 按依赖关系并行跑一组探针。标了 last 的（稳定性统计）等其余全部结束后再跑。 */
async function runProbes(ctx, defs, seedRng, config, emit) {
  const pool = new Limiter(Math.max(3, (config.concurrency ?? 4) + 2));
  const results = new Map();
  const gates = new Map(defs.map((d) => [d.id, Promise.withResolvers()]));
  const launch = (list) =>
    Promise.all(
      list.map(async (def) => {
        await Promise.all((def.after ?? []).map((id) => gates.get(id)?.promise));
        try {
          results.set(def.id, await pool.run(() => runOne(ctx, def, seedRng, config, emit)));
        } finally {
          gates.get(def.id).resolve();
        }
      }),
    );
  await launch(defs.filter((d) => !d.last));
  await launch(defs.filter((d) => d.last));
  return defs.map((d) => results.get(d.id)).filter(Boolean);
}

const DEDICATED_CHANNEL_KINDS = new Set(['claude', 'deepseek', 'gpt', 'kimi']);

/**
 * 渠道判定的结论提到报告顶层（列表页和排行榜直接用）。
 * 专用探针（claude / deepseek / gpt / kimi）优先，其次 generic 兜底；没有结论时返回 null，由 fallbackChannel 补位。
 */
export function channelOf(probes) {
  const list = (probes ?? []).filter((p) => p.channel && !['skip', 'error'].includes(p.status));
  const pick = list.find((p) => DEDICATED_CHANNEL_KINDS.has(p.channel.kind)) ?? list.find((p) => p.channel.kind === 'generic') ?? list[0];
  const c = pick?.channel;
  if (!c) return null;
  const out = { kind: c.kind, key: c.key, label: c.label, short: c.short, tone: c.tone, confidence: c.confidence, confidenceLabel: c.confidenceLabel };
  for (const k of ['status', 'channelMode', 'serviceTier', 'thirdParty']) if (c[k] !== undefined && c[k] !== null) out[k] = c[k];
  return out;
}

/**
 * 没有渠道探针给出结论时的兜底（预检失败、渠道探针未选中或全部失败）：
 * 也只报告协议层事实，不伪造官方 Key 结论，保证报告顶层 channel 永远非空。
 */
export function fallbackChannel(client, family, pre = null, protocol = null) {
  const facts = {
    protocol: pre?.protocol ?? protocol ?? client?.protocol ?? null,
    vendor: family?.vendor,
    vendorLabel: family?.vendorLabel,
    familyLabel: family?.label,
    requestedModel: client?.model ?? null,
    returnedModel: pre?.model ?? null,
    id: pre?.id ?? null,
    headers: Object.keys(pre?.headers ?? {}).map((k) => k.toLowerCase()),
    host: client?.info?.host ?? null,
  };
  const v = judgeGeneric(facts);
  return { kind: 'generic', key: v.key, label: v.label, short: v.short, tone: v.tone, confidence: v.confidence, confidenceLabel: CONFIDENCE_LABEL[v.confidence] };
}

function summarizeClient(ctx) {
  const st = ctx.client.stats;
  const texts = [];
  for (const h of ctx.client.headerSamples) texts.push(Object.entries(h.headers).map(([k, v]) => `${k}: ${v}`).join('\n'));
  for (const c of ctx.shared.calls) if (c.errorText) texts.push(c.errorText);
  return {
    usage: {
      requests: st.requests,
      ok: st.ok,
      httpErrors: st.httpErrors,
      netErrors: st.netErrors,
      retries: st.retries,
      rateLimited: st.rateLimited,
      serverErrors: st.serverErrors,
      timeouts: st.timeouts,
      inputTokens: st.inputTokens,
      outputTokens: st.outputTokens,
      byStatus: st.byStatus,
    },
    performance: {
      latencyP50: Math.round(percentile(st.latencies, 0.5) ?? 0) || null,
      latencyP95: Math.round(percentile(st.latencies, 0.95) ?? 0) || null,
      ttftP50: Math.round(percentile(st.ttfts, 0.5) ?? 0) || null,
      samples: st.latencies.length,
    },
    gateway: {
      signatures: detectGatewaySignatures(texts.join('\n')),
      quirks: ctx.client.quirkLog.map((q) => ({ protocol: q.protocol, label: q.label, trigger: q.trigger })),
      authMode: ctx.client.authMode[ctx.client.protocol] ?? null,
      tls: ctx.client.tls,
      remote: ctx.client.remote,
    },
  };
}

/**
 * 执行一次完整检测。
 *
 * @param {object} config
 *   baseUrl, apiKey, model, protocol('auto'|…), suite, groups?, concurrency?, timeoutSec?, headers?, userAgent?,
 *   control?: {baseUrl, apiKey, model?, protocol?}, allowPrivate?, insecureTLS?, oracle?, seed?, signal?, maxDurationSec?
 * @param {{onEvent?: (e: object) => void}} [hooks]
 * @returns {Promise<object>} 报告（未封印；由调用方封印并落盘）
 */
export async function runAudit(config, hooks = {}) {
  const startedAt = Date.now();
  const id = config.id ?? randomBytes(12).toString('hex');
  const seed = config.seed ?? randomSeed();
  const seedRng = new Rng(seed);
  const suite = config.suite === 'draw' || SUITE_LEVEL[config.suite] != null ? config.suite : 'standard';
  const dimensions = suite === 'draw' ? LABS : DIMENSIONS;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  config.signal?.addEventListener('abort', onAbort, { once: true });
  if (config.signal?.aborted) controller.abort();
  const deadline = setTimeout(() => controller.abort(), (config.maxDurationSec ?? 1800) * 1000);
  const emit = (e) => {
    try {
      hooks.onEvent?.(e);
    } catch {
      /* 进度回调出错不能影响检测 */
    }
  };

  const target = makeContext(config, 'target', controller.signal);
  const base = {
    id,
    version: VERSION,
    scoringVersion: SCORING_VERSION,
    createdAt: new Date(startedAt).toISOString(),
    suite,
    seed,
    target: {
      baseUrl: target.client.info.base,
      host: target.client.info.host,
      secure: target.client.info.secure,
      model: config.model,
      protocol: null,
      protocolLabel: null,
      requestedProtocol: config.protocol ?? 'auto',
      family: { vendor: target.family.vendor, vendorLabel: target.family.vendorLabel, label: target.family.label, tier: target.family.tier ?? null, known: target.family.known },
    },
    control: null,
  };

  try {
    // ── 1. 预检 ───────────────────────────────────────────────────────────────
    emit({ type: 'stage', stage: 'preflight', text: '预检：连通性与协议探测' });
    const pre = await detectProtocol(target, config.protocol);
    if (!pre.ok) {
      const cancelled = controller.signal.aborted;
      const reason = cancelled ? '检测已取消' : preflightFailureReason(pre.attempts);
      const scored = buildScore([], [], { failed: reason });
      return {
        ...base,
        status: cancelled ? 'cancelled' : 'failed',
        failure: { reason, attempts: pre.attempts },
        ...scored,
        channel: fallbackChannel(target.client, target.family, null, null),
        comparison: null,
        probes: [],
        ...summarizeClient(target),
        media: {},
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
      };
    }
    const r0 = pre.result;
    base.target.protocol = pre.protocol;
    base.target.protocolLabel = PROTOCOL_LABELS[pre.protocol];
    target.shared.data.protocolAttempts = pre.attempts;
    target.shared.data.preflight = {
      protocol: pre.protocol,
      id: r0.response.id,
      model: r0.response.model,
      usage: r0.response.usage,
      headers: r0.headers,
      validateIssues: r0.validateIssues,
      keys: r0.json && typeof r0.json === 'object' ? Object.keys(r0.json) : [],
      timing: r0.timing,
      trace: traceOf(r0),
    };

    // ── 2. 探针 ───────────────────────────────────────────────────────────────
    const defs = selectProbes(suite, config.groups, config.only);
    emit({ type: 'stage', stage: 'probes', text: `开始检测（${defs.length} 项）`, protocol: pre.protocol });
    const probes = await runProbes(target, defs, seedRng, config, emit);

    // ── 3. 官方对照组 ─────────────────────────────────────────────────────────
    let comparison = null;
    if (config.control?.baseUrl && config.control?.apiKey && !controller.signal.aborted) {
      emit({ type: 'stage', stage: 'control', text: '对照组：用同一套题检测官方接口' });
      const cc = { ...config, ...config.control, model: config.control.model || config.model, headers: config.control.headers, userAgent: config.control.userAgent };
      const control = makeContext(cc, 'control', controller.signal);
      base.control = { host: control.client.info.host, model: cc.model, protocol: null, ok: false, error: null };
      try {
        const cpre = await detectProtocol(control, config.control.protocol);
        if (!cpre.ok) {
          base.control.error = preflightFailureReason(cpre.attempts);
        } else {
          base.control.protocol = cpre.protocol;
          base.control.ok = true;
          const cr = cpre.result;
          control.shared.data.protocolAttempts = cpre.attempts;
          control.shared.data.preflight = { protocol: cpre.protocol, id: cr.response.id, model: cr.response.model, usage: cr.response.usage, headers: cr.headers, validateIssues: cr.validateIssues, keys: Object.keys(cr.json ?? {}), timing: cr.timing, trace: traceOf(cr) };
          // 同一个随机种子 → 同一套图片和题目，两边的结果才可比
          const ran = new Set(probes.filter((p) => p.status !== 'skip').map((p) => p.id));
          const cdefs = defs.filter((d) => d.comparable && ran.has(d.id));
          const cprobes = await runProbes(control, cdefs, seedRng, { ...cc, suite }, emit);
          // 两边在"同一批题"上的各维度得分（豁免生效之前算，反映的是原始表现）
          const paired = new Set(cprobes.map((p) => p.id));
          const mine = buildScore(probes.filter((p) => paired.has(p.id)), [], { dimensions }).dimensions;
          const theirs = buildScore(cprobes, [], { dimensions }).dimensions;
          compareDrawings(probes, cprobes);
          comparison = applyControl(probes, cprobes);
          comparison.dimensions = suite === 'draw' ? [] : mine.map((d, i) => ({ id: d.id, title: d.title, target: d.score, control: theirs[i].score })).filter((d) => d.target != null && d.control != null);
          // 对照组画的图也留进报告，和目标站的并排展示
          Object.assign(target.media, control.media);
          const cs = summarizeClient(control);
          base.control.usage = cs.usage;
          base.control.performance = cs.performance;
        }
      } finally {
        control.client.destroy();
      }
    }

    // ── 4. 反作弊、评分 ───────────────────────────────────────────────────────
    emit({ type: 'stage', stage: 'scoring', text: '汇总证据并评分' });
    const signals = [...crossProbeSignals(target.shared.calls), ...probes.flatMap((p) => (p.signals ?? []).map((s) => ({ ...s, probe: p.id, dimension: p.group, fromProbe: true })))];
    // 探针自己报告的信号已经体现在它的 finding 里，这里只把跨探针的信号加进发现列表
    const scored = buildScore(probes, signals.filter((s) => !s.fromProbe), { dimensions });
    if (suite === 'draw') settleDrawVerdict(scored, { probes, control: base.control });
    const cancelled = controller.signal.aborted;
    return {
      ...base,
      status: cancelled ? 'cancelled' : 'done',
      failure: null,
      ...scored,
      channel: channelOf(probes) ?? fallbackChannel(target.client, target.family, target.shared.data.preflight),
      signals,
      comparison,
      probes,
      ...summarizeClient(target),
      media: target.media,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(deadline);
    config.signal?.removeEventListener('abort', onAbort);
    target.client.destroy();
  }
}

export { DIMENSIONS };
