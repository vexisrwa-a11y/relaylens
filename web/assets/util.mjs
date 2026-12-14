// 浏览器和服务端（导出 HTML）共用的小工具。不依赖 DOM。
//
// html`` 模板默认对每个插值做 HTML 转义；只有显式包了 raw() 或本身是 html`` 的结果才原样输出。
// 报告里大量内容来自被测网关和模型的输出，一律视为不可信数据。

export class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

export const raw = (s) => new Raw(String(s ?? ''));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

function render(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += render(vals[i]) + strings[i + 1];
  return new Raw(out);
}

// —— 表格 ——
// 窄屏上有三种排法（样式在 report.css）：
//   默认   数据表：保持表格，放不下就横向滑动。短内容不换行（nw）；只有带超长连续字符串的格子才允许在任意位置断开（brk）。
//   stack  说明类的表（一列标题 + 几列说明）：每一行拆成一张小卡片，格子前面是它那一列的表头（data-th）。
//          再加 inline：格子里都是很短的属性（套餐、类型、权重……）时，把它们排在同一行。
//   rows   列表（我的报告、全站报告）：每一行排成一张两栏的小卡片。
const textOf = (v) => (Array.isArray(v) ? v.map(textOf).join('') : v instanceof Raw ? v.s.replace(/<[^>]*>/g, '') : String(v ?? ''));

function wrapClass(v) {
  const t = textOf(v).trim();
  if (/[^\s\u2E80-\u9FFF\uFF00-\uFFEF]{28,}/.test(t)) return 'brk';
  let w = 0;
  for (const ch of t) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1; // 中日韩字符算两格宽
  return w <= 18 ? 'nw' : '';
}

/**
 * @param {string[]} head 表头
 * @param {(unknown[] | {cells: unknown[], cls?: string})[]} rows 每个格子是一个值，或 {v, cls}
 * @param {{mode?: 'stack'|'rows', inline?: boolean, rowHead?: number|false, wide?: number[], cls?: string}} [o]
 *   rowHead 哪一列是行标题（默认第 0 列，false 表示没有）；wide 哪几列是成段的说明（堆叠时独占一行，不带小标题）
 */
export function tableOf(head, rows, o = {}) {
  const rowHead = o.rowHead === false ? -1 : (o.rowHead ?? 0);
  const wide = new Set(o.wide ?? []);
  const cell = (c, i) => {
    const x = c && typeof c === 'object' && !(c instanceof Raw) && !Array.isArray(c) ? c : { v: c };
    const auto = wide.has(i) ? 'wide' : /\b(nw|brk|wide)\b/.test(x.cls ?? '') ? '' : wrapClass(x.v);
    const cls = [x.cls, auto].filter(Boolean).join(' ');
    const attrs = html`${cls ? html` class="${cls}"` : ''} data-th="${head[i] ?? ''}"`;
    return i === rowHead ? html`<th scope="row"${attrs}>${x.v}</th>` : html`<td${attrs}>${x.v}</td>`;
  };
  const tr = (r) => (Array.isArray(r) ? html`<tr>${r.map(cell)}</tr>` : html`<tr${r.cls ? html` class="${r.cls}"` : ''}>${r.cells.map(cell)}</tr>`);
  return html`<div class="table-scroll"><table class="data${o.mode ? ` ${o.mode}` : ''}${o.inline ? ' inline' : ''}${o.cls ? ` ${o.cls}` : ''}"><thead><tr>${head.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows.map(tr)}</tbody></table></div>`;
}

export const STATUS = {
  pass: { label: '通过', tone: 'ok', icon: '✓' },
  warn: { label: '存疑', tone: 'warn', icon: '!' },
  fail: { label: '未通过', tone: 'bad', icon: '✕' },
  info: { label: '仅记录', tone: 'info', icon: 'i' },
  skip: { label: '不适用', tone: 'muted', icon: '–' },
  error: { label: '未完成', tone: 'muted', icon: '?' },
};

export const SUITE_TITLE = { quick: '快速体检', standard: '标准检测', deep: '深度审计', draw: '绘图对比' };

/** 别人打开的报告里，被测网关的地址（接口地址、域名、IP、证书主体）换成这句话。和服务端 redact.mjs 里的一致。 */
export const HIDDEN = '仅检测者可见';

/** 检测的地址"仅检测者可见"时的说明。 */
export const HIDDEN_NOTE = '被测的接口地址、域名和 IP 只有发起检测的浏览器看得到；分享出去的链接和下载的文件里都没有。';

const VERDICT_ICON = { ok: '✓', warn: '!', bad: '✕', muted: '?' };
/** 结论标签：颜色之外总带一个符号和文字，不靠颜色单独表意。 */
export const verdictChip = (tone, label) => html`<span class="chip tone-${tone ?? 'muted'}"><span class="chip-ico" aria-hidden="true">${VERDICT_ICON[tone] ?? '?'}</span>${label ?? '—'}</span>`;

const pad = (n) => String(n).padStart(2, '0');

/** 本地时区的"2026-12-07 22:57"。 */
export function fmtTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 一小时内"12 分钟前"，一天内"3 小时前"，更早的显示完整时间。 */
export function fmtAgo(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const s = (now - t) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return fmtTime(iso);
}

/** 北京时间的日期"2026-12-08"。服务端直出的页面用它：不随服务器所在的时区变。 */
export function fmtDay(iso) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? '—' : new Date(t + 8 * 3600000).toISOString().slice(0, 10);
}

/** 导出文件里用 UTC（看报告的人不一定和检测站在同一时区）。 */
export function fmtTimeUTC(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function fmtDuration(ms) {
  if (ms == null) return '—';
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} 秒`;
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

/** 1284 → "1,284"；12900 → "1.29 万"。 */
export function fmtNum(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e4).toFixed(v >= 1e6 ? 0 : 2).replace(/\.?0+$/, '')} 万`;
  return v.toLocaleString('en-US');
}

export function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** 分数 → 色调（与结论等级的阈值一致）。 */
export function toneOfScore(score) {
  if (score == null) return 'muted';
  if (score >= 85) return 'ok';
  if (score >= 60) return 'warn';
  return 'bad';
}

/** 尽量把一段 JSON 文本排版得好读；不是 JSON 就原样返回。 */
export function prettyJson(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return String(text ?? '');
  }
}
