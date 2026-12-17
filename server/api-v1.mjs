// 公共检测 API（/api/v1）、单问单答（/api/ask）与已存报告验真（GET /api/verify/:id）。
//
// 设计要点：
//   - 公共 API 的检测走和网页端同一套任务队列 / 引擎，但强制 publish:false、meta.source='api'、
//     固定保留 30 天；不进全站报告，也不出现在公开列表里。
//   - 每个 IP 每 60 秒只能创建 1 次（轮询、验真、OpenAPI 都不计数）；/api/ask 每 IP 每分钟 10 次。
//   - 请求体里的 API Key 只进入任务对象（内存），任务结束即清除；不落盘、不进日志、错误信息不回显。
//   - 证书的签章就是报告的封印（seal.mac）；verify_url 指向验真中心 `#/verify?id=…&sig=…`。
import { DIMENSIONS, DIMENSION_BY_ID, VERSION } from './engine/defs.mjs';
import { PROTOCOLS, PROTOCOL_LABELS } from './upstream/endpoints.mjs';
import { UpstreamClient } from './upstream/client.mjs';
import { resolveFamily } from './engine/families.mjs';
import { selectProbes } from './engine/runner.mjs';
import { redactReport } from './redact.mjs';
import { verifySeal } from './engine/seal.mjs';
import { ID_RE } from './store.mjs';
import { buildCert, certNoOf, siteRootOf } from './cert.mjs';
import { Problem, readJson, sendJson } from './web/http.mjs';
import { parseJobInput, endpoint as parseEndpoint, apiKey as parseApiKey, modelName as parseModelName } from './jobs.mjs';

export const API_VERSION = 'v1';

/** 公共 API 暴露的检测板块（顺序固定；与目标站一致，另外支持直接传现有维度 id）。 */
export const API_SECTIONS = ['fingerprint', 'injection', 'cache', 'tools', 'web', 'knowledge', 'token_inflation', 'thinking', 'deepseek_official', 'kimi_kvv', 'gpt_official', 'iq', 'vision'];

/** 板块 → 现有检测维度。 */
export const SECTION_TO_DIMENSION = {
  fingerprint: 'identity',
  injection: 'billing',
  cache: 'billing',
  tools: 'capability',
  web: 'capability',
  knowledge: 'identity',
  token_inflation: 'billing',
  thinking: 'capability',
  deepseek_official: 'connect',
  kimi_kvv: 'connect',
  gpt_official: 'connect',
  iq: 'identity',
  vision: 'vision',
};

/** 引擎里有、但公共 API 没单列为板块的维度：可以直接传维度 id 来选。 */
export const EXTRA_DIMENSIONS = ['animation', 'stream', 'stability', 'security'];

/** 传给 sections 的所有合法取值（板块 + 现有维度 id）。 */
export const SECTION_ENUM = [...new Set([...API_SECTIONS, ...DIMENSIONS.map((d) => d.id)])];

/** preset → 现有套餐。 */
export const PRESET_SUITE = { fast: 'quick', standard: 'standard', deep: 'deep' };

/** 公共 API 报告固定保留 30 天，不进全站报告。 */
export const API_TTL_DAYS = 30;

/** 频率限制：创建检测每 IP 60 秒 1 次；单问单答每 IP 每分钟 10 次。 */
export const API_AUDIT_LIMIT = 1;
export const API_AUDIT_WINDOW_MS = 60_000;
export const ASK_LIMIT = 10;
export const ASK_WINDOW_MS = 60_000;
export const ASK_MAX_TOKENS = 2048;

/** 只适用于特定厂商的专项板块：模型不匹配时跳过并在 skipped 里说明。 */
export const SPECIAL_GATES = {
  thinking: { vendor: 'anthropic', reason: '思维链回传只适用于 claude- 前缀模型，已跳过' },
  deepseek_official: { vendor: 'deepseek', reason: 'DeepSeek 原厂鉴定只适用于 deepseek- 前缀模型，已跳过' },
  kimi_kvv: { vendor: 'moonshot', reason: 'Kimi KVV 校验只适用于 kimi- / moonshot- 前缀模型，已跳过' },
  gpt_official: { vendor: 'openai', reason: 'GPT 官方协议校验只适用于 gpt- / o1 / o3 / o4 / codex- 模型，已跳过' },
};

const PROTOCOL_ALIAS = {
  auto: 'auto',
  anthropic: 'anthropic',
  'openai-chat': 'openai-chat',
  chat: 'openai-chat',
  openai: 'openai-chat',
  'openai-responses': 'openai-responses',
  responses: 'openai-responses',
  gemini: 'gemini',
};

const ALL_PROTOCOLS = ['auto', ...PROTOCOLS];
const EFFORTS = ['low', 'medium', 'high', 'max', 'xhigh'];
const API_SUITE_LABEL = { quick: '快速体检', standard: '标准检测', deep: '深度审计' };

const API_INDEX = new Map(API_SECTIONS.map((id, i) => [id, i]));
const DIMENSION_INDEX = new Map(DIMENSIONS.map((d, i) => [d.id, i]));

/** 排序：先按 API 板块顺序，再按现有维度顺序。 */
const tokenRank = (tok) => (API_INDEX.has(tok) ? API_INDEX.get(tok) : 100 + (DIMENSION_INDEX.get(tok) ?? 99));

function trimText(v, name, max) {
  if (typeof v !== 'string') throw new Problem(400, `${name}不能为空`);
  const s = v.trim();
  if (!s) throw new Problem(400, `${name}不能为空`);
  if (s.length > max) throw new Problem(400, `${name}太长（最多 ${max} 个字符）`);
  // 允许换行和制表符（提示词可能是多行的），但拒绝其它不可见控制字符
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) throw new Problem(400, `${name}里有不可见的控制字符`);
  return s;
}

function optionalText(v, name, max) {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string') throw new Problem(400, `${name}必须是字符串`);
  return trimText(v, name, max);
}

/** 校验协议字段（接受 chat / openai / responses 这些常见别名）。 */
export function protocolOf(raw) {
  if (raw === undefined || raw === null || raw === '') return 'auto';
  const s = String(raw).trim().toLowerCase();
  const p = PROTOCOL_ALIAS[s];
  if (!p) throw new Problem(400, `protocol 只能是 ${ALL_PROTOCOLS.join(' / ')}（也接受 chat、openai、responses）`);
  return p;
}

/** preset → suite；不给 preset 时沿用 standard。 */
export function suiteOf(raw) {
  if (raw === undefined || raw === null || raw === '') return 'standard';
  const s = String(raw).trim().toLowerCase();
  if (!PRESET_SUITE[s]) throw new Problem(400, 'preset 只能是 fast / standard / deep');
  return PRESET_SUITE[s];
}

/**
 * 解析 sections：省略 / all → 全量检测（跑全部维度）；数组 → 板块或维度 id 的列表。
 * @returns {{mode: 'all'|'list', tokens: string[]}} tokens 是规范化排序后的合法取值
 */
export function normalizeSections(raw) {
  const all = { mode: 'all', tokens: [...API_SECTIONS] };
  if (raw === undefined || raw === null) return all;
  if (typeof raw === 'string') {
    if (raw.trim() === '' || raw.trim() === 'all') return all;
    throw new Problem(400, 'sections 只能是 all 或检测项数组');
  }
  if (!Array.isArray(raw)) throw new Problem(400, 'sections 只能是 all 或检测项数组');
  if (!raw.length) throw new Problem(400, '至少选择一个检测项');
  const list = raw.map((v) => (typeof v === 'string' ? v.trim() : ''));
  if (list.some((s) => !s)) throw new Problem(400, 'sections 里有无效的检测项');
  if (list.length === 1 && list[0] === 'all') return all;
  if (list.includes('all')) throw new Problem(400, 'sections 只能是 all 或检测项数组');
  const set = new Set();
  for (const tok of list) {
    if (!API_INDEX.has(tok) && !DIMENSION_INDEX.has(tok)) throw new Problem(400, `未知检测项：${tok.slice(0, 40)}`);
    set.add(tok);
  }
  return { mode: 'list', tokens: [...set].sort((a, b) => tokenRank(a) - tokenRank(b)) };
}

/** 按模型厂商过滤专项板块：不适用的放进 skipped，不参与本次检测。 */
export function gateSections(tokens, model) {
  const family = resolveFamily(model);
  const selected = [];
  const skipped = [];
  for (const tok of tokens) {
    const gate = SPECIAL_GATES[tok];
    if (gate && family.vendor !== gate.vendor) {
      skipped.push({ id: tok, reason: gate.reason });
      continue;
    }
    selected.push(tok);
  }
  return { selected, skipped, family };
}

const dimensionOf = (tok) => SECTION_TO_DIMENSION[tok] ?? tok;

/**
 * @param {{config: object, store: import('./store.mjs').ReportStore, jobs: import('./jobs.mjs').JobManager, sealKey: Buffer, limiter: import('./web/limits.mjs').RateLimiter, siteUrlOf: (req: object) => string|null}} deps
 */
export function createPublicApi({ config, store, jobs, sealKey, limiter, siteUrlOf }) {
  /** 站点根：PUBLIC_URL → 受信反代按请求推断 → 空串（相对地址）。 */
  const rootOf = (req) => siteRootOf({ publicUrl: config.publicUrl, inferred: siteUrlOf?.(req) });

  /** 一份已落盘报告对应的证书；没跑完（或没有封印）时不签发。 */
  function certFor(req, doc) {
    const report = doc?.report ?? doc;
    const meta = doc?.meta ?? {};
    if (!report || report.status !== 'done') return null;
    const mac = report.seal?.mac;
    if (!mac) return null;
    return buildCert({ id: report.id, createdAt: report.createdAt, sig: mac, siteRoot: rootOf(req), siteName: config.siteName });
  }

  function metaView() {
    return {
      name: config.siteName,
      version: API_VERSION,
      engine: VERSION,
      description: '公共检测 API：提交一次检测，轮询结果，30 天内可查询并验真。检测结果不进入全站报告。',
      rate_limit: { limit: API_AUDIT_LIMIT, window_seconds: API_AUDIT_WINDOW_MS / 1000, scope: 'client_ip', counts: 'POST /api/v1/audits', polling_counts: false },
      ask_rate_limit: { limit: ASK_LIMIT, window_seconds: ASK_WINDOW_MS / 1000, scope: 'client_ip', counts: 'POST /api/ask' },
      sections: API_SECTIONS,
      section_dimensions: SECTION_TO_DIMENSION,
      dimensions: DIMENSIONS.map((d) => ({ id: d.id, title: d.title })),
      presets: ['fast', 'standard', 'deep'],
      docs: '/docs',
      openapi: '/api/v1/openapi.json',
      retention: `${API_TTL_DAYS}d`,
      public_feed: Boolean(config.publicFeed),
      history: false,
      source: 'api',
    };
  }

  /** 把已落盘报告整理成公共 API 的查询响应（report 一律是隐藏了接口地址的副本）。 */
  function auditView(req, report, meta) {
    const total = report.score?.total ?? null;
    const expiresAt = Date.parse(meta?.expiresAt ?? report.createdAt ?? 0);
    return {
      id: report.id,
      report_id: report.id,
      report_url: `/#/r/${report.id}`,
      status: report.status === 'done' ? 'done' : report.status === 'cancelled' ? 'cancelled' : 'failed',
      model: report.target?.model ?? null,
      created_at: report.createdAt ?? null,
      expires_at: Number.isFinite(expiresAt) ? Math.floor(expiresAt / 1000) : null,
      cert: certFor(req, { report, meta }),
      verdict: {
        // score = 实得总分，total = 满分（100）；没跑完或没有可判定项时为 null
        score: total,
        total: 100,
        level: report.verdict?.level ?? null,
        label: report.verdict?.label ?? null,
        headline: report.verdict?.headline ?? null,
        grade: report.score?.grade ?? null,
        coverage: report.score?.coverage ?? null,
        channel: report.channel ?? null,
      },
      report: redactReport(report, sealKey),
      probes: (report.probes ?? []).map((p) => ({ id: p.id, name: p.title ?? p.id, status: p.status, ms: p.durationMs ?? null })),
      error: report.status !== 'done' ? (report.failure?.reason ?? null) : null,
    };
  }

  /** 任务还在排队 / 运行 / 已取消时的查询响应：给进度，还没有报告和证书。 */
  function pendingView(job) {
    const expiresMs = job.expiresAt || job.createdAt + API_TTL_DAYS * 86_400_000;
    return {
      id: job.id,
      report_id: job.id,
      report_url: `/#/r/${job.id}`,
      status: job.status,
      model: job.input?.model ?? null,
      created_at: new Date(job.createdAt).toISOString(),
      expires_at: Math.floor(expiresMs / 1000),
      cert: null,
      verdict: null,
      report: null,
      probes: [...job.probes.values()].map((p) => ({ id: p.id, name: p.title, status: p.state === 'done' ? p.status : p.state, ms: null })),
      error: job.error ?? null,
    };
  }

  // ── POST /api/v1/audits ────────────────────────────────────────────────────
  async function createAudit(req, res, url, ip) {
    const body = await readJson(req);
    // 先校验模型名（板块过滤要看厂商），再解析 preset / sections
    const model = parseModelName(body.model, '模型名');
    const suite = suiteOf(body.preset);
    const ns = normalizeSections(body.sections);
    const gated = gateSections(ns.tokens, model);
    if (!gated.selected.length) {
      throw new Problem(400, `所选的检测项都不适用于这个模型（${gated.skipped.map((s) => s.id).join('、')}）`);
    }
    // 省略 sections / 传 all：全量检测（跑全部维度，相当于 standard 套餐的全部维度）——
    // 渠道判定、稳定性等没有单独作为 API 板块的维度也会跑；显式传数组时只跑映射到的维度。
    const allMode = ns.mode === 'all';
    // 被模型厂商过滤掉的专项不进 sections（列在 skipped 里）
    const tokens = gated.selected;
    const groups = allMode ? null : [...new Set(tokens.map(dimensionOf))].filter((d) => DIMENSION_BY_ID[d]);
    const parsed = parseJobInput(
      {
        baseUrl: body.base_url,
        apiKey: body.api_key,
        model,
        protocol: protocolOf(body.protocol),
        timeoutSec: body.timeout,
        suite,
        groups,
        publish: false,
        api: true,
      },
      { allowPrivate: config.allowPrivate, demoPersonas: {} },
    );
    // 这一组维度在所选套餐里有没有检测项
    const defs = selectProbes(parsed.suite, parsed.groups, parsed.only);
    if (!defs.length) throw new Problem(400, `所选的检测项在${API_SUITE_LABEL[parsed.suite] ?? parsed.suite}套餐里没有检测项`);
    // 被并发 / 队列上限挡回去的提交不消耗 60 秒的创建配额
    jobs.precheck(ip);
    const slot = limiter.take('api-audit', ip, API_AUDIT_LIMIT, API_AUDIT_WINDOW_MS);
    if (!slot.ok) throw new Problem(429, `公共检测每 60 秒只能提交 1 次，请 ${slot.retryAfterSec} 秒后再试。`, { retryAfter: slot.retryAfterSec });
    const { job } = jobs.create(parsed, ip);
    console.log(`[api] 创建公共检测 ${job.id}：套餐=${parsed.suite} 检测项=${tokens.length} 模型=${parsed.model}`);
    const expiresAt = Math.floor((job.createdAt + API_TTL_DAYS * 86_400_000) / 1000);
    return sendJson(res, 202, {
      id: job.id,
      report_id: job.id,
      // 已接受时的初始状态：任务可能已经开始跑，轮询时以 GET /api/v1/audits/:id 返回的 status 为准
      status: 'queued',
      sections: tokens,
      skipped: gated.skipped,
      poll_url: `/api/v1/audits/${job.id}`,
      report_url: `/#/r/${job.id}`,
      expires_at: expiresAt,
    });
  }

  // ── GET /api/v1/audits/:id ─────────────────────────────────────────────────
  async function getAudit(req, res, url, rawId) {
    const id = String(rawId ?? '').toLowerCase();
    const notFound = () => new Problem(404, '检测不存在或已过期（有效期 30 天）');
    if (!ID_RE.test(id)) throw notFound();
    // 1) 还在内存里的任务：只有 source='api' 的才给公共 API 查
    const job = jobs.get(id);
    if (job) {
      if (job.source !== 'api') throw notFound();
      const expiresMs = job.expiresAt || job.createdAt + API_TTL_DAYS * 86_400_000;
      if (expiresMs <= Date.now()) throw new Problem(410, '检测已超过 30 天有效期');
      if (job.reportId) {
        const doc = await store.get(id).catch(() => null);
        if (doc?.meta?.source === 'api' && doc.report) return sendJson(res, 200, auditView(req, doc.report, doc.meta));
      }
      return sendJson(res, 200, pendingView(job));
    }
    // 2) 落盘报告：重启或内存任务被清理之后照样能查
    const s = store.summary(id);
    if (!s) throw notFound();
    if (Date.parse(s.expiresAt) <= Date.now()) {
      if (s.source === 'api') {
        await store.remove(id).catch(() => {});
        throw new Problem(410, '检测已超过 30 天有效期');
      }
      throw notFound();
    }
    const doc = await store.get(id);
    if (!doc) throw notFound();
    if (doc.meta?.source !== 'api') throw new Problem(404, '没有这次公共 API 检测：它可能来自网页端，或不属于公共 API。');
    return sendJson(res, 200, auditView(req, doc.report, doc.meta));
  }

  // ── GET /api/verify/:id（或 /api/verify?id=…&sig=…）─────────────────────────
  async function verifyStored(req, res, url, seg) {
    const rawId = seg[1] ?? url.searchParams.get('id') ?? '';
    const id = String(rawId).trim().toLowerCase();
    const provided = String(url.searchParams.get('sig') ?? '').trim().toLowerCase();
    if (!id || !ID_RE.test(id)) {
      return sendJson(res, 400, { valid: false, reason: '检测 ID 无效', error: '检测 ID 无效', id: id || null, cert_no: null, sig: null, summary: null, sig_matches: null });
    }
    const running = (status) => status === 'queued' || status === 'running';
    const job = jobs.get(id);
    if (job && running(job.status)) {
      const reason = '检测尚未完成，暂未签发证书';
      return sendJson(res, 409, { valid: false, reason, error: reason, id, cert_no: null, sig: null, summary: null, sig_matches: null });
    }
    const s = store.summary(id);
    if (!s) {
      const reason = '报告不存在或已过期（有效期 30 天）';
      return sendJson(res, 404, { valid: false, reason, error: reason, id, cert_no: null, sig: null, summary: null, sig_matches: null });
    }
    const summaryOf = (row) => (row ? { model: row.model ?? null, score: row.total ?? null, label: row.label ?? null, createdAt: row.createdAt ?? null } : null);
    if (Date.parse(s.expiresAt) <= Date.now()) {
      const reason = '报告已超过 30 天有效期';
      return sendJson(res, 410, { valid: false, reason, error: reason, id, cert_no: certNoOf(id, s.createdAt), sig: null, summary: summaryOf(s), sig_matches: null });
    }
    const doc = await store.get(id);
    if (!doc) {
      const reason = '报告不存在或已过期（有效期 30 天）';
      return sendJson(res, 404, { valid: false, reason, error: reason, id, cert_no: null, sig: null, summary: null, sig_matches: null });
    }
    const report = doc.report;
    if (report.status !== 'done') {
      const reason = '检测尚未完成，暂未签发证书';
      return sendJson(res, 409, { valid: false, reason, error: reason, id, cert_no: null, sig: null, summary: summaryOf({ model: report.target?.model, total: report.score?.total, label: report.verdict?.label, createdAt: report.createdAt }), sig_matches: null });
    }
    const seal = verifySeal(report, sealKey);
    const mac = report.seal?.mac ?? null;
    let valid = Boolean(seal.valid);
    let reason = seal.reason;
    let sigMatches = null;
    if (provided) {
      sigMatches = Boolean(mac) && provided === String(mac).toLowerCase();
      if (!sigMatches) {
        valid = false;
        reason = '签章与报告记录不符：证书上的签章不是这份报告的，或报告被替换过';
      }
    }
    const cert = certFor(req, { report, meta: doc.meta });
    return sendJson(res, 200, {
      valid,
      reason,
      id: report.id,
      cert_no: cert?.cert_no ?? certNoOf(report.id, report.createdAt),
      sig: mac,
      summary: summaryOf({ model: report.target?.model, total: report.score?.total, label: report.verdict?.label, createdAt: report.createdAt }),
      sig_matches: sigMatches,
    });
  }

  // ── POST /api/ask：单问单答（不落盘、不记录密钥）─────────────────────────────
  async function ask(req, res, url, ip) {
    const body = await readJson(req);
    const baseUrl = parseEndpoint(body.base_url, '接口地址', config.allowPrivate);
    const apiKey = parseApiKey(body.api_key, 'API 密钥');
    const model = parseModelName(body.model, '模型名');
    const prompt = trimText(body.prompt, 'prompt', 16000);
    const system = optionalText(body.system, 'system', 16000);
    const protocol = protocolOf(body.protocol);
    let maxTokens = 1024;
    if (body.max_tokens !== undefined && body.max_tokens !== null) {
      const n = Number(body.max_tokens);
      if (!Number.isInteger(n) || n < 1 || n > ASK_MAX_TOKENS) throw new Problem(400, `max_tokens 应为 1～${ASK_MAX_TOKENS} 的整数`);
      maxTokens = n;
    }
    let effort = null;
    if (body.effort !== undefined && body.effort !== null && body.effort !== '') {
      effort = String(body.effort).trim().toLowerCase();
      if (!EFFORTS.includes(effort)) throw new Problem(400, 'effort 只能是 low / medium / high / max');
    }
    // 校验通过才记一次配额：参数错误不消耗每分钟的额度
    const slot = limiter.take('ask', ip, ASK_LIMIT, ASK_WINDOW_MS);
    if (!slot.ok) throw new Problem(429, `单问单答每分钟最多 ${ASK_LIMIT} 次，请 ${slot.retryAfterSec} 秒后再试。`, { retryAfter: slot.retryAfterSec });

    const family = resolveFamily(model);
    const client = new UpstreamClient({ baseUrl, apiKey, model, family, allowPrivate: config.allowPrivate, timeoutMs: 60_000 });
    const callReq = { messages: [{ role: 'user', content: prompt }], maxTokens, ...(system ? { system } : {}), ...(effort ? { effort, thinking: 'on' } : {}) };
    const order = protocol !== 'auto' ? [protocol] : [...new Set([client.info.hint, family.nativeProtocol, 'openai-chat', 'anthropic', 'openai-responses', 'gemini'].filter((p) => PROTOCOLS.includes(p)))];
    const t0 = Date.now();
    let last = null;
    let used = null;
    let result = null;
    try {
      for (const protocol of order) {
        const r = await client.call(callReq, { protocol, label: `单问单答（${PROTOCOL_LABELS[protocol] ?? protocol}）`, retries: 1, timeoutMs: 60_000 });
        last = r;
        if (r.ok) {
          used = protocol;
          result = r;
          break;
        }
        // 连都连不上，就不用再换协议试了
        const kind = r.netError?.kind;
        if (kind && ['dns', 'connect', 'tls', 'blocked', 'invalid_url', 'aborted'].includes(kind)) break;
      }
    } finally {
      client.destroy();
    }
    // 错误信息里绝不能带出密钥：客户端已脱敏，这里再兜一层
    const clean = (s) => String(s ?? '').split(apiKey).join('[密钥已隐藏]');
    if (!result) {
      const msg = last?.netError ? `连不上目标网关：${last.netError.message}` : last?.error?.message ? `HTTP ${last.status}：${String(last.error.message).slice(0, 300)}` : '目标网关没有返回可用的回答';
      return sendJson(res, 502, { ok: false, answer: '', thinking: '', usage: null, model, ms: Date.now() - t0, protocol: used, error: clean(msg) });
    }
    const resp = result.response ?? {};
    const u = resp.usage ?? null;
    const usage = u ? { input: u.input ?? null, output: u.output ?? null, total: u.total ?? null, cacheRead: u.cacheRead ?? null, cacheWrite: u.cacheWrite ?? null, reasoning: u.reasoning ?? null } : null;
    const thinking = (resp.thinking ?? []).map((t) => (typeof t?.text === 'string' ? t.text : '')).filter(Boolean).join('\n');
    return sendJson(res, 200, { ok: true, answer: clean(resp.text ?? ''), thinking: clean(thinking), usage, model: clean(resp.model ?? model), ms: Date.now() - t0, protocol: used });
  }

  /** 路由入口：处理 /api/v1*、POST /api/ask、GET /api/verify*。不归这里管的路径返回 false。 */
  async function handle(req, res, url, ip, seg, method) {
    if (seg[0] === 'v1') {
      if (seg.length === 1 && method === 'GET') return sendJson(res, 200, metaView());
      if (seg.length === 2 && seg[1] === 'openapi.json' && method === 'GET') return sendJson(res, 200, buildOpenApi(config));
      if (seg[1] === 'audits') {
        if (seg.length === 2 && method === 'POST') return createAudit(req, res, url, ip);
        if (seg.length === 3 && method === 'GET') return getAudit(req, res, url, seg[2]);
      }
      throw new Problem(404, '没有这个接口');
    }
    if (seg[0] === 'ask' && seg.length === 1 && method === 'POST') return ask(req, res, url, ip);
    if (seg[0] === 'verify' && method === 'GET') return verifyStored(req, res, url, seg);
    return false;
  }

  return { handle, certFor, metaView };
}

// ── OpenAPI 3.1 ──────────────────────────────────────────────────────────────

/** 生成 OpenAPI 3.1.0 文档（覆盖 /api/v1、/api/v1/audits、/api/v1/audits/{id}、/api/ask、/api/verify、/api/reports/{id}）。 */
export function buildOpenApi(config = {}) {
  const siteName = config.siteName || 'RelayLens';
  const errorSchema = {
    type: 'object',
    required: ['error'],
    properties: {
      error: { type: 'string', description: '人类可读的错误原因（不会包含 API Key）' },
      retry_after: { type: 'integer', description: '建议重试等待的秒数' },
    },
  };
  const errorResponse = (description, extra = {}) => ({
    description,
    headers: { 'Retry-After': { description: '建议等待的秒数', schema: { type: 'integer' } } },
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
    ...extra,
  });
  const jsonResponse = (description, ref) => ({ description, content: { 'application/json': { schema: { $ref: `#/components/schemas/${ref}` } } } });

  const sectionEnum = SECTION_ENUM;
  const statusEnum = ['queued', 'running', 'done', 'failed', 'cancelled'];

  const idParam = { name: 'id', in: 'path', required: true, description: '报告 / 检测编号（24 位小写十六进制）', schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } };
  const sigParam = { name: 'sig', in: 'query', required: false, description: '证书签章（报告封印 seal.mac）；传入后会核对是否与报告记录一致', schema: { type: 'string' } };

  return {
    openapi: '3.1.0',
    info: {
      title: `${siteName} 公共检测 API`,
      version: 'v1',
      description: [
        '面向脚本与编程 Agent 的异步检测 API。POST /api/v1/audits 提交一次检测，拿到 202 与 poll_url，轮询到 done / failed 后读取结论。',
        '频率：每个客户端 IP 每 60 秒只能创建 1 次检测；轮询、证书验真、OpenAPI 都不计数。单问单答 POST /api/ask 每 IP 每分钟 10 次。',
        '结果保留 30 天（重启不丢），可通过 report_url 在浏览器打开，或调用 /api/verify/{id} 校验已存报告封印与证书签章；不进入全站公开报告。',
        '鉴权：没有请求头令牌。上游 API Key 放在请求体的 api_key 字段里，不落盘、不进日志、错误信息不回显。',
      ].join('\n'),
    },
    servers: [{ url: '/', description: '当前站点根（相对地址，子路径部署同样可用）' }],
    tags: [
      { name: '公共检测', description: '创建检测、轮询结果、OpenAPI 规范' },
      { name: '单问单答', description: '直接向被测网关问一句，不落盘' },
      { name: '证书与验真', description: '证书元数据与报告封印校验' },
    ],
    paths: {
      '/api/v1': {
        get: {
          tags: ['公共检测'],
          operationId: 'getPublicMeta',
          summary: '服务信息：频率、板块、保留期、OpenAPI 地址',
          responses: {
            200: jsonResponse('服务信息', 'PublicMeta'),
          },
        },
      },
      '/api/v1/openapi.json': {
        get: {
          tags: ['公共检测'],
          operationId: 'getOpenApi',
          summary: '本 OpenAPI 3.1 文档',
          responses: {
            200: jsonResponse('OpenAPI 3.1.0 文档', 'OpenApiDocument'),
          },
        },
      },
      '/api/v1/audits': {
        post: {
          tags: ['公共检测'],
          operationId: 'createAudit',
          summary: '提交一次公共检测（202 Accepted，之后用 poll_url 轮询）',
          description: '每 IP 每 60 秒 1 次；被并发上限或队列满挡回去的提交不消耗配额。sections 省略或传 "all" 时跑全量检测（全部维度，含渠道判定）；显式传数组时按板块 → 维度映射运行。只适用于特定厂商的专项（thinking / deepseek_official / kimi_kvv / gpt_official）在不匹配的模型上会进入 skipped。结果固定保留 30 天、强制不公开。',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/AuditRequest' } } } },
          responses: {
            202: jsonResponse('已接受。用 poll_url 轮询，或把 report_url 在浏览器打开（30 天内有效）', 'AuditAccepted'),
            400: jsonResponse('参数不合法（缺少字段、接口地址被内网防护拦截、未知 sections、timeout 越界等）', 'Error'),
            413: jsonResponse('请求体太大（上限 64 KB）', 'Error'),
            415: jsonResponse('请求体必须是 application/json', 'Error'),
            429: errorResponse('超过频率限制（每 IP 60 秒 1 次）或该 IP 同时进行的检测已达上限；Retry-After 是秒'),
            503: errorResponse('排队中的检测太多，请稍后再试'),
          },
        },
      },
      '/api/v1/audits/{id}': {
        get: {
          tags: ['公共检测'],
          operationId: 'getAudit',
          summary: '轮询一次公共 API 检测（不消耗创建配额）',
          description: '支持还在内存里的 API 任务与已落盘报告（服务重启、内存任务清理后仍可查询）；非公共 API 来源（网页端提交）返回 404。',
          parameters: [idParam],
          responses: {
            200: jsonResponse('当前进度或最终结果', 'AuditStatus'),
            404: jsonResponse('检测不存在、已过期、或不是公共 API 提交的', 'Error'),
            410: jsonResponse('已超过 30 天有效期', 'Error'),
          },
        },
      },
      '/api/ask': {
        post: {
          tags: ['单问单答'],
          operationId: 'ask',
          summary: '单问单答：向被测网关发一条消息并返回回答（不落盘、不记录密钥）',
          description: '复用站点的内网防护（公开部署不允许访问内网地址）与上游客户端；不写磁盘、不进报告、不进日志。上游失败返回 502。每 IP 每分钟最多 10 次。',
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/AskRequest' } } } },
          responses: {
            200: jsonResponse('上游网关的回答', 'AskResponse'),
            400: jsonResponse('参数不合法（接口地址、密钥、模型名、prompt、effort 等）', 'Error'),
            413: jsonResponse('请求体太大（上限 64 KB）', 'Error'),
            415: jsonResponse('请求体必须是 application/json', 'Error'),
            429: errorResponse('单问单答请求过多；Retry-After 是秒'),
            502: jsonResponse('连不上目标网关、上游报错或没有拿到可用回答（error 字段给出原因）', 'AskResponse'),
          },
        },
      },
      '/api/verify/{id}': {
        get: {
          tags: ['证书与验真'],
          operationId: 'verifyReport',
          summary: '校验已存报告的封印与证书签章',
          description: '读取服务端保存的报告并校验 HMAC 封印；可带 sig 参数（证书 / 二维码里的签章），与报告 seal.mac 比对。也支持查询串写法：GET /api/verify?id=<id>&sig=<mac>。',
          parameters: [idParam, sigParam],
          responses: {
            200: jsonResponse('校验结果（valid 为 false 时 reason 说明原因）', 'VerifyResponse'),
            400: jsonResponse('检测 ID 无效', 'VerifyResponse'),
            404: jsonResponse('报告不存在或已过期', 'VerifyResponse'),
            409: jsonResponse('检测尚未完成，暂未签发证书', 'VerifyResponse'),
            410: jsonResponse('报告已超过 30 天有效期', 'VerifyResponse'),
          },
        },
      },
      '/api/verify': {
        get: {
          tags: ['证书与验真'],
          operationId: 'verifyReportByQuery',
          summary: '校验已存报告的封印（查询串写法：?id=…&sig=…）',
          parameters: [
            { name: 'id', in: 'query', required: true, description: '报告 / 检测编号（24 位小写十六进制）', schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } },
            sigParam,
          ],
          responses: {
            200: jsonResponse('校验结果', 'VerifyResponse'),
            400: jsonResponse('检测 ID 无效', 'VerifyResponse'),
            404: jsonResponse('报告不存在或已过期', 'VerifyResponse'),
            409: jsonResponse('检测尚未完成，暂未签发证书', 'VerifyResponse'),
            410: jsonResponse('报告已超过 30 天有效期', 'VerifyResponse'),
          },
        },
      },
      '/api/reports/{id}': {
        get: {
          tags: ['证书与验真'],
          operationId: 'getReportWithCert',
          summary: '读取报告（非所有者拿到隐藏地址的副本）及证书元数据 cert',
          parameters: [idParam],
          responses: {
            200: jsonResponse('报告与证书元数据', 'ReportResponse'),
            404: jsonResponse('没有这份报告', 'Error'),
          },
        },
      },
    },
    components: {
      schemas: {
        Error: errorSchema,
        OpenApiDocument: { type: 'object', description: 'OpenAPI 3.1.0 文档（本对象）', properties: { openapi: { type: 'string', const: '3.1.0' }, info: { type: 'object' }, paths: { type: 'object' } } },
        PublicMeta: {
          type: 'object',
          required: ['name', 'version', 'rate_limit', 'sections', 'docs', 'openapi', 'retention', 'public_feed'],
          properties: {
            name: { type: 'string', description: '站点名' },
            version: { type: 'string', description: 'API 版本，固定 v1' },
            engine: { type: 'string', description: '检测引擎版本' },
            description: { type: 'string' },
            rate_limit: {
              type: 'object',
              properties: { limit: { type: 'integer' }, window_seconds: { type: 'integer' }, scope: { type: 'string' }, counts: { type: 'string' }, polling_counts: { type: 'boolean' } },
            },
            ask_rate_limit: {
              type: 'object',
              properties: { limit: { type: 'integer' }, window_seconds: { type: 'integer' }, scope: { type: 'string' }, counts: { type: 'string' } },
            },
            sections: { type: 'array', items: { type: 'string', enum: API_SECTIONS } },
            section_dimensions: { type: 'object', additionalProperties: { type: 'string' }, description: '板块 → 现有检测维度' },
            dimensions: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' } } } },
            presets: { type: 'array', items: { type: 'string', enum: ['fast', 'standard', 'deep'] } },
            docs: { type: 'string', description: '接口文档地址（/docs 会 301 到前端 #/api）' },
            openapi: { type: 'string', description: '本规范地址' },
            retention: { type: 'string', description: '固定 30d' },
            public_feed: { type: 'boolean', description: '站点是否开启全站报告（公共 API 检测永远不进全站报告）' },
            history: { type: 'boolean', description: '固定 false' },
            source: { type: 'string', description: '固定 api' },
          },
        },
        AuditRequest: {
          type: 'object',
          required: ['base_url', 'api_key', 'model'],
          properties: {
            base_url: { type: 'string', format: 'uri', description: '上游网关地址；末尾可以有 /v1，也可以没有' },
            api_key: { type: 'string', description: '上游 API Key（只放在请求体里，不要放进请求头）' },
            model: { type: 'string', description: '要检测的模型名' },
            protocol: { type: 'string', enum: ALL_PROTOCOLS, default: 'auto', description: 'auto / anthropic / openai-chat / openai-responses / gemini；也接受 chat、openai、responses 别名' },
            timeout: { type: 'integer', minimum: 10, maximum: 600, default: 180, description: '单请求超时（秒）' },
            preset: { type: 'string', enum: ['fast', 'standard', 'deep'], description: 'fast → quick 套餐、standard → standard、deep → deep；省略时为 standard' },
            sections: {
              description: '省略或 "all" = 全量检测（全部维度）；数组 = 板块 / 现有维度 id 列表。板块映射：fingerprint→identity、injection→billing、cache→billing、tools→capability、web→capability、knowledge→identity、token_inflation→billing、thinking→capability、deepseek_official→connect、kimi_kvv→connect、gpt_official→connect、iq→identity、vision→vision；也接受 animation、stream、stability、security 等现有维度 id。',
              oneOf: [{ type: 'string', enum: ['all'] }, { type: 'array', minItems: 1, items: { type: 'string', enum: sectionEnum } }],
            },
            claude_deep: { type: 'boolean', description: '兼容字段：为 Claude 深度体检预留，当前接受但无额外效果' },
            force_cache: { type: 'boolean', description: '兼容字段：当前接受但无额外效果（缓存检测已含在 billing 维度）' },
            conversation: { type: 'boolean', description: '兼容字段：当前接受但无额外效果' },
          },
        },
        SkippedSection: {
          type: 'object',
          required: ['id', 'reason'],
          properties: { id: { type: 'string' }, reason: { type: 'string', description: '为什么跳过（例如该专项只适用于 claude- 前缀模型）' } },
        },
        AuditAccepted: {
          type: 'object',
          required: ['id', 'report_id', 'status', 'sections', 'skipped', 'poll_url', 'report_url', 'expires_at'],
          properties: {
            id: { type: 'string', description: '检测编号，也是报告编号' },
            report_id: { type: 'string', description: '与 id 相同' },
            status: { type: 'string', enum: statusEnum, description: '已接受时的初始状态（queued）；任务可能已经开始跑，轮询时以 GET /api/v1/audits/{id} 的 status 为准' },
            sections: { type: 'array', items: { type: 'string' }, description: '本次实际会覆盖的板块 / 维度' },
            skipped: { type: 'array', items: { $ref: '#/components/schemas/SkippedSection' } },
            poll_url: { type: 'string', description: '轮询地址（相对站点根）' },
            report_url: { type: 'string', description: '浏览器报告地址，形如 /#/r/<id>' },
            expires_at: { type: 'integer', description: '过期时间，Unix 秒（30 天后）' },
          },
        },
        Cert: {
          type: 'object',
          required: ['cert_no', 'issued_at', 'verify_url', 'sig', 'issuer'],
          properties: {
            cert_no: { type: 'string', description: '证书编号：XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>', examples: ['XC-20261217-01234567'] },
            issued_at: { type: 'string', format: 'date-time', description: '签发时间（与报告 createdAt 相同）' },
            verify_url: { type: 'string', description: '证书验真链接：站点根 + /#/verify?id=<id>&sig=<mac>' },
            sig: { type: 'string', description: '签章（报告封印 seal.mac，HMAC-SHA256 十六进制）' },
            issuer: { type: 'string', description: '签发方（站点名）' },
          },
        },
        Verdict: {
          type: ['object', 'null'],
          description: '结论摘要；任务尚未完成时为 null',
          properties: {
            score: { type: ['integer', 'null'], description: '实得总分（0–100）' },
            total: { type: 'integer', description: '满分，固定 100' },
            level: { type: ['string', 'null'], description: 'trusted / caution / risky / unknown / failed' },
            label: { type: ['string', 'null'], description: '结论中文标签' },
            headline: { type: ['string', 'null'], description: '一句话结论' },
            grade: { type: ['string', 'null'], description: '等级 S / A / B / C / D / F' },
            coverage: { type: ['integer', 'null'], description: '覆盖率（%）' },
            channel: { type: ['object', 'null'], description: '渠道判定结论（kind / key / label / short / tone / confidence 等）' },
          },
        },
        ProbeProgress: {
          type: 'object',
          properties: { id: { type: 'string' }, name: { type: 'string' }, status: { type: 'string', description: 'pending / running / pass / warn / fail / info / skip / error' }, ms: { type: ['integer', 'null'] } },
        },
        AuditStatus: {
          type: 'object',
          required: ['id', 'report_id', 'report_url', 'status', 'model', 'created_at', 'expires_at', 'cert', 'verdict', 'report'],
          properties: {
            id: { type: 'string' },
            report_id: { type: 'string' },
            report_url: { type: 'string' },
            status: { type: 'string', enum: statusEnum },
            model: { type: ['string', 'null'] },
            created_at: { type: ['string', 'null'], format: 'date-time' },
            expires_at: { type: ['integer', 'null'], description: '过期时间，Unix 秒' },
            cert: { oneOf: [{ $ref: '#/components/schemas/Cert' }, { type: 'null' }], description: '检测完成后签发的证书元数据；未完成或失败时为 null' },
            verdict: { $ref: '#/components/schemas/Verdict' },
            report: { type: ['object', 'null'], description: '隐藏了被测接口地址 / 域名 / IP 的报告副本（redacted）；未完成时为 null' },
            probes: { type: 'array', items: { $ref: '#/components/schemas/ProbeProgress' } },
            error: { type: ['string', 'null'], description: '失败原因（如果失败）' },
          },
        },
        AskRequest: {
          type: 'object',
          required: ['base_url', 'api_key', 'model', 'prompt'],
          properties: {
            base_url: { type: 'string', format: 'uri', description: '上游网关地址' },
            api_key: { type: 'string', description: '上游 API Key' },
            model: { type: 'string', description: '模型名' },
            prompt: { type: 'string', maxLength: 16000, description: '要问的一句话（允许多行）' },
            protocol: { type: 'string', enum: ALL_PROTOCOLS, default: 'auto', description: '不传则自动探测' },
            max_tokens: { type: 'integer', minimum: 1, maximum: ASK_MAX_TOKENS, default: 1024, description: '回答的最大 token 数' },
            system: { type: 'string', maxLength: 16000, description: '可选的系统提示词' },
            effort: { type: 'string', enum: EFFORTS, description: '可选的思考 / 推理档位（会开启思考输出）' },
          },
        },
        AskUsage: {
          type: ['object', 'null'],
          properties: {
            input: { type: ['integer', 'null'] },
            output: { type: ['integer', 'null'] },
            total: { type: ['integer', 'null'] },
            cacheRead: { type: ['integer', 'null'] },
            cacheWrite: { type: ['integer', 'null'] },
            reasoning: { type: ['integer', 'null'] },
          },
        },
        AskResponse: {
          type: 'object',
          required: ['ok', 'answer', 'thinking', 'usage', 'model', 'ms', 'protocol'],
          properties: {
            ok: { type: 'boolean', description: '上游是否成功返回了回答' },
            answer: { type: 'string', description: '回答正文；失败时为空串' },
            thinking: { type: 'string', description: '思考内容（如有）；没有时为空串' },
            usage: { $ref: '#/components/schemas/AskUsage' },
            model: { type: 'string', description: '响应里的模型名（没有时回显请求的模型名）' },
            ms: { type: 'integer', description: '本次请求总耗时（毫秒）' },
            protocol: { type: ['string', 'null'], description: '实际使用的协议' },
            error: { type: 'string', description: '失败原因（仅 ok=false 时出现；不会包含 API Key）' },
          },
        },
        VerifySummary: {
          type: ['object', 'null'],
          properties: {
            model: { type: ['string', 'null'] },
            score: { type: ['integer', 'null'] },
            label: { type: ['string', 'null'] },
            createdAt: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        VerifyResponse: {
          type: 'object',
          required: ['valid', 'reason', 'id', 'cert_no', 'sig', 'summary'],
          properties: {
            valid: { type: 'boolean', description: '报告封印是否有效；带 sig 时还要求签章一致' },
            reason: { type: 'string', description: '人类可读的校验说明' },
            id: { type: ['string', 'null'] },
            cert_no: { type: ['string', 'null'], description: '证书编号 XC-YYYYMMDD-XXXXXXXX' },
            sig: { type: ['string', 'null'], description: '报告封印 seal.mac' },
            summary: { $ref: '#/components/schemas/VerifySummary' },
            sig_matches: { type: ['boolean', 'null'], description: '传入的 sig 是否与报告 seal.mac 一致；未传 sig 时为 null' },
            error: { type: 'string', description: '错误信息（非 200 响应里出现）' },
          },
        },
        ReportResponse: {
          type: 'object',
          required: ['report', 'owner', 'public', 'locked', 'expiresAt', 'cert'],
          properties: {
            report: { type: 'object', description: '完整报告（发起检测的浏览器带所有者令牌时）或隐藏了接口地址的副本' },
            owner: { type: 'boolean' },
            public: { type: 'boolean' },
            locked: { type: 'boolean' },
            expiresAt: { type: 'string', format: 'date-time' },
            cert: { oneOf: [{ $ref: '#/components/schemas/Cert' }, { type: 'null' }], description: '证书元数据；报告未完成或没有封印时为 null' },
          },
        },
      },
    },
  };
}
