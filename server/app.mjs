// 检测站的 HTTP 服务：静态页面 + JSON API。
import http from 'node:http';
import { ReportStore, ID_RE, tokenMatches } from './store.mjs';
import { JobManager, parseJobInput } from './jobs.mjs';
import { RateLimiter } from './web/limits.mjs';
import { IMMUTABLE, Problem, clientIp, ipKey, readJson, sendJson, sendText, securityHeaders, serveStatic } from './web/http.mjs';
import { loadSecret, verifySeal } from './engine/seal.mjs';
import { estimateCost } from './engine/runner.mjs';
import { DIMENSIONS, LABS, SUITES, VERSION, SCORING_VERSION } from './engine/defs.mjs';
import { ALL_PROBES, LAB_PROBES } from './probes/index.mjs';
import { DRAW_METRICS, DRAW_WARN_RATIO } from './probes/draw.mjs';
import { createOfficialStatus } from './official-status.mjs';
import { buildDrawSamples } from './samples.mjs';
import { PROTOCOLS, PROTOCOL_LABELS, analyzeBaseUrl } from './upstream/endpoints.mjs';
import { UpstreamClient } from './upstream/client.mjs';
import { resolveFamily } from './engine/families.mjs';
import { renderMarkdown } from './report/markdown.mjs';
import { renderStandalone } from './report/html.mjs';
import { PERSONAS, startMockRelay } from '../mock/mock-relay.mjs';
import { createSite } from './site/index.mjs';
import { publicRow, publishBlock, loadAdminKey, adminTokenOk, isOfficialHost } from './public-feed.mjs';
import { redactReport, maskHosts } from './redact.mjs';
import { createPublicApi } from './api-v1.mjs';

const HOUR = 3_600_000;
const TONES = ['ok', 'warn', 'bad', 'muted'];
const toneOf = (s) => (TONES.includes(s.tone) ? s.tone : 'muted');
const intParam = (v, d, min, max) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

/** 表单里的"常用模型"快捷按钮。只是省得手敲，任何模型名都可以直接填。 */
const MODEL_PRESETS = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', vendor: 'Claude' },
  { id: 'claude-fable-5-2', name: 'Fable 5.2', vendor: 'Claude' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', vendor: 'Claude' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', vendor: 'Claude' },
  { id: 'gpt-5.5', name: 'GPT-5.5', vendor: 'OpenAI' },
  { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', vendor: 'Google' },
  { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', vendor: 'DeepSeek' },
];
const probeMeta = (d) => ({ id: d.id, group: d.group, title: d.title, desc: d.desc, level: d.level, weight: d.weight, severity: d.severity, cost: d.cost ?? { req: 0, tin: 0, tout: 0 } });

/** 下载文件名：检测者本人拿到的带域名，别人拿到的（隐藏了地址的版本）用模型名。 */
function exportName(report, ext) {
  const slug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '');
  const who = (report.demo ? 'demo' : slug(report.target?.host) || slug(report.target?.model)) || 'report';
  return `xingchen-${who.slice(0, 60)}-${String(report.createdAt).slice(0, 10)}.${ext}`;
}

/** 接口地址里的主机名（取不出来时为空串）。 */
function hostOfUrl(url) {
  try {
    return url ? analyzeBaseUrl(url).host : '';
  } catch {
    return '';
  }
}

export function createApp(config) {
  const store = new ReportStore({ dir: config.dataDir, ttlDays: config.reportTtlDays, maxReports: config.maxReports }).init();
  const sealKey = loadSecret(config.dataDir);
  const adminKey = loadAdminKey(config.dataDir);
  const limiter = new RateLimiter();
  let mockPromise = null;
  const mock = () => (mockPromise ??= startMockRelay());
  const personas = config.demo ? PERSONAS : {};
  const jobs = new JobManager({ config, store, sealKey, mock, personas });
  const sweeper = setInterval(() => store.sweep().catch(() => {}), HOUR);
  sweeper.unref?.();
  store.sweep().catch(() => {});
  const official = createOfficialStatus({ enabled: config.officialStatus !== false, fetchImpl: config.statusFetch ?? globalThis.fetch });
  const samples = buildDrawSamples();

  const meta = {
    name: config.siteName,
    version: VERSION,
    scoringVersion: SCORING_VERSION,
    suites: SUITES.map((s) => ({ ...s, estimate: estimateCost(s.id) })),
    dimensions: DIMENSIONS,
    probes: ALL_PROBES.map(probeMeta),
    // 实验项（绘图对比）：不属于九个维度，单独运行
    labs: LABS.map((l) => ({ ...l, estimate: estimateCost(l.id), probes: LAB_PROBES.filter((d) => d.group === l.id).map(probeMeta) })),
    draw: { metrics: DRAW_METRICS, warnRatio: DRAW_WARN_RATIO, sample: samples.meta },
    models: MODEL_PRESETS,
    officialStatus: config.officialStatus !== false,
    protocols: [{ id: 'auto', label: '自动探测' }, ...PROTOCOLS.map((p) => ({ id: p, label: PROTOCOL_LABELS[p] }))],
    demo: config.demo ? Object.entries(PERSONAS).map(([id, desc]) => ({ id, desc })) : [],
    modelHints: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'gpt-5.5', 'gpt-4o', 'gemini-3.5-flash', 'deepseek-v4-flash'],
    limits: { jobsPerHour: config.jobsPerHour, reportTtlDays: config.reportTtlDays, perIpActive: config.perIpActive },
    publicFeed: config.publicFeed,
  };

  // 全站报告：检测者选择公开的检测结果。报告有变化时才重新汇总
  let feedCache = null;
  function feed() {
    // 末尾那一段每十分钟变一次：过期的报告不用等到每小时一次的清理才从列表上消失
    const rev = `${store.rev}:${Math.floor(Date.now() / 600_000)}`;
    if (feedCache?.rev !== rev) {
      const rows = config.publicFeed ? store.publicSummaries() : [];
      const tones = { ok: 0, warn: 0, bad: 0, muted: 0 };
      for (const s of rows) tones[toneOf(s)]++;
      const avg = rows.length ? Math.round(rows.reduce((a, s) => a + s.total, 0) / rows.length) : null;
      feedCache = { rev, rows, stats: { reports: rows.length, avg, tones, updatedAt: rows[0]?.createdAt ?? null } };
    }
    return feedCache;
  }

  const refuse = (r) => {
    if (!r.ok) throw new Problem(429, `请求太频繁了，请 ${r.retryAfterSec > 90 ? `${Math.ceil(r.retryAfterSec / 60)} 分钟` : `${r.retryAfterSec} 秒`}后再试。`, { retryAfter: r.retryAfterSec });
  };
  const limit = (bucket, ip, n, windowMs) => refuse(limiter.take(bucket, ip, n, windowMs));

  async function loadReport(id) {
    if (!ID_RE.test(id)) throw new Problem(404, '没有这份报告');
    const doc = await store.get(id);
    if (!doc) throw new Problem(404, '没有这份报告：可能已过期被清理，或链接不完整。');
    return doc;
  }

  const isOwner = (req, hash) => tokenMatches(req.headers['x-owner-token'], hash);
  function requireOwner(req, hash) {
    if (!isOwner(req, hash)) throw new Problem(403, '只有发起这次检测的浏览器可以执行这个操作。');
  }
  // 报告给谁看：发起检测的浏览器（带着所有者令牌）拿到完整的报告；别人拿到隐藏了接口地址、域名和 IP 的副本
  const viewOf = (req, doc) => (isOwner(req, doc.meta.ownerHash) ? doc.report : redactReport(doc.report, sealKey));

  async function listModels(body) {
    const input = parseJobInput({ ...body, model: 'probe', suite: 'quick' }, { allowPrivate: config.allowPrivate, demoPersonas: {} });
    const info = analyzeBaseUrl(input.baseUrl);
    const client = new UpstreamClient({ baseUrl: input.baseUrl, apiKey: input.apiKey, model: '', family: resolveFamily(''), allowPrivate: config.allowPrivate, timeoutMs: 20000 });
    try {
      const order = [...new Set([info.hint, 'openai-chat', 'anthropic', 'gemini'].filter(Boolean))];
      let last = null;
      for (const protocol of order) {
        const r = await client.listModels(protocol);
        if (r.ok && r.models.length) return { ok: true, protocol, models: r.models.map((m) => m.id).filter(Boolean).slice(0, 600) };
        last = r;
        if (r.netError) break;
      }
      const why = last?.netError ? `连不上：${last.netError.message}` : last?.error?.message ? `HTTP ${last.status}：${String(last.error.message).slice(0, 160)}` : '这个网关没有提供模型列表接口';
      return { ok: false, models: [], error: why };
    } finally {
      client.destroy();
    }
  }

  /**
   * 导出的报告页脚里指回检测站的地址。配置了 PUBLIC_URL 就用它；没配置且在反代后面时，
   * 按这次请求的协议、域名和子路径（nginx 写入的 X-Forwarded-Prefix）推断 —— 换域名、换子路径都不用改配置。
   * 三个值都按白名单校验，拼不出 http(s) 以外的链接。
   */
  function siteUrlOf(req) {
    if (config.publicUrl) return config.publicUrl;
    if (!config.trustProxy) return null;
    const proto = String(req.headers['x-forwarded-proto'] ?? '');
    const host = String(req.headers.host ?? '').toLowerCase();
    const prefix = String(req.headers['x-forwarded-prefix'] ?? '');
    if (proto !== 'https' && proto !== 'http') return null;
    if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?$/.test(host)) return null;
    if (!/^(\/[a-z0-9][a-z0-9_-]{0,31}){0,4}$/.test(prefix)) return null;
    return `${proto}://${host}${prefix}`;
  }

  // 公共检测 API（/api/v1）、单问单答（/api/ask）、证书验真（GET /api/verify/:id）
  const publicApi = createPublicApi({ config, store, jobs, sealKey, limiter, siteUrlOf });

  async function api(req, res, url, ip) {
    const seg = url.pathname.split('/').filter(Boolean).slice(1);
    const m = req.method;
    limit('api', ip, 600, 60_000);

    // 公共 API / 单问单答 / 验真：不归这里管的路径返回 false，继续走下面的站内接口
    const pubHandled = await publicApi.handle(req, res, url, ip, seg, m);
    if (pubHandled !== false) return pubHandled;

    if (seg[0] === 'meta' && m === 'GET') return sendJson(res, 200, { ...meta, load: jobs.stats() });

    if (seg[0] === 'official-status' && m === 'GET') return sendJson(res, 200, await official.get(), { 'Cache-Control': 'public, max-age=60' });

    // 绘图对比的示例画作（本站自己画的示意图）
    if (seg[0] === 'samples' && seg[1] === 'draw' && m === 'GET') {
      const file = samples.files.get(String(seg[2] ?? ''));
      if (!file) throw new Problem(404, '没有这张示例图');
      const headers = { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600, no-transform', ETag: file.etag };
      if (req.headers['if-none-match'] === file.etag) return void res.writeHead(304, headers).end();
      return void res.writeHead(200, { ...headers, 'Content-Length': file.body.length }).end(file.body);
    }

    if (seg[0] === 'jobs') {
      if (seg.length === 1 && m === 'POST') {
        // 网页端提交不允许自称公共 API 来源：source='api' 只由 /api/v1/audits 设置
        const input = parseJobInput({ ...(await readJson(req)), api: false }, { allowPrivate: config.allowPrivate, demoPersonas: personas });
        // 被并发上限挡回去的提交不应该消耗每小时的配额
        jobs.precheck(ip);
        limit(input.demo ? 'demo' : 'job', ip, input.demo ? config.jobsPerHour * 2 : config.jobsPerHour, HOUR);
        const { job, token } = jobs.create(input, ip);
        console.log(`[job ${job.id}] 创建：${input.demo ? `演示(${input.demo})` : '真实检测'} 套餐=${input.suite} 对照组=${input.control ? '有' : '无'}`);
        return sendJson(res, 201, { id: job.id, token, job: jobs.view(job) });
      }
      const job = jobs.get(seg[1]);
      if (!job) throw new Problem(404, '没有这个检测任务：可能已经结束超过 30 分钟，或服务重启过。');
      if (seg.length === 2 && m === 'GET') {
        const view = jobs.view(job);
        if (job.input.demo || isOwner(req, job.ownerHash)) return sendJson(res, 200, view);
        // 别人打开的进度链接：进度照常看，文字里出现的被测地址换掉（对照组是官方接口的不用换）
        const control = hostOfUrl(job.input.control?.baseUrl);
        return sendJson(res, 200, maskHosts(view, [hostOfUrl(job.input.baseUrl), control && !isOfficialHost(control) ? control : ''].filter(Boolean)));
      }
      if (seg[2] === 'cancel' && m === 'POST') return sendJson(res, 200, jobs.view(jobs.cancel(seg[1], req.headers['x-owner-token'])));
    }

    if (seg[0] === 'reports') {
      if (seg[1] === 'lookup' && m === 'POST') {
        const body = await readJson(req);
        const ids = Array.isArray(body.ids) ? body.ids.slice(0, 100).map(String) : [];
        const tokens = body.tokens && typeof body.tokens === 'object' ? body.tokens : {};
        // 带着所有者令牌查的（"我的报告"）才看得到被测的域名
        const found = ids
          .map((id) => store.summary(id))
          .filter(Boolean)
          .map(({ ownerHash, bytes, v, host, ...s }) => (tokenMatches(tokens[s.id], ownerHash) ? { ...s, host, owner: true } : { ...s, host: null, owner: false }));
        return sendJson(res, 200, { reports: found });
      }
      const id = String(seg[1] ?? '');
      if (seg.length === 2 && m === 'GET') {
        const doc = await loadReport(id);
        const owner = isOwner(req, doc.meta.ownerHash);
        // cert：证书编号、签发时间、验真链接、签章（报告封印的 mac）和签发方。没跑完（或没有封印）时为 null
        return sendJson(res, 200, { report: owner ? doc.report : redactReport(doc.report, sealKey), owner, public: Boolean(doc.meta.public), locked: Boolean(doc.meta.locked), expiresAt: doc.meta.expiresAt, cert: publicApi.certFor(req, doc) });
      }
      if (seg.length === 2 && m === 'DELETE') {
        const doc = await loadReport(id);
        requireOwner(req, doc.meta.ownerHash);
        await store.remove(id);
        return sendJson(res, 200, { deleted: true });
      }
      if (seg[2] === 'publish' && m === 'POST') {
        const doc = await loadReport(id);
        requireOwner(req, doc.meta.ownerHash);
        const body = await readJson(req);
        const want = body.public === true;
        const locked = '这份报告已被管理员从公开列表里撤下，不能重新公开。';
        if (want) {
          if (doc.meta.source === 'api') throw new Problem(403, '公共 API 提交的检测不会进入全站报告。');
          if (!config.publicFeed) throw new Problem(403, '这个检测站没有开启公开列表。');
          if (doc.meta.locked) throw new Problem(403, locked);
          const why = publishBlock(doc.report);
          if (why) throw new Problem(400, why);
        }
        if (Boolean(doc.meta.public) !== want) {
          // 每改一次都要把整份报告重写一遍，来回切换有次数限制；状态没变的请求不动文件、也不占次数
          limit('publish', ip, 30, HOUR);
          const r = await store.setPublic(id, want);
          if (!r) throw new Problem(404, '没有这份报告');
          if (r.refused) throw new Problem(403, locked);
        }
        return sendJson(res, 200, { public: want });
      }
      // 模型画的图：单独作为图片输出。页面里用 <img> 引用它，浏览器按图片渲染（不执行脚本、不加载外部资源）；
      // 这个响应自带一份只放行内联样式的 CSP 并启用沙箱 —— 即使有人直接打开这个地址，里面的内容也跑不了脚本。
      if (seg[2] === 'art' && m === 'GET') {
        const { report } = await loadReport(id);
        const item = report.media?.[`${url.searchParams.get('side') === 'control' ? 'c:' : ''}${String(seg[3] ?? '')}#art`];
        if (!item || item.kind !== 'artwork' || typeof item.data !== 'string') throw new Problem(404, '这份报告里没有这张画');
        const body = Buffer.from(item.data, 'base64');
        return void res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'private, max-age=86400, no-transform', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox" }).end(body);
      }
      if (seg[2] === 'export' && m === 'GET') {
        limit('export', ip, 120, HOUR);
        // 所有者也可以要一份隐藏了接口地址的（redact=1），拿去发给别人
        const doc = await loadReport(id);
        const report = url.searchParams.get('redact') === '1' ? redactReport(doc.report, sealKey) : viewOf(req, doc);
        const format = url.searchParams.get('format') ?? 'html';
        const send = (text, type, ext) => sendText(res, 200, text, type, { 'Content-Disposition': `attachment; filename="${exportName(report, ext)}"` });
        if (format === 'json') return send(JSON.stringify(report, null, 1), 'application/json; charset=utf-8', 'json');
        if (format === 'md') return send(renderMarkdown(report, { siteName: config.siteName, reportUrl: siteUrlOf(req) }), 'text/markdown; charset=utf-8', 'md');
        if (format === 'html') return send(await renderStandalone(report, { siteName: config.siteName, siteUrl: siteUrlOf(req), webDir: config.webDir }), 'text/html; charset=utf-8', 'html');
        throw new Problem(400, '导出格式只支持 html / md / json');
      }
    }

    // 全站报告：检测者选择公开的检测结果，分页、可按结论筛选、可按模型名搜索。列表里没有接口地址和域名
    if (seg[0] === 'public' && seg[1] === 'reports' && m === 'GET') {
      const f = feed();
      const q = String(url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 60);
      const tone = url.searchParams.get('tone');
      let list = f.rows;
      if (TONES.includes(tone)) list = list.filter((s) => toneOf(s) === tone);
      if (q) list = list.filter((s) => String(s.model ?? '').toLowerCase().includes(q));
      const size = intParam(url.searchParams.get('size'), 20, 5, 50);
      const pages = Math.max(1, Math.ceil(list.length / size));
      const page = intParam(url.searchParams.get('page'), 1, 1, pages);
      return sendJson(res, 200, { enabled: config.publicFeed, total: list.length, page, pages, size, reports: list.slice((page - 1) * size, page * size).map(publicRow), stats: { ...f.stats, ...store.countStats() } });
    }

    // 管理：撤下（或恢复）公开的报告。口令在数据目录的 admin.key 里
    if (seg[0] === 'admin') {
      // 口令输错太多次的地址先停一小时，这期间连对的口令也不收 —— 否则限流只是换了一种报错，挡不住一直猜下去
      refuse(limiter.peek('admin-bad', ip, 10, HOUR));
      if (!adminTokenOk(req.headers['x-admin-token'], adminKey)) {
        limiter.take('admin-bad', ip, 10, HOUR);
        throw new Problem(403, '管理口令不对。');
      }
      // 公开中的报告和被撤下的报告（新的在前）。管理员看得到被测的域名：撤下之前要知道它测的是谁
      if (seg[1] === 'overview' && m === 'GET') {
        const rows = store.moderation().map((s) => ({ id: s.id, createdAt: s.createdAt, host: s.host, model: s.model, suite: s.suite, total: s.total, label: s.label, tone: s.tone, public: Boolean(s.public), locked: Boolean(s.locked) }));
        return sendJson(res, 200, { reports: rows, stats: { ...feed().stats, ...store.countStats() } });
      }
      // 撤下一份公开的报告，并锁定：所有者不能再自己把它公开。带 unlock: true 是解除锁定（不会自动重新公开）
      if (seg[1] === 'unpublish' && m === 'POST') {
        const body = await readJson(req);
        const id = String(body.id ?? '');
        const unlock = body.unlock === true;
        const r = ID_RE.test(id) ? await (unlock ? store.setPublic(id, null, { lock: false }) : store.setPublic(id, false, { lock: true })) : null;
        if (!r) throw new Problem(404, '没有这份报告');
        console.log(`[admin] 报告 ${id}：${unlock ? '管理员解除了撤下' : '已由管理员撤下'}`);
        return sendJson(res, 200, { id, public: r.public, locked: r.locked });
      }
    }

    if (seg[0] === 'verify' && m === 'POST') {
      limit('verify', ip, 60, HOUR);
      // 前端只上传参与封印的字段；直接提交整份 JSON 也可以（上限 16 MiB）
      const report = await readJson(req, 16 * 1024 * 1024);
      const result = verifySeal(report, sealKey);
      return sendJson(res, 200, { ...result, id: typeof report.id === 'string' ? report.id.slice(0, 40) : null, stored: Boolean(store.summary(report.id)) });
    }

    if (seg[0] === 'models' && m === 'POST') {
      limit('models', ip, 40, HOUR);
      return sendJson(res, 200, await listModels(await readJson(req)));
    }

    throw new Problem(404, '没有这个接口');
  }

  // 首页、专题页、robots.txt、sitemap.xml：服务端直出
  const site = createSite({ meta, siteName: config.siteName, webDir: config.webDir, tricks: Object.keys(PERSONAS).length - 1, personas: PERSONAS, publicFeed: Boolean(config.publicFeed) });
  function sendPage(req, res, page) {
    if (page.redirect) {
      res.writeHead(301, { Location: page.redirect, 'Content-Length': 0 });
      return res.end();
    }
    const status = page.status ?? 200;
    const headers = { 'Content-Type': page.type, 'Cache-Control': page.cache, ...(status === 200 ? { ETag: page.etag } : {}) };
    if (status === 200 && req.headers['if-none-match'] === page.etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(status, { ...headers, 'Content-Length': Buffer.byteLength(page.body) });
    return res.end(req.method === 'HEAD' ? undefined : page.body);
  }

  async function handle(req, res) {
    securityHeaders(res);
    // 路径以两个以上斜杠开头时（GET //、//x），new URL 会把它当成省略了协议的网址去解析主机名，然后报错。
    // 先把开头的斜杠并成一个（和 nginx 默认的 merge_slashes 一致）；其它解析不了的请求地址回 400，不算内部错误
    let url;
    try {
      url = new URL(String(req.url ?? '/').replace(/^\/{2,}/, '/'), 'http://localhost');
    } catch {
      throw new Problem(400, '请求地址无效');
    }
    const ip = ipKey(clientIp(req, config.trustProxy));
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, version: VERSION, ...jobs.stats(), ...store.stats() });
    if (url.pathname.startsWith('/api/')) return api(req, res, url, ip);
    // /docs 直接转到前端的接口文档页（子路径部署也用相对地址；带结尾斜杠时回退一级）
    if (url.pathname === '/docs' || url.pathname === '/docs/') {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem(405, '不支持这个请求方法');
      res.writeHead(301, { Location: url.pathname === '/docs/' ? '../#/api' : './#/api', 'Cache-Control': 'public, max-age=3600', 'Content-Length': 0 });
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem(405, '不支持这个请求方法');
    const page = site.respond(url.pathname, siteUrlOf(req));
    if (page) return sendPage(req, res, page);
    // 带内容指纹的资源地址 /assets/v<指纹>/<文件>（页面里引用的都是这种）：指纹对得上就允许长期缓存；
    // 对不上的（部署前打开、还没刷新的旧页面）照样给当前的文件，只是不许缓存
    const pinned = /^\/assets\/v([0-9a-f]{12})\/([\w.-]+)$/.exec(url.pathname);
    if (pinned && (await serveStatic(req, res, config.webDir, `/assets/${pinned[2]}`, pinned[1] === site.assetVersion ? IMMUTABLE : undefined))) return undefined;
    if (await serveStatic(req, res, config.webDir, url.pathname)) return undefined;
    // 浏览器直接打开了一个不存在的地址：给一张正常的 404 页；脚本和接口调用方照旧拿到 JSON
    if (/\btext\/html\b/i.test(String(req.headers.accept ?? ''))) {
      const missing = site.notFound(url.pathname);
      if (missing) return sendPage(req, res, missing);
    }
    throw new Problem(404, '页面不存在');
  }

  const server = http.createServer((req, res) => {
    const t0 = Date.now();
    handle(req, res)
      .catch((e) => {
        const status = e instanceof Problem ? e.status : 500;
        if (status === 500) console.error('[http] 未处理的错误：', e);
        if (res.headersSent) return res.destroy();
        const headers = e?.extra?.retryAfter ? { 'Retry-After': String(e.extra.retryAfter) } : {};
        return sendJson(res, status, { error: status === 500 ? '检测站内部错误' : e.message }, headers);
      })
      .finally(() => {
        // 只记方法、路径和状态；不记查询串和请求体（里面可能有密钥）
        const p = (req.url ?? '').split('?')[0];
        const quiet = req.method === 'GET' && res.statusCode < 400 && (/^\/api\/jobs\//.test(p) || /^\/api\/v1\/audits\//.test(p) || /^\/api\/verify\//.test(p) || !p.startsWith('/api/'));
        if (!quiet) console.log(`[http] ${req.method} ${p} ${res.statusCode} ${Date.now() - t0}ms`);
      });
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 30_000;

  async function close() {
    clearInterval(sweeper);
    limiter.stop();
    jobs.shutdown();
    // 不再接新连接；正在处理的请求给两秒收尾，之后直接断开 —— 一个挂着的请求不该拖到被强制退出、来不及把数据写盘
    const closed = new Promise((r) => server.close(r));
    const cut = setTimeout(() => server.closeAllConnections?.(), 2000);
    await closed;
    clearTimeout(cut);
    if (mockPromise) await (await mockPromise).close().catch(() => {});
    await store.close().catch(() => {});
  }

  return { server, jobs, store, close, mock };
}
