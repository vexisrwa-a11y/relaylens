// 时间线图的悬停层：竖线吸附到最近的一块内容，提示框先给数值再给说明。
// 键盘也能用：聚焦图表后按左右方向键逐块移动。提示框里的内容在"数据表"里都能查到。
import { TIMELINE_GEOM } from './report-charts.mjs';

const { W, H, M } = TIMELINE_GEOM;
const PW = W - M.l - M.r;
const PH = H - M.t - M.b;

function setup(wrap) {
  let pts;
  try {
    pts = JSON.parse(wrap.dataset.points ?? '[]');
  } catch {
    return;
  }
  const xMax = Number(wrap.dataset.xmax);
  const yMax = Number(wrap.dataset.ymax);
  const svg = wrap.querySelector('svg.chart');
  const hover = svg?.querySelector('.hover');
  const tip = wrap.querySelector('.chart-tip');
  if (!pts.length || !svg || !hover || !tip || !(xMax > 0) || !(yMax > 0)) return;
  const [cross, ring, dot] = hover.children;
  const X = (t) => M.l + (t / xMax) * PW;
  const Y = (c) => M.t + PH - (c / yMax) * PH;
  let index = -1;

  const show = (i) => {
    index = Math.max(0, Math.min(pts.length - 1, i));
    const [t, c] = pts[index];
    const prev = index > 0 ? pts[index - 1][1] : 0;
    const x = X(t);
    const y = Y(c);
    cross.setAttribute('x1', x);
    cross.setAttribute('x2', x);
    for (const el of [ring, dot]) {
      el.setAttribute('cx', x);
      el.setAttribute('cy', y);
    }
    hover.setAttribute('visibility', 'visible');
    tip.textContent = '';
    const value = document.createElement('strong');
    value.textContent = `累计 ${c.toLocaleString('en-US')} 字符`;
    const when = document.createElement('span');
    when.textContent = `第 ${Math.round(t)} 毫秒 · 第 ${index + 1} / ${pts.length} 块 · 本块 +${c - prev}`;
    tip.append(value, when);
    tip.hidden = false;
    // 提示框跟着数据点走，但不超出图表边界
    const box = svg.getBoundingClientRect();
    const scale = box.width / W;
    const left = x * scale - wrap.scrollLeft;
    const tw = tip.offsetWidth;
    const pos = left + 14 + tw > wrap.clientWidth ? left - 14 - tw : left + 14;
    tip.style.left = `${Math.max(0, pos)}px`;
    tip.style.top = `${Math.max(0, y * scale - tip.offsetHeight - 10)}px`;
  };

  const hide = () => {
    hover.setAttribute('visibility', 'hidden');
    tip.hidden = true;
    index = -1;
  };

  const nearest = (clientX) => {
    const box = svg.getBoundingClientRect();
    const t = (((clientX - box.left) / box.width) * W - M.l) / PW * xMax;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid][0] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && Math.abs(pts[lo - 1][0] - t) <= Math.abs(pts[lo][0] - t) ? lo - 1 : lo;
  };

  svg.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
  svg.addEventListener('pointerleave', hide);
  wrap.tabIndex = 0;
  wrap.setAttribute('aria-label', '内容到达时间线。按左右方向键逐块查看。');
  wrap.addEventListener('focus', () => show(pts.length - 1));
  wrap.addEventListener('blur', hide);
  wrap.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -10, PageDown: 10 }[e.key];
    if (e.key === 'Home') show(0);
    else if (e.key === 'End') show(pts.length - 1);
    else if (step) show((index < 0 ? pts.length - 1 : index) + step);
    else return;
    e.preventDefault();
  });
}

/** 给容器里的所有时间线图装上悬停层。 */
export function attachChartHover(root) {
  for (const wrap of root.querySelectorAll('.chart-wrap[data-chart="stream"]')) setup(wrap);
}
