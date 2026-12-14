// 整份报告的渲染入口。renderReport() 返回一段 HTML 字符串：
// 网站把它放进页面，导出功能把它包进一个独立的 HTML 文件 —— 两边看到的是同一份内容。
import { html, STATUS, SUITE_TITLE, HIDDEN, HIDDEN_NOTE, fmtTime, fmtTimeUTC, fmtDuration, fmtNum, toneOfScore } from './util.mjs';
import { icon } from './icons.mjs';
import { meter, segBar, scoreRing } from './report-charts.mjs';
import { probeCard, chip } from './report-probe.mjs';
import { statsSection, gatewaySection, comparisonSection, signalsSection, failureSection, methodSection } from './report-sections.mjs';
import { drawReportBody } from './draw-view.mjs';
import { channelSection, quizSection, channelProbe } from './report-extra.mjs';

const VERDICT_ICON = { ok: '✓', warn: '!', bad: '✕', muted: '?' };
const FINDING = { critical: ['确凿', 'bad'], bad: ['异常', 'bad'], warn: ['疑点', 'warn'], note: ['说明', 'muted'] };
const TONES = new Set(['ok', 'warn', 'bad', 'muted']);

/** "仅检测者可见"的小标记（带一个划掉的眼睛）。 */
export const hiddenMark = () => html`<span class="rp-hidden" title="${HIDDEN_NOTE}">${icon('hide', 14)}${HIDDEN}</span>`;

/**
 * 页眉卡片：大号的模型名、检测时间与实测消耗，下面一个灰底信息框（接口、协议、对照组……）。
 * 别人打开的报告（report.redacted）里没有接口地址：那一栏写"仅检测者可见"。
 * o.actions / o.tools 是网页上才有的操作按钮（分享、公开、下载……），导出的离线文件里没有。
 */
function head(report, o) {
  const t = report.target;
  const c = report.control;
  const u = report.usage;
  const time = o.utc ? fmtTimeUTC(report.createdAt) : fmtTime(report.createdAt);
  const tokens = u ? (u.inputTokens ?? 0) + (u.outputTokens ?? 0) : 0;
  const items = [
    ['接口地址', t.baseUrl ? html`<code>${t.baseUrl}</code>` : hiddenMark()],
    ['模型系列', t.family?.known ? t.family.label : html`<span class="muted">未收录的型号，部分检测没有官方基线</span>`],
    ['协议', t.protocolLabel ?? '未能确定'],
    ['用时', fmtDuration(report.durationMs)],
    ['官方对照组', c ? (c.ok ? c.host || hiddenMark() : '配置了，但没能用上') : '未配置'],
    ['报告编号', html`<code>${report.id}</code>`],
  ];
  return html`<header class="card rp-head">
<p class="rp-kind"><span class="rp-tag">报告</span>${report.suite === 'draw' ? '绘图对比报告' : '中转站检测报告'}<span class="rp-sep" aria-hidden="true">/</span>${SUITE_TITLE[report.suite] ?? report.suite}</p>
<h1 class="rp-title">${t.model}</h1>
<p class="rp-sub"><span class="rp-date">${time}</span>${tokens ? html`<span class="rp-usage">实测消耗 <b>${fmtNum(tokens)}</b> token${u.requests ? html`<small>${u.requests} 次请求</small>` : ''}</span>` : ''}</p>
${report.demo ? html`<p class="banner"><strong>演示数据。</strong>这份报告检测的是本站内置的模拟中转站（角色 ${report.demo.persona}：${report.demo.note}），不代表任何真实服务。</p>` : ''}
${report.status === 'cancelled' ? html`<p class="banner">这次检测被中途取消，结果不完整。</p>` : ''}
<div class="rp-box"><dl class="rp-meta">${items.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>${o.actions ?? ''}</div>
${o.tools ?? ''}
</header>`;
}

/** 结论卡片里的发现列表：每条带分级标签和"看证据"链接。 */
function findingList(list) {
  if (!list.length) return '';
  return html`<ul class="findings" id="sec-findings">${list.map((f) => {
    const [label, tone] = FINDING[f.critical ? 'critical' : f.tone] ?? FINDING.note;
    return html`<li class="finding tone-${tone}"><span class="tag tag-${f.critical ? 'critical' : tone}">${label}</span><span class="finding-text">${f.text}</span>${f.probe ? html`<a class="finding-link" href="#p-${f.probe}">看证据</a>` : ''}</li>`;
  })}</ul>
<p class="verdict-legend">"确凿"：技术上很难有别的解释。"异常"：明显偏离官方行为。"疑点"：值得留意，但可能有正当原因。</p>`;
}

function countsOf(report) {
  const total = { pass: 0, warn: 0, fail: 0, info: 0, skip: 0, error: 0 };
  for (const d of report.dimensions ?? []) for (const k of Object.keys(total)) total[k] += d.counts?.[k] ?? 0;
  return total;
}

/** 各维度得分：两列，每行"名称 …… 分数"，下面一根细条。点一下跳到那个维度的逐项明细。 */
function dimGrid(report) {
  const dims = (report.dimensions ?? []).filter((d) => (d.probes ?? []).length);
  if (!dims.length) return '';
  return html`<div class="vdims" id="sec-dims" data-reveal>${dims.map((d) => {
    const tone = toneOfScore(d.score);
    return html`<a class="vdim tone-${tone}" href="#d-${d.id}"><span class="vdim-name">${d.title}</span><span class="vdim-val">${d.score != null ? html`${d.score}<small>/100</small>` : '不计分'}</span><span class="vdim-bar">${meter(d.score ?? 0, tone, `${d.title} ${d.score ?? '无'} 分`, 4)}</span></a>`;
  })}</div>`;
}

/** 结论卡片底部的灰条：检测项的结果分布（分段条 + 带色点的计数，计数同时就是分段条的图例）。 */
function strip(report) {
  if (!report.probes.length) return '';
  const total = countsOf(report);
  const other = total.info + total.skip + total.error;
  const parts = [
    { tone: 'ok', n: total.pass, label: '通过' },
    { tone: 'warn', n: total.warn, label: '存疑' },
    { tone: 'bad', n: total.fail, label: '未通过' },
    { tone: 'muted', n: other, label: '不计分' },
  ];
  return html`<div class="vstrip">
<p class="vstrip-h">${report.probes.length} 项检测的结果分布</p>
${segBar(parts, `通过 ${total.pass}，存疑 ${total.warn}，未通过 ${total.fail}，不计分 ${other}`)}
<ul class="vstrip-items">${parts.map((p) => html`<li><span class="sw tone-${p.tone}" aria-hidden="true"></span>${p.label}<b>${p.n}</b></li>`)}<li class="vstrip-note">不计分 = 仅记录 ${total.info} + 不适用 ${total.skip} + 未完成 ${total.error}</li></ul>
</div>`;
}

/** 渠道判定的关键指标，做成一排小标签放在结论卡片里（完整的判定在"身份与渠道"一节）。 */
function channelChips(report) {
  const p = channelProbe(report);
  const c = p?.channel;
  if (!c?.rows?.length) return '';
  return html`<div class="vchips"><span class="vchips-h">${c.title}</span>${c.rows.map((r) => html`<a class="vchip tone-${TONES.has(r.tone) ? r.tone : 'muted'}" href="#sec-channel">${r.label}<b>${r.value}</b></a>`)}</div>`;
}

function verdict(report) {
  const v = report.verdict;
  const s = report.score;
  const failed = report.status === 'failed';
  const body = [
    failed ? '' : findingList(report.findings ?? []),
    s.capped ? html`<p class="verdict-note">${s.capped.reason}</p>` : '',
    failed ? '' : html`<p class="verdict-note">覆盖率 ${s.coverage}%：有 ${s.coverage}% 的检测项（按权重）拿到了可判定的结果。</p>`,
  ].filter((x) => String(x).trim());
  return html`<section class="card verdict tone-${v.tone}" id="sec-verdict">
<p class="sec-label">检测结论</p>
<div class="verdict-main">
<div class="score" aria-label="综合得分 ${s.total ?? '无'}，等级 ${s.grade}">
${failed || s.total == null ? '' : scoreRing(s.total)}
<div class="score-num">${failed || s.total == null ? '—' : s.total}</div>
<div class="score-side"><span class="score-of">/ 100</span><span class="grade">等级 ${s.grade}</span></div>
</div>
<div class="verdict-head">
<p class="verdict-label"><span class="chip-ico" aria-hidden="true">${VERDICT_ICON[v.tone] ?? '?'}</span>${v.label}</p>
<p class="verdict-headline">${v.headline}</p>
</div>
${body.length ? html`<div class="verdict-body">${body}</div>` : ''}
</div>
${failed ? '' : dimGrid(report)}
${failed ? '' : strip(report)}
${failed ? '' : channelChips(report)}
</section>`;
}

/**
 * 一组卡片，前面一条带小标题的分隔线。相邻的两张普通卡片并排成两列，"宽"卡片（图表、长表格）独占一行；
 * 一组里只剩一张时也独占一行。
 * @param {string} title
 * @param {{body: unknown, wide?: boolean}[]} items
 */
function group(title, items) {
  const list = items.filter((x) => String(x.body ?? '').trim());
  if (!list.length) return '';
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (!a.wide && b && !b.wide) {
      rows.push(html`<div class="rp-pair">${a.body}${b.body}</div>`);
      i++;
    } else rows.push(a.body);
  }
  return html`<div class="rp-group"><p class="sec-div"><span>${title}</span></p>${rows}</div>`;
}

function probes(report, o) {
  if (!report.probes.length) return '';
  return html`<div class="rp-group" id="sec-probes"><div class="sec-div"><span>逐项检测明细</span>${o.probeTools ?? ''}</div>
<div class="probe-sections">${(report.dimensions ?? []).map((d) => {
    const list = report.probes.filter((p) => p.group === d.id);
    if (!list.length) return '';
    const tone = toneOfScore(d.score);
    return html`<section class="card dim" id="d-${d.id}">
<div class="card-h"><h2>${d.title}</h2><span class="card-score tone-${tone}">${d.score != null ? html`${d.score}<small>/100</small>` : '不计分'}</span></div>
<p class="card-desc">${d.desc}</p>
<div class="probe-list">${list.map((p) => probeCard(p, report.media))}</div>
</section>`;
  })}</div></div>`;
}

/**
 * @param {object} report
 * @param {{siteName?: string, siteUrl?: string|null, utc?: boolean, art?: (probeId: string, side: 'target'|'control') => string, metrics?: string[][], actions?: unknown, tools?: unknown, probeTools?: unknown}} [o]
 *   actions / tools / probeTools：网页上的操作按钮（html`` 的结果），分别放在页眉信息框里、页眉底部、逐项明细的标题行；导出文件不传
 *   art：模型画作的图片地址（网页上指向本站的画作接口；不给则内嵌为 data: 地址，导出离线文件时用）
 * @returns {string}
 */
export function renderReport(report, o = {}) {
  if (report.suite === 'draw' && report.status !== 'failed') {
    return String(html`<article class="report report-draw" data-report="${report.id}">
${head(report, o)}
${drawReportBody(report, o)}
</article>`);
  }
  const failed = report.status === 'failed';
  return String(html`<article class="report" data-report="${report.id}">
${head(report, o)}
${verdict(report)}
${failureSection(report)}
${group('身份与渠道', [{ body: signalsSection(report), wide: true }, { body: channelSection(report) }, { body: failed ? '' : gatewaySection(report) }])}
${group('能力与性能', [{ body: quizSection(report) }, { body: failed ? '' : statsSection(report) }, { body: comparisonSection(report), wide: true }])}
${probes(report, o)}
${methodSection(report, o)}
</article>`);
}

export { chip, STATUS };
