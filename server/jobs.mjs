// 检测任务的排队与执行。API 密钥只存在于任务对象里（内存），任务结束即清除，从不落盘、不进日志。
import { randomBytes } from 'node:crypto';
import { runAudit, selectProbes } from './engine/runner.mjs';
import { SUITE_LEVEL, DIMENSION_BY_ID } from './engine/defs.mjs';
import { PROTOCOLS, analyzeBaseUrl } from './upstream/endpoints.mjs';
import { assertSafeUrl } from './upstream/http.mjs';
import { sealReport } from './engine/seal.mjs';
import { hashToken, tokenMatches } from './store.mjs';
import { Problem } from './web/http.mjs';
import { publishBlock } from './public-feed.mjs';

const KEEP_FINISHED_MS = 30 * 60_000;

/** 把对象里所有字符串中的 from 换成 to（原地修改）。 */
function replaceDeep(v, from, to) {
  if (typeof v === 'string') return v.includes(from) ? v.split(from).join(to) : v;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = replaceDeep(v[i], from, to);
  } else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) v[k] = replaceDeep(v[k], from, to);
  }
  return v;
}

/** 校验一段短文本：必填、长度范围、不允许控制字符（换行也不行）。 */
export function text(v, name, min, max) {
  if (typeof v !== 'string') throw new Problem(400, `${name}不能为空`);
  const s = v.trim();
  if (s.length < min) throw new Problem(400, `${name}不能为空`);
  if (s.length > max) throw new Problem(400, `${name}太长（最多 ${max} 个字符）`);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new Problem(400, `${name}里有不可见的控制字符`);
  return s;
}

/** 校验接口地址：语法合法 + 内网防护（allowPrivate 由站点配置决定）。 */
export function endpoint(v, name, allowPrivate) {
  const raw = text(v, name, 4, 300);
  try {
    const info = analyzeBaseUrl(raw);
    assertSafeUrl(info.href, { allowPrivate });
    return raw;
  } catch (e) {
    throw new Problem(400, `${name}：${e.message}`);
  }
}

/** 校验上游密钥：非空、不含空白。错误信息里不会带出密钥本身。 */
export const apiKey = (v, name) => {
  const s = text(v, name, 1, 512);
  if (/\s/.test(s)) throw new Problem(400, `${name}里不应该有空格或换行`);
  return s;
};

/** 校验模型名。 */
export const modelName = (v, name) => {
  const s = text(v, name, 1, 128);
  if (!/^[\w.\-:/@\[\] ]+$/.test(s)) throw new Problem(400, `${name}里有不支持的字符`);
  return s;
};

/** 校验并规范化前端提交的检测参数。 */
export function parseJobInput(body, { allowPrivate, demoPersonas }) {
  const suite = body.suite ?? 'standard';
  if (suite !== 'draw' && SUITE_LEVEL[suite] == null) throw new Problem(400, '套餐只能是 quick / standard / deep / draw');
  let groups = null;
  let only = null;
  if (suite === 'draw') {
    // 绘图对比：draw 是要画的种类（static 静态插画 / motion 循环动画），缺省两种都画
    const want = Array.isArray(body.draw) && body.draw.length ? body.draw.map(String) : ['static', 'motion'];
    if (want.some((k) => k !== 'static' && k !== 'motion')) throw new Problem(400, '画法只能是 static / motion');
    only = [...new Set(want)].map((k) => `draw.${k}`);
  } else if (Array.isArray(body.groups) && body.groups.length) {
    groups = [...new Set(body.groups.map(String))];
    if (groups.some((g) => !DIMENSION_BY_ID[g])) throw new Problem(400, '检测维度里有未知的项');
  }
  const out = { suite, groups, only, publish: body.publish === true && suite !== 'draw', demo: null, api: body.api === true };
  // 单请求超时（秒）：公共 API 的 timeout 字段；10–600，不给就沿用引擎默认的 180 秒
  if (body.timeoutSec != null) {
    const n = Number(body.timeoutSec);
    if (!Number.isInteger(n) || n < 10 || n > 600) throw new Problem(400, 'timeout 应在 10～600 秒之间');
    out.timeoutSec = n;
  }
  if (body.demo != null) {
    const persona = String(body.demo);
    if (!demoPersonas?.[persona]) throw new Problem(400, '没有这个演示角色');
    out.demo = persona;
    out.model = body.model ? modelName(body.model, '模型名') : 'claude-opus-5-5';
    out.protocol = 'auto';
    out.publish = false;
    return out;
  }
  out.baseUrl = endpoint(body.baseUrl, '接口地址', allowPrivate);
  out.apiKey = apiKey(body.apiKey, 'API 密钥');
  out.model = modelName(body.model, '模型名');
  out.protocol = body.protocol ?? 'auto';
  if (out.protocol !== 'auto' && !PROTOCOLS.includes(out.protocol)) throw new Problem(400, '协议不在支持的范围内');
  const c = body.control;
  if (c && typeof c === 'object' && (c.baseUrl || c.apiKey)) {
    out.control = { baseUrl: endpoint(c.baseUrl, '对照组接口地址', allowPrivate), apiKey: apiKey(c.apiKey, '对照组密钥'), model: c.model ? modelName(c.model, '对照组模型名') : undefined };
  }
  return out;
}

export class JobManager {
  /**
   * @param {object} o
   * @param {object} o.config 运行配置
   * @param {import('./store.mjs').ReportStore} o.store
   * @param {Buffer} o.sealKey
   * @param {() => Promise<{url: (persona: string) => string}>} [o.mock] 演示用的模拟中转站（懒启动）
   * @param {Record<string,string>} [o.personas] 演示角色 → 说明
   */
  constructor({ config, store, sealKey, mock = null, personas = {} }) {
    this.config = config;
    this.personas = personas;
    this.store = store;
    this.sealKey = sealKey;
    this.mock = mock;
    this.jobs = new Map();
    this.queue = [];
    this.running = 0;
    this.timer = setInterval(() => this.gc(), 60_000);
    this.timer.unref?.();
  }

  activeFor(ip) {
    let n = 0;
    for (const j of this.jobs.values()) if (j.ip === ip && (j.status === 'queued' || j.status === 'running')) n++;
    return n;
  }

  /** 能不能再接一个任务（不占用限流配额，先于限流检查调用）。 */
  precheck(ip) {
    if (this.activeFor(ip) >= this.config.perIpActive) throw new Problem(429, `你已经有 ${this.config.perIpActive} 个检测在进行，等它们结束后再提交。`);
    if (this.queue.length >= this.config.maxQueued) throw new Problem(503, '排队的检测太多了，请过几分钟再试。');
  }

  create(input, ip) {
    this.precheck(ip);
    const defs = selectProbes(input.suite, input.groups, input.only);
    if (!defs.length) throw new Problem(400, '所选的维度在这个套餐里没有检测项。');
    const token = randomBytes(18).toString('base64url');
    const job = {
      id: randomBytes(12).toString('hex'),
      ownerHash: hashToken(token),
      ip,
      // 来源：'api' = 公共检测 API 提交（只给调用方查询，不进全站报告）；网页端是 'web'
      source: input.api ? 'api' : 'web',
      input,
      status: 'queued',
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      expiresAt: null,
      stage: 'queued',
      stageText: '排队中',
      protocol: null,
      probes: new Map(defs.map((d) => [d.id, { id: d.id, title: d.title, group: d.group, state: 'pending', status: null, summary: null }])),
      control: input.control || input.demo ? { total: 0, done: 0 } : null,
      controller: new AbortController(),
      reportId: null,
      error: null,
    };
    this.jobs.set(job.id, job);
    this.queue.push(job);
    this.pump();
    return { job, token };
  }

  pump() {
    while (this.running < this.config.maxRunning && this.queue.length) {
      const job = this.queue.shift();
      if (job.status !== 'queued') continue;
      this.running++;
      this.run(job)
        .catch((e) => {
          console.error(`[job ${job.id}] 意外错误：`, e?.message ?? e);
          job.status = 'failed';
          job.error = '检测站内部错误，这次检测没有完成。';
        })
        .finally(() => {
          this.running--;
          job.finishedAt = Date.now();
          // 密钥用完即弃
          job.input = { suite: job.input.suite, model: job.input.model, demo: job.input.demo, publish: job.input.publish, api: Boolean(job.input.api), timeoutSec: job.input.timeoutSec };
          this.pump();
        });
    }
  }

  onEvent(job, e) {
    if (e.type === 'stage') {
      job.stage = e.stage;
      job.stageText = e.text;
      if (e.protocol) job.protocol = e.protocol;
    } else if (e.type === 'probe') {
      if (e.role === 'control') {
        if (!job.control) return;
        if (e.state === 'running') job.control.total++;
        else job.control.done++;
        return;
      }
      const p = job.probes.get(e.id);
      if (!p) return;
      p.state = e.state;
      if (e.state === 'done') {
        p.status = e.status;
        p.summary = e.summary;
      }
    }
  }

  async run(job) {
    job.status = 'running';
    job.startedAt = Date.now();
    const input = job.input;
    const cfg = { id: job.id, suite: input.suite, groups: input.groups, only: input.only, model: input.model, protocol: input.protocol, signal: job.controller.signal, allowPrivate: this.config.allowPrivate, concurrency: 4 };
    if (input.timeoutSec) cfg.timeoutSec = input.timeoutSec;
    if (input.demo) {
      const mock = await this.mock();
      Object.assign(cfg, { baseUrl: mock.url(input.demo), apiKey: 'mock-key', allowPrivate: true, oracle: true, concurrency: 6, control: { baseUrl: mock.url('honest'), apiKey: 'mock-key' } });
    } else {
      Object.assign(cfg, { baseUrl: input.baseUrl, apiKey: input.apiKey, control: input.control });
    }
    const report = await runAudit(cfg, { onEvent: (e) => this.onEvent(job, e) });
    if (report.status === 'cancelled') {
      job.status = 'cancelled';
      return;
    }
    if (input.demo) {
      // 演示报告必须一眼能认出来：它检测的是本站内置的模拟中转站，不是任何真实服务
      report.demo = { persona: input.demo, note: this.personas[input.demo] ?? '' };
      report.target.host = `演示·模拟中转站（${input.demo}）`;
      if (report.control) report.control.host = '演示·模拟官方接口';
      if (report.gateway) report.gateway.remote = null;
      // 模拟中转站跑在本机的随机端口上；报告里不留本机地址，免得被误读成真实服务
      const { media } = report;
      report.media = null;
      const mockOrigin = new URL(cfg.baseUrl).origin;
      replaceDeep(report, mockOrigin, 'mock://relay');
      replaceDeep(report, new URL(cfg.baseUrl).host, 'mock-relay');
      report.media = media;
      report.target.baseUrl = `mock://relay/p/${input.demo}/v1`;
    }
    report.seal = sealReport(report, this.sealKey);
    // 公开与否由检测者在表单上决定（只测了部分维度的、没跑完的即使勾了也不公开）。公开列表里没有接口地址
    const isPublic = Boolean(input.publish) && this.config.publicFeed !== false && !publishBlock(report);
    // 公共 API 的检测：强制公开为 false、记 source='api'、固定保留 30 天；重启后公共 API 靠 meta.source 认出它们
    const saved = await this.store.save(report, job.source === 'api' ? { ownerHash: job.ownerHash, isPublic: false, source: 'api', ttlDays: 30 } : { ownerHash: job.ownerHash, isPublic });
    job.reportId = report.id;
    job.expiresAt = Date.parse(saved?.expiresAt) || null;
    job.status = report.status === 'done' ? 'done' : 'failed';
    if (report.status !== 'done') job.error = report.failure?.reason ?? '检测未能进行';
  }

  get(id) {
    return this.jobs.get(String(id)) ?? null;
  }

  cancel(id, token) {
    const job = this.get(id);
    if (!job) throw new Problem(404, '没有这个检测任务（可能已经结束超过 30 分钟）');
    if (!tokenMatches(token, job.ownerHash)) throw new Problem(403, '只有发起这次检测的浏览器可以取消它');
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.finishedAt = Date.now();
      this.queue = this.queue.filter((j) => j !== job);
    } else if (job.status === 'running') job.controller.abort();
    return job;
  }

  view(job) {
    const probes = [...job.probes.values()];
    return {
      id: job.id,
      status: job.status,
      stage: job.stage,
      stageText: job.stageText,
      queuePosition: job.status === 'queued' ? this.queue.indexOf(job) + 1 : 0,
      createdAt: new Date(job.createdAt).toISOString(),
      elapsedMs: (job.finishedAt ?? Date.now()) - (job.startedAt ?? job.createdAt),
      suite: job.input.suite,
      model: job.input.model,
      demo: job.input.demo ?? null,
      protocol: job.protocol,
      total: probes.length,
      done: probes.filter((p) => p.state === 'done').length,
      probes,
      control: job.control,
      reportId: job.reportId,
      error: job.error,
    };
  }

  gc() {
    const now = Date.now();
    for (const [id, j] of this.jobs) if (j.finishedAt && now - j.finishedAt > KEEP_FINISHED_MS) this.jobs.delete(id);
  }

  stats() {
    return { running: this.running, queued: this.queue.length };
  }

  /** 停机：取消所有在跑的任务。 */
  shutdown() {
    clearInterval(this.timer);
    for (const j of this.jobs.values()) if (j.status === 'running' || j.status === 'queued') j.controller.abort();
  }
}
