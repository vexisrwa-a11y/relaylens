// 报告里的图形：全部是纯字符串拼出来的 SVG，尺寸用属性而不是内联样式（站点的 CSP 不允许内联样式）。
// 颜色全部走 CSS 变量（见 report.css），亮色/暗色各有一套取值。
import { html, raw, fmtNum } from './util.mjs';

/** 单行"进度条"：填充色表示严重程度，轨道是同一色系的浅色。h：条的粗细（像素）。 */
export function meter(value, tone, label, h = 8) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return html`<svg class="meter tone-${tone}" width="100%" height="${h}" role="img" aria-label="${label}"><rect class="meter-track" width="100%" height="${h}" rx="${h / 2}"/>${v > 0 ? html`<rect class="meter-fill" width="${v}%" height="${h}" rx="${h / 2}"/>` : ''}</svg>`;
}

/**
 * 总分的仪表环：一段 300° 的弧（缺口朝下），亮的那一段是得分。
 * 虚线长度按圆的实际周长换算（半径 52 → 周长约 326.7，300° 的弧约 272.3），不依赖 pathLength 属性 ——
 * 有些旧内核不支持它，环会画成几段碎线。"长出来"的动画见 lab.css。
 */
const RING_C = 326.73;
const RING_ARC = 272.27;
export function scoreRing(score) {
  const v = Math.max(0, Math.min(100, Number(score) || 0));
  const dash = Math.round((v / 100) * RING_ARC * 10) / 10;
  return html`<svg class="ring" viewBox="0 0 120 120" width="112" height="112" aria-hidden="true"><circle class="ring-track" cx="60" cy="60" r="52" stroke-dasharray="${RING_ARC} ${RING_C}" transform="rotate(120 60 60)"/>${v > 0 ? html`<circle class="ring-fill" cx="60" cy="60" r="52" stroke-dasharray="${dash} ${RING_C}" transform="rotate(120 60 60)"/>` : ''}</svg>`;
}

/** 细的分段条：一个整体拆成几部分。条上不写字，数字由旁边的图例给出。 */
export function segBar(parts, label) {
  const total = parts.reduce((a, p) => a + p.n, 0);
  if (!total) return html``;
  let x = 0;
  const rects = [];
  const gaps = [];
  for (const p of parts) {
    if (!p.n) continue;
    const w = (p.n / total) * 100;
    if (x > 0) gaps.push(html`<line class="seg-gap" x1="${x}%" x2="${x}%" y1="0" y2="8"/>`);
    rects.push(html`<rect class="seg tone-${p.tone}" x="${x}%" width="${w}%" height="8"><title>${p.label} ${p.n}</title></rect>`);
    x += w;
  }
  return html`<div class="segbar"><svg width="100%" height="8" role="img" aria-label="${label}">${rects}${gaps}</svg></div>`;
}

function niceTicks(max, count) {
  if (!(max > 0)) return [0, 1];
  const rawStep = max / count;
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rawStep - 1e-9);
  const ticks = [];
  for (let i = 0; i * step < max - step * 1e-6; i++) ticks.push(Math.round(i * step * 1e6) / 1e6);
  ticks.push(Math.round(ticks.length * step * 1e6) / 1e6);
  return ticks;
}

const W = 720;
const H = 250;
const M = { l: 54, r: 76, t: 26, b: 34 };
/** 时间线图的几何尺寸（悬停交互要用同一套坐标）。 */
export const TIMELINE_GEOM = { W, H, M };

/**
 * 流式内容到达时间线：横轴是请求发出后的时间，纵轴是累计收到的字符数。
 * 内容是一块一块到的，所以画成阶梯线：真流式是一串小台阶，"攒完再吐"是一条平线加一个陡升。
 */
export function streamTimeline(chart) {
  const pts = (chart?.points ?? []).filter((p) => Array.isArray(p) && p.length >= 2).map(([t, c]) => [Number(t), Number(c)]);
  if (!pts.length) return html`<p class="muted">没有收到任何内容块，无法绘制时间线。</p>`;
  const end = pts[pts.length - 1]; // 不用 .at(-1)：内核较旧的浏览器没有这个方法，整份报告会打不开
  const lastT = Math.max(Number(chart.totalMs) || 0, end[0]);
  const total = end[1];
  const xt = niceTicks(lastT, 5);
  const yt = niceTicks(total, 4);
  const xMax = xt[xt.length - 1];
  const yMax = yt[yt.length - 1];
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const X = (t) => M.l + (t / xMax) * pw;
  const Y = (c) => M.t + ph - (c / yMax) * ph;
  const r1 = (n) => Math.round(n * 10) / 10;
  let d = `M${r1(X(0))},${r1(Y(0))}`;
  for (const [t, c] of pts) d += `H${r1(X(t))}V${r1(Y(c))}`;
  if (lastT > end[0]) d += `H${r1(X(lastT))}`;
  const area = `${d}V${r1(Y(0))}H${r1(X(0))}Z`;
  const sec = xMax >= 10000;
  const xLabel = (t) => (sec ? `${Math.round((t / 1000) * 10) / 10}` : `${Math.round(t)}`);
  const first = Number(chart.firstMs);
  const hasFirst = Number.isFinite(first) && first >= 0 && first <= xMax;
  // 首字标注放在线的哪一侧：靠右时文字往左排，免得顶出画布
  const firstRight = hasFirst && X(first) > M.l + pw * 0.62;
  const endX = X(lastT);
  const endY = Y(total);
  return html`<div class="chart-wrap" data-chart="stream" data-points="${JSON.stringify(pts.length > 800 ? pts.filter((_, i) => i % Math.ceil(pts.length / 800) === 0 || i === pts.length - 1) : pts)}" data-xmax="${xMax}" data-ymax="${yMax}">
<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="流式内容到达时间线：${fmtNum(total)} 个字符在 ${Math.round(lastT)} 毫秒内分 ${pts.length} 块到达${hasFirst ? `，首块在第 ${Math.round(first)} 毫秒` : ''}">
${yt.map((v) => html`<line class="grid" x1="${M.l}" x2="${W - M.r}" y1="${r1(Y(v))}" y2="${r1(Y(v))}"/><text class="tick" x="${M.l - 8}" y="${r1(Y(v)) + 4}" text-anchor="end">${fmtNum(v)}</text>`)}
<line class="axis" x1="${M.l}" x2="${W - M.r}" y1="${r1(Y(0))}" y2="${r1(Y(0))}"/>
${xt.map((v) => html`<text class="tick" x="${r1(X(v))}" y="${H - M.b + 18}" text-anchor="middle">${xLabel(v)}</text>`)}
<text class="axis-title" x="${W - M.r}" y="${H - 2}" text-anchor="end">请求发出后的时间（${sec ? '秒' : '毫秒'}）</text>
<text class="axis-title" x="${M.l - 44}" y="12">累计收到的字符数</text>
${hasFirst ? html`<line class="mark-line" x1="${r1(X(first))}" x2="${r1(X(first))}" y1="${M.t}" y2="${r1(Y(0))}"/><text class="mark-label" x="${r1(X(first)) + (firstRight ? -6 : 6)}" y="${M.t + 10}" text-anchor="${firstRight ? 'end' : 'start'}">首块内容 ${Math.round(first)} 毫秒</text>` : ''}
<path class="area" d="${area}"/>
<path class="line" d="${d}"/>
<circle class="dot-ring" cx="${r1(endX)}" cy="${r1(endY)}" r="6"/><circle class="dot" cx="${r1(endX)}" cy="${r1(endY)}" r="4"/>
<text class="end-label" x="${r1(endX) + 10}" y="${r1(endY) + 4}">${fmtNum(total)} 字符</text>
<g class="hover" visibility="hidden"><line class="cross" y1="${M.t}" y2="${r1(Y(0))}"/><circle class="dot-ring" r="6"/><circle class="dot" r="4"/></g>
</svg>
<div class="chart-tip" hidden></div>
</div>
${raw(timelineTable(pts))}`;
}

function timelineTable(pts) {
  const shown = pts.length > 300 ? pts.filter((_, i) => i % Math.ceil(pts.length / 300) === 0 || i === pts.length - 1) : pts;
  let prev = 0;
  const rows = shown.map(([t, c], i) => {
    const row = `<tr><td>${i + 1}</td><td>${Math.round(t)}</td><td>${c}</td><td>${c - prev}</td></tr>`;
    prev = c;
    return row;
  });
  const note = shown.length < pts.length ? `<p class="muted">共 ${pts.length} 块，表中按间隔抽取了 ${shown.length} 块。</p>` : '';
  return `<details class="chart-table"><summary>查看数据表（${pts.length} 块）</summary>${note}<div class="table-scroll"><table class="data"><thead><tr><th>序号</th><th>到达时间（毫秒）</th><th>累计字符</th><th>本块字符</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></details>`;
}
