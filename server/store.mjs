// 报告存储：每份报告一个 JSON 文件（data/reports/<id>.json），另有一个摘要索引（data/index.json）。
// 报告 ID 是 96 位随机数，本身就是访问凭证：不知道 ID 就读不到报告。
import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';

export const ID_RE = /^[a-f0-9]{24}$/;

export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');

export function tokenMatches(token, hash) {
  if (!token || !hash) return false;
  const a = Buffer.from(hashToken(token), 'hex');
  const b = Buffer.from(String(hash), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 绘图对比没有总分：列表里显示的是各幅画"相对官方的比例"的平均值。 */
function avgRatio(probes) {
  const r = (probes ?? []).map((p) => p.ratio).filter((x) => typeof x === 'number');
  return r.length ? Math.round((r.reduce((a, b) => a + b, 0) / r.length) * 1000) / 1000 : null;
}

/** 索引条目的格式版本。字段有变化时加一：启动时版本不对的条目会按报告文件重新生成。 */
// v4：2026-12 指纹规则复核后，旧报告可能重算总分/结论；启动时按新版本重建索引摘要。
const SUMMARY_V = 4;

/** 一次检测实际用掉的 token（输入 + 输出）；没有用量记录时为 null。 */
function tokensOf(report) {
  const u = report.usage;
  if (!u) return null;
  const n = (u.inputTokens ?? 0) + (u.outputTokens ?? 0);
  return n > 0 ? n : null;
}

/** 检测次数按北京时间算"今天"（访客基本都在国内；服务器时区是什么都不影响）。 */
export const dayOf = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

function summaryOf(report, meta, bytes) {
  return {
    v: SUMMARY_V,
    id: report.id,
    createdAt: report.createdAt,
    expiresAt: meta.expiresAt,
    host: report.target?.host ?? null,
    model: report.target?.model ?? null,
    protocolLabel: report.target?.protocolLabel ?? null,
    suite: report.suite,
    status: report.status,
    level: report.verdict?.level ?? null,
    label: report.verdict?.label ?? null,
    tone: report.verdict?.tone ?? null,
    headline: report.verdict?.headline ?? null,
    total: report.score?.total ?? null,
    grade: report.score?.grade ?? null,
    ratio: report.suite === 'draw' ? avgRatio(report.probes) : null,
    coverage: report.score?.coverage ?? null,
    dims: (report.dimensions ?? []).map((d) => [d.id, d.score]),
    tokens: tokensOf(report),
    control: Boolean(report.control?.ok),
    // 渠道判定的结论（官方 API Key / ccmax / 第三方托管……）：全站报告的列表里要显示
    channel: report.channel ? { kind: report.channel.kind, key: report.channel.key, label: report.channel.label, short: report.channel.short, tone: report.channel.tone, confidence: report.channel.confidence } : null,
    demo: report.demo?.persona ?? null,
    // 来源：'api' = 公共检测 API 提交的（不进全站报告，只有公共 API 能查），网页端提交的是 null
    source: meta.source ?? null,
    public: Boolean(meta.public),
    locked: Boolean(meta.locked),
    ownerHash: meta.ownerHash ?? null,
    bytes,
  };
}

export class ReportStore {
  constructor({ dir, ttlDays, maxReports }) {
    this.dir = path.join(dir, 'reports');
    this.indexFile = path.join(dir, 'index.json');
    // 检测次数：累计（报告过期、被删也照样算）和当天的。站点侧边栏里那两个数字
    this.countsFile = path.join(dir, 'counts.json');
    this.counts = null;
    this.ttlMs = ttlDays * 86_400_000;
    this.maxReports = maxReports;
    this.index = new Map();
    this.flushTimer = null;
    // 每次索引有变化就加一：全站报告的列表按它判断要不要重新整理
    this.rev = 0;
    // 改写报告文件（改公开状态）一次只做一个
    this.updating = Promise.resolve();
    // 写索引也一次只写一份：定时写盘和停机前的写盘可能撞在一起，两边用的是同一个临时文件
    this.flushing = Promise.resolve();
  }

  fileOf(id) {
    return path.join(this.dir, `${id}.json`);
  }

  init() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    try {
      for (const s of JSON.parse(readFileSync(this.indexFile, 'utf8'))) if (ID_RE.test(s?.id)) this.index.set(s.id, s);
    } catch {
      /* 没有索引或索引损坏：下面按文件重建 */
    }
    // 以磁盘上的文件为准：补上索引里缺的，去掉文件已经不在的
    const onDisk = new Set();
    for (const name of readdirSync(this.dir)) {
      const id = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!ID_RE.test(id)) continue;
      onDisk.add(id);
      if (this.index.get(id)?.v === SUMMARY_V) continue;
      try {
        const file = this.fileOf(id);
        const { meta, report } = JSON.parse(readFileSync(file, 'utf8'));
        this.index.set(id, summaryOf(report, meta ?? {}, statSync(file).size));
      } catch {
        /* 损坏的文件跳过 */
      }
    }
    for (const id of [...this.index.keys()]) if (!onDisk.has(id)) this.index.delete(id);
    this.counts = this.loadCounts();
    this.scheduleFlush();
    return this;
  }

  /** 读出检测次数；第一次（还没有这个文件）用现有的报告估一个起点。 */
  loadCounts() {
    const today = dayOf(Date.now());
    try {
      const c = JSON.parse(readFileSync(this.countsFile, 'utf8'));
      if (Number.isInteger(c?.total) && c.total >= 0 && Number.isInteger(c?.today) && c.today >= 0 && typeof c.day === 'string') return { total: c.total, day: c.day, today: c.today };
    } catch {
      /* 没有或损坏：下面重新估 */
    }
    const real = [...this.index.values()].filter((s) => !s.demo);
    return { total: real.length, day: today, today: real.filter((s) => dayOf(Date.parse(s.createdAt)) === today).length };
  }

  /** 今天和累计的检测次数（演示检测不算）。 */
  countStats(now = Date.now()) {
    const c = this.counts ?? { total: 0, day: '', today: 0 };
    return { today: c.day === dayOf(now) ? c.today : 0, total: c.total };
  }

  bump(now = Date.now()) {
    const day = dayOf(now);
    const c = this.counts ?? { total: 0, day, today: 0 };
    this.counts = { total: c.total + 1, day, today: (c.day === day ? c.today : 0) + 1 };
  }

  scheduleFlush() {
    this.rev++;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush().catch((e) => console.error('[store] 写索引失败', e.message));
    }, 400);
    this.flushTimer.unref?.();
  }

  flush() {
    const run = this.flushing.catch(() => {}).then(() => this.writeIndex());
    this.flushing = run;
    return run;
  }

  async writeIndex() {
    const tmp = `${this.indexFile}.tmp`;
    await writeFile(tmp, JSON.stringify([...this.index.values()]), { mode: 0o600 });
    await rename(tmp, this.indexFile);
    if (this.counts) {
      await writeFile(`${this.countsFile}.tmp`, JSON.stringify(this.counts), { mode: 0o600 });
      await rename(`${this.countsFile}.tmp`, this.countsFile);
    }
  }

  /** 停机前把索引写盘，并取消还没触发的延迟写入。 */
  async close() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    await this.updating.catch(() => {});
    await this.flush();
  }

  /**
   * 保存一份报告。
   * @param {object} report
   * @param {{ownerHash?: string|null, isPublic?: boolean, source?: string|null, ttlDays?: number|null}} [opts]
   *   source：'api' 表示公共检测 API 提交的（记进 meta，重启后公共 API 靠它认出自己的报告）；
   *   ttlDays：单独指定保留天数（公共 API 固定 30 天）；不给就按站点的 reportTtlDays。
   */
  async save(report, { ownerHash = null, isPublic = false, source = null, ttlDays = null } = {}) {
    const days = Number.isFinite(ttlDays) && ttlDays > 0 ? ttlDays : null;
    const meta = { ownerHash, public: Boolean(isPublic), expiresAt: new Date(Date.now() + (days != null ? days * 86_400_000 : this.ttlMs)).toISOString() };
    if (source) meta.source = String(source);
    const text = JSON.stringify({ meta, report });
    const file = this.fileOf(report.id);
    await writeFile(`${file}.tmp`, text, { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    const isNew = !this.index.has(report.id);
    this.index.set(report.id, summaryOf(report, meta, Buffer.byteLength(text)));
    if (isNew && !report.demo) this.bump();
    this.scheduleFlush();
    return meta;
  }

  summary(id) {
    return ID_RE.test(String(id)) ? this.index.get(id) ?? null : null;
  }

  async get(id) {
    const s = this.summary(id);
    if (!s) return null;
    if (Date.parse(s.expiresAt) < Date.now()) {
      await this.remove(id);
      return null;
    }
    try {
      return JSON.parse(await readFile(this.fileOf(id), 'utf8'));
    } catch {
      return null;
    }
  }

  /**
   * 改一份报告的公开状态。
   *   isPublic  true / false；null 表示不动
   *   lock      true：管理员撤下，之后所有者不能再自己公开；false：解除；不给表示不动
   * 改写是"读出来、改、整份写回去"，所以一次只做一个；状态没有变化时不动文件。
   * 被锁定的报告，所有者想公开会被拒绝（refused）。
   * @returns {Promise<null | {public: boolean, locked: boolean, changed: boolean, refused: boolean}>} 没有这份报告时为 null
   */
  setPublic(id, isPublic, { lock } = {}) {
    const run = this.updating
      .catch(() => {})
      .then(async () => {
        const doc = await this.get(id);
        if (!doc) return null;
        const was = { public: Boolean(doc.meta.public), locked: Boolean(doc.meta.locked) };
        const next = { public: isPublic == null ? was.public : Boolean(isPublic), locked: lock == null ? was.locked : Boolean(lock) };
        if (next.public && next.locked) return { ...was, changed: false, refused: true };
        const changed = next.public !== was.public || next.locked !== was.locked;
        if (changed) {
          doc.meta.public = next.public;
          if (next.locked) doc.meta.locked = true;
          else delete doc.meta.locked;
          const file = this.fileOf(id);
          await writeFile(`${file}.tmp`, JSON.stringify(doc), { mode: 0o600 });
          await rename(`${file}.tmp`, file);
          const s = this.index.get(id);
          // 写的这一会儿报告被删掉了：别把文件又留在盘上（重启时会被当成一份报告读回来）
          if (!s) {
            await unlink(file).catch(() => {});
            return null;
          }
          s.public = next.public;
          s.locked = next.locked;
          this.scheduleFlush();
        }
        return { ...next, changed, refused: false };
      });
    this.updating = run;
    return run;
  }

  async remove(id) {
    if (!this.index.delete(id)) return false;
    this.scheduleFlush();
    await unlink(this.fileOf(id)).catch(() => {});
    return true;
  }

  /**
   * 检测者选择公开的报告（新的在前）：全站报告和侧边栏里最近的检测都从这里取。
   * 演示报告、没跑完的检测、绘图对比（没有总分）和已过期的不算。
   */
  publicSummaries() {
    const now = Date.now();
    return [...this.index.values()]
      // 公共 API 提交的检测只给调用方看，永远不进全站报告（即使有人手动改了 meta.public 也不公开）
      .filter((s) => s.public && s.source !== 'api' && s.status === 'done' && !s.demo && s.suite !== 'draw' && typeof s.total === 'number' && Date.parse(s.expiresAt) >= now)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  /** 管理页用：公开中的和被管理员撤下的报告（新的在前，最多 300 份）。 */
  moderation() {
    return [...this.index.values()]
      .filter((s) => (s.public || s.locked) && !s.demo)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 300);
  }

  /** 清理过期报告；总数超限时从最旧的删起。 */
  async sweep() {
    const now = Date.now();
    const all = [...this.index.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    let over = all.length - this.maxReports;
    let removed = 0;
    for (const s of all) {
      if (Date.parse(s.expiresAt) < now || over > 0) {
        await this.remove(s.id);
        removed++;
        over--;
      }
    }
    return removed;
  }

  stats() {
    let bytes = 0;
    for (const s of this.index.values()) bytes += s.bytes ?? 0;
    return { reports: this.index.size, bytes };
  }
}
