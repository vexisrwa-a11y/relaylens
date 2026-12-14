// "相对官方的比例"条形图：每一行是一个指标，条的长度 = 中转站 ÷ 官方，100% 处有一条参考线。
// 纯字符串拼出来的 SVG，尺寸全部用属性（站点的 CSP 不允许内联样式）；条的"长出来"动画在 lab.css 里。
// 各行共用一个横轴（上限至少 150%、最多 300%），所以行与行之间可以直接比长短。
import { html, fmtNum } from './util.mjs';

const pct = (ratio) => `${Math.round(ratio * 100)}%`;

/**
 * @param {{label: string, target: number|null|undefined, control: number|null|undefined, unit?: string, chip?: unknown}[]} rows
 * @param {{targetName?: string, controlName?: string, caption?: string}} [o]
 */
export function ratioChart(rows, o = {}) {
  const targetName = o.targetName ?? '中转站';
  const controlName = o.controlName ?? '官方';
  const list = rows.filter((r) => r && Number.isFinite(r.target) && Number.isFinite(r.control) && r.control > 0 && r.target >= 0).map((r) => ({ ...r, ratio: r.target / r.control }));
  if (!list.length) return html``;
  const max = Math.min(3, Math.max(1.5, Math.ceil(Math.max(...list.map((r) => r.ratio)) * 4) / 4));
  const x = (v) => Math.round((Math.min(v, max) / max) * 1000) / 10;
  const ref = x(1);
  const val = (v, unit) => `${fmtNum(v)}${unit ? ` ${unit}` : ''}`;
  return html`<div class="ratio" data-reveal>
<div class="ratio-row ratio-axis" aria-hidden="true"><span></span><svg width="100%" height="16"><text x="0" y="12">0</text><text x="${ref}%" y="12" text-anchor="middle">${controlName} = 100%</text><text x="100%" y="12" text-anchor="end">${Math.round(max * 100)}%</text></svg><span></span><span></span></div>
${list.map((r) => {
    const over = r.ratio > max;
    const text = `${r.label}：${targetName} ${val(r.target, r.unit)}，${controlName} ${val(r.control, r.unit)}，相当于${controlName}的 ${pct(r.ratio)}`;
    return html`<div class="ratio-row"><span class="ratio-name">${r.label}</span>
<svg class="ratio-bar${over ? ' ratio-over' : ''}" width="100%" height="14" role="img" aria-label="${text}"><title>${text}</title><rect class="ratio-track" width="100%" height="14" rx="4"/>${r.ratio > 0 ? html`<rect class="ratio-fill" width="${Math.max(x(r.ratio), 0.6)}%" height="14" rx="4"/>` : ''}<line class="ratio-ref" x1="${ref}%" x2="${ref}%" y1="-3" y2="17"/></svg>
<strong class="ratio-pct">${pct(r.ratio)}</strong><span class="ratio-vals">${val(r.target, r.unit)} <span class="muted">/ ${controlName} ${val(r.control, r.unit)}</span>${r.chip ?? ''}</span></div>`;
  })}
${o.caption ? html`<p class="ratio-cap muted">${o.caption}</p>` : ''}
</div>`;
}
