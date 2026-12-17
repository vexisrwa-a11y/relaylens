// 整份报告的渲染入口。renderReport() 返回一段 HTML 字符串：
// 网站把它放进页面，导出功能把它包进一个独立的 HTML 文件 —— 两边看到的是同一份内容。
//
// 顶部是"鉴定证书卡"：深色墨黑底 + 暖金描边，包含证书编号、模型、检测时间、套餐、协议、实测消耗、
// 结论、等级、分数环、渠道与官 Key 徽标、发现列表、维度条、印章与验真链接；网页上的操作按钮
// （分享、公开、删除、下载、打印）由 o.actions / o.tools 传进来，离线导出不传，卡片照样完整可读。
import { html, STATUS, SUITE_TITLE, HIDDEN, HIDDEN_NOTE, fmtTime, fmtTimeUTC, fmtDuration, fmtNum, toneOfScore } from './util.mjs';
import { icon } from './icons.mjs';
import { meter, segBar, scoreRing } from './report-charts.mjs';
import { probeCard, chip } from './report-probe.mjs';
import { statsSection, gatewaySection, comparisonSection, signalsSection, failureSection, methodSection } from './report-sections.mjs';
import { drawReportBody } from './draw-view.mjs';
import { channelSection, quizSection, channelProbe, channelView, channelBadge, channelFakeState } from './report-extra.mjs';
import { certMeta } from './certificate.mjs';

const VERDICT_ICON = { ok: '✓', warn: '!', bad: '✕', muted: '?', info: 'i' };
const FINDING = { critical: ['确凿', 'bad'], bad: ['异常', 'bad'], warn: ['疑点', 'warn'], note: ['说明', 'muted'] };
const TONES = new Set(['ok', 'warn', 'bad', 'muted', 'info']);

/** "仅检测者可见"的小标记（带一个划掉的眼睛）。 */
export const hiddenMark = () => html`<span class="rp-hidden" title="${HIDDEN_NOTE}">${icon('hide', 14)}${HIDDEN}</span>`;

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

/** 渠道判定的关键指标，做成一排小标签放在证书卡里（完整的判定在"身份与渠道"一节）。 */
function channelChips(report) {
  const v = channelView(report);
  if (!v.rows.length) return '';
  return html`<div class="vchips"><span class="vchips-h">${v.title}</span>${v.rows.map((r) => html`<a class="vchip tone-${TONES.has(r.tone) ? r.tone : 'muted'}" href="#sec-channel">${r.label}<b>${r.value}</b></a>`)}</div>`;
}

/** 从报告里取指纹探针的事实，兼容新旧报告（新报告有 metrics.fpState / fpTopName，旧报告只有 metrics.fpTop / table）。 */
const fpCanon = (s) =>
  String(s ?? '')
    .toLowerCase()
    .trim()
    .replace(/^.*\//, '')
    .replace(/[-@_](20\d{6})$/, '')
    .replace(/[^a-z0-9]/g, '');

function fingerprintInfo(report) {
  const p = (report.probes ?? []).find((x) => x.id === 'identity.fingerprint');
  if (!p) return { p: null, state: null, fake: false, suspicious: false, error: false };
  const m = p.metrics ?? {};
  const topRow = p.table?.head?.[0] === '候选模型' ? p.table.rows?.[0] ?? [] : [];
  const claimed = String(m.claimed ?? report.target?.model ?? '').trim();
  const actual = String(m.fpTopName ?? m.fpTop ?? topRow[0] ?? '').trim();
  let prob = typeof m.fpProb === 'number' ? m.fpProb : null;
  if (prob == null && typeof topRow[2] === 'string') {
    const n = Number.parseFloat(topRow[2]);
    if (Number.isFinite(n)) prob = n / 100;
  }
  const state = m.fpState || (p.critical && p.status === 'fail' ? 'fake' : null);
  const confirmedProb = typeof prob === 'number' && prob >= 0.999;
  // 对齐 target 的报告显示规则：声称型号与实际归因不同（含同家族不同型号），且置信度 ≥99.9% → 假；
  // 置信度不足时只标"可疑"。这条规则对旧报告也会即时生效（旧报告可能存的是 suspicious）。
  const claimedC = fpCanon(claimed);
  const actualC = fpCanon(actual);
  const differs = Boolean(claimedC && actualC && claimedC !== actualC && !(claimedC === 'deepseekv41flash' && actualC.startsWith(claimedC)));
  const fake = Boolean((p.critical && p.status === 'fail' && (state === 'fake' || differs)) || ((state === 'fake' || differs) && confirmedProb));
  const suspicious = !fake && (state === 'suspicious' || differs || (state === 'fake' && !confirmedProb));
  const error = !['pass', 'warn', 'fail', 'info'].includes(p.status) || p.status === 'error';
  const family = String(m.fpFamilyName ?? p.kv?.家族?.split('（')[0] ?? topRow[1] ?? '').trim();
  const familyProb = typeof m.fpFamilyProb === 'number' ? m.fpFamilyProb : null;
  const used = typeof m.usedSamples === 'number' ? m.usedSamples : null;
  const total = typeof m.totalSamples === 'number' ? m.totalSamples : p.requestCount ?? p.requests?.length ?? null;
  return { p, m, state, claimed, actual, prob, family, familyProb, used, total, fake, suspicious, error, topRow };
}

/** 渠道与指纹合起来看：任意一项不符合，就把整份报告判为"疑似掺水 / 假"。 */
function reportFakeInfo(report) {
  const fp = fingerprintInfo(report);
  const cv = channelView(report);
  const cf = channelFakeState(cv);
  return { fp, cv, cf, fake: Boolean(fp.fake || cf.fake), suspicious: Boolean(fp.suspicious || cf.suspicious) };
}

const pct1 = (x) => (typeof x === 'number' && Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—');

/**
 * 模型指纹归因卡：对齐 chanshui 报告里最醒目的那张卡。
 * 左边"声称 / 实际"，右边红章"假 / 可疑"；下面给家族、候选、有效样本和折叠的原始挑战证据。
 */
function fingerprintSection(report) {
  const f = fingerprintInfo(report);
  const p = f.p;
  if (!p || p.status === 'skip') return '';
  const st = STATUS[p.status] ?? STATUS.error;
  const seal = f.fake
    ? html`<div class="fake-seal is-fake" role="img" aria-label="模型指纹判定：假"><span>假</span></div>`
    : f.suspicious
      ? html`<div class="fake-seal is-suspicious" role="img" aria-label="模型指纹判定：可疑"><span>可疑</span></div>`
      : '';
  const scoreText = p.status === 'pass' ? '一致' : p.status === 'fail' ? '不符' : p.status === 'warn' ? '存疑' : p.status === 'error' ? '采样失败' : st.label;
  const cands = (p.table?.head?.[0] === '候选模型' ? (p.table.rows ?? []) : []).slice(0, 3).map((r) => {
    const text = String(r[2] ?? '—');
    const n = Number.parseFloat(text);
    return { name: r[0] ?? '—', family: r[1] ?? '', prob: Number.isFinite(n) ? n / 100 : 0, text };
  });
  const sampleText = f.used != null && f.total != null ? `有效样本 ${f.used} / ${f.total}` : p.kv?.['有效样本'] ? `有效样本 ${p.kv['有效样本']}` : '';
  const actualClass = f.fake ? 'is-bad' : f.error ? 'is-muted' : f.suspicious ? 'is-warn' : 'is-ok';
  const actualText = f.actual || (f.error ? '未归因' : f.suspicious ? `疑似 ${f.claimed}` : '证据不足');
  return html`<section class="card fp-card${f.fake ? ' is-fake' : f.suspicious ? ' is-suspicious' : ''}" id="sec-fingerprint" data-fp-state="${f.state ?? 'unknown'}">
<div class="card-h"><h2>模型指纹归因</h2><span class="card-score tone-${f.fake ? 'bad' : st.tone}">${scoreText}</span></div>
<div class="fp-claim-band${seal ? ' has-seal' : ''}">
<div class="fp-claim">
<p><span>声称</span><b>${f.claimed || '—'}</b></p>
<p><span>实际</span><b class="${actualClass}">${actualText}</b></p>
</div>${seal}
</div>
<p class="fp-basis">数字归因 · 按数字基线候选比较${f.family ? html` · ${f.family} 家族概率 ${pct1(f.familyProb)}` : ''}。</p>
${f.actual && !f.error ? html`<div class="fp-lead"><strong>${f.actual}</strong><b>${pct1(f.prob)}</b></div>
<div class="fp-lead-bar">${meter((f.prob ?? 0) * 100, f.fake ? 'bad' : f.suspicious ? 'warn' : 'ok', `${f.actual} ${pct1(f.prob)}`)}</div>` : ''}
${cands.length ? html`<ul class="fp-cands">${cands.map((c) => html`<li><span class="fp-cand-name">${c.name}</span><span class="fp-cand-fam">${c.family}</span><span class="fp-cand-bar">${meter(c.prob * 100, c.name === f.actual && f.fake ? 'bad' : 'muted', `${c.name} ${c.text}`)}</span><b>${c.text}</b></li>`)}</ul>` : ''}
${sampleText ? html`<p class="fp-meta">${sampleText}${p.status === 'error' ? ' · 采样失败，无法完成归因' : ''}</p>` : ''}
<details class="fp-proof"><summary>数字挑战原始证据（${p.requestCount ?? p.requests?.length ?? 0} 次请求）</summary>${probeCard(p, report.media)}</details>
<p class="card-foot">${f.fake ? '指纹在 99.9% 以上置信度下指向另一个模型：这不是相邻版本的随机波动，按"假"处理，指纹分已扣掉。' : f.error ? '这次没有拿到足够的有效数字。新检测会自动补采并提高输出预算；如仍失败，可重试或配置官方对照组。' : '只有指纹以 99.9% 以上置信度指向另一个型号时才判假；同家族但置信度不足时只标"可疑"。'}</p>
</section>`;
}

/** 页眉：模型、时间、证书编号、报告编号、操作与元信息（对齐 target 的白色报告头）。 */
function reportHead(report, o) {
  const t = report.target;
  const c = report.control;
  const u = report.usage;
  const cert = certMeta(report, o);
  const time = o.utc ? fmtTimeUTC(report.createdAt) : fmtTime(report.createdAt);
  const tokens = u ? (u.inputTokens ?? 0) + (u.outputTokens ?? 0) : 0;
  const failed = report.status === 'failed';
  const canCert = report.status === 'done' && report.suite !== 'draw' && !report.demo;
  const stampText = report.demo ? '演示数据' : report.status === 'cancelled' ? '已取消' : failed ? '未完成' : '已签章';
  const showVerify = canCert && !(o.utc && !/^https?:\/\//i.test(cert.verifyUrl));
  const items = [
    ['接口地址', t.baseUrl ? html`<code>${t.baseUrl}</code>` : hiddenMark()],
    ['模型系列', t.family?.known ? t.family.label : html`<span class="muted">未收录的型号，部分检测没有官方基线</span>`],
    ['协议', t.protocolLabel ?? '未能确定'],
    ['用时', fmtDuration(report.durationMs)],
    ['官方对照组', c ? (c.ok ? c.host || hiddenMark() : '配置了，但没能用上') : '未配置'],
  ];
  return html`<header class="card rp-doc-head" id="sec-cert">
<div class="rp-doc-top">
<p class="rp-doc-kind"><span class="rp-doc-tag">鉴定报告</span>${report.suite === 'draw' ? '绘图对比报告' : '中转站检测报告'}<span class="rp-doc-sep" aria-hidden="true">/</span>${SUITE_TITLE[report.suite] ?? report.suite}</p>
<div class="rp-doc-actions">${o.actions ?? ''}</div>
</div>
<div class="rp-doc-title-row">
<div class="rp-doc-title">
<h1 class="rp-doc-model">${t.model}</h1>
<p class="rp-doc-sub"><span>检测时间 ${time}</span>${tokens ? html`<span>实测消耗 <b>${fmtNum(tokens)}</b> token${u.requests ? ` · ${u.requests} 次请求` : ''}</span>` : ''}</p>
</div>
<span class="rp-doc-status tone-${failed ? 'muted' : report.demo ? 'warn' : 'ok'}">${stampText}</span>
</div>
${report.demo ? html`<p class="banner"><strong>演示数据。</strong>这份报告检测的是本站内置的模拟中转站（角色 ${report.demo.persona}：${report.demo.note}），不代表任何真实服务。</p>` : ''}
${report.status === 'cancelled' ? html`<p class="banner">这次检测被中途取消，结果不完整。</p>` : ''}
<div class="rp-doc-band">
<span class="rp-doc-band-item"><i>报告编号</i><code>${report.id}</code></span>
<span class="rp-doc-band-item"><i>证书编号</i><code>${cert.certNo}</code></span>
<span class="rp-doc-band-item"><i>有效期</i>报告保留 30 天</span>
${canCert ? html`<span class="rp-doc-band-item"><i>签章</i><span class="rp-doc-signed">${report.seal ? `${report.seal.alg ?? 'HMAC-SHA256'} 已签章` : '已签章'}</span></span>` : ''}
</div>
<div class="rp-doc-meta"><dl class="rp-meta">${items.map(([k, val]) => html`<div><dt>${k}</dt><dd>${val}</dd></div>`)}</dl></div>
${showVerify ? html`<p class="cert-verify">${icon('seal', 14)}<span>验真</span><a href="${cert.verifyUrl}" rel="noopener">${cert.verifyUrl}</a><code>${cert.certNo}</code>${cert.signed ? html`<span class="cert-verify-ok">已签章</span>` : ''}</p>` : ''}
${o.tools ?? ''}
</header>`;
}

/** 结论卡：对齐 target 的"渠道真实度"——大分数环、疑似掺水 / 存在疑点、发现、买前建议、维度分与渠道标签。 */
function verdictCard(report) {
  const v = report.verdict ?? {};
  const s = report.score ?? {};
  const failed = report.status === 'failed';
  const info = reportFakeInfo(report);
  const tone = TONES.has(v.tone) ? v.tone : 'muted';
  const fake = info.fake;
  const level = fake ? 'fake' : v.level ?? 'unknown';
  const label = fake ? '疑似掺水' : v.label ?? '—';
  const headline = info.fp.fake ? '指纹在 99.9% 以上置信度下指向另一个模型，总分已扣掉指纹分。' : v.headline ?? '';
  const adviceTone = fake || v.level === 'risky' ? 'bad' : v.level === 'caution' ? 'warn' : v.level === 'trusted' ? 'ok' : 'muted';
  const advice = fake
    ? info.fp.fake
      ? '高危掺水：建议立即暂缓使用，并复核指纹与渠道证据。'
      : '渠道不符合：建议暂缓使用，并复核渠道逐项校验。'
    : v.level === 'risky'
      ? '风险较高：建议暂缓使用，并把确凿证据对应的检测项复核一遍。'
      : v.level === 'caution'
        ? '存在疑点：建议结合官方对照组或深度审计再确认，不要只看总分。'
        : v.level === 'trusted'
          ? '本次未发现明显异常；仍建议用官方对照组和实际业务场景复测。'
          : '证据不足：建议补齐失败项或重新检测后再判断。';
  const body = [
    failed ? '' : findingList(report.findings ?? []),
    s.capped ? html`<p class="verdict-note">${s.capped.reason}</p>` : '',
    failed ? '' : html`<p class="verdict-note">覆盖率 ${s.coverage ?? 0}%：有 ${s.coverage ?? 0}% 的检测项（按权重）拿到了可判定的结果。</p>`,
  ].filter((x) => String(x).trim());
  const hasScore = !failed && s.total != null;
  return html`<section class="card rp-doc-hero tone-${tone}${fake ? ' is-fake' : ''}" data-level="${level}" data-severity="${tone}">
${report.rescored?.note ? html`<p class="rp-rescore">${icon('refresh', 14)}<span>${report.rescored.note}</span></p>` : ''}
<p class="rp-hero-kicker">渠道真实度</p>
<div class="rp-hero-main">
<div class="rp-hero-gauge tone-${tone}" aria-label="综合得分 ${hasScore ? s.total : '无'}，等级 ${s.grade ?? '—'}">
${hasScore ? scoreRing(s.total) : ''}
<div class="score-num">${hasScore ? s.total : '—'}</div>
<div class="rp-hero-side"><span class="score-of">/ 100</span><span class="grade">等级 ${s.grade ?? '—'}</span></div>
</div>
<div class="rp-hero-copy">
<p class="verdict-label"><span class="chip-ico" aria-hidden="true">${VERDICT_ICON[tone] ?? '?'}</span>${label}${fake ? html`<span class="fake-pill" aria-label="判定为假">假</span>` : ''}</p>
<p class="verdict-headline">${headline}</p>
${failed ? '' : html`<div class="rp-hero-chan">${channelBadge(report)}</div>`}
${body.length ? html`<div class="rp-hero-body">${body}</div>` : ''}
</div>
</div>
<p class="rp-advice tone-${adviceTone}"><b>买前建议</b>${advice}</p>
${!failed ? dimGrid(report) : ''}
${!failed ? strip(report) : ''}
${!failed ? channelChips(report) : ''}
</section>`;
}

/**
 * 鉴定证书卡：页眉 + 结论（非绘图报告）合成一张深色证书。
 * 离线导出（不传 actions / tools）时仍然完整；打印时由 report.css 的 @media print 切回浅色高对比。
 */
function certHead(report, o, withVerdict) {
  const t = report.target;
  const c = report.control;
  const u = report.usage;
  const cert = certMeta(report, o);
  const siteName = o.siteName || '星辰模型检测';
  const time = o.utc ? fmtTimeUTC(report.createdAt) : fmtTime(report.createdAt);
  const tokens = u ? (u.inputTokens ?? 0) + (u.outputTokens ?? 0) : 0;
  const v = report.verdict ?? {};
  const s = report.score ?? {};
  const failed = report.status === 'failed';
  const tone = TONES.has(v.tone) ? v.tone : 'muted';
  const seal = report.seal;
  // 只有完成的正式检测才签发鉴定证书（失败、取消、绘图对比、演示数据都不签发；它们仍显示报告本身）
  const canCert = report.status === 'done' && report.suite !== 'draw' && !report.demo;
  const stampText = report.demo ? '演示数据' : report.status === 'cancelled' ? '已取消' : failed ? '未完成' : '已鉴定';
  // 离线导出没有站点地址时，验真链接只剩 "#/verify?..."，点了没反应 —— 这种情况直接省略
  const showVerify = canCert && !(o.utc && !/^https?:\/\//i.test(cert.verifyUrl));
  const items = [
    ['接口地址', t.baseUrl ? html`<code>${t.baseUrl}</code>` : hiddenMark()],
    ['模型系列', t.family?.known ? t.family.label : html`<span class="muted">未收录的型号，部分检测没有官方基线</span>`],
    ['协议', t.protocolLabel ?? '未能确定'],
    ['用时', fmtDuration(report.durationMs)],
    ['官方对照组', c ? (c.ok ? c.host || hiddenMark() : '配置了，但没能用上') : '未配置'],
    ['报告编号', html`<code>${report.id}</code>`],
  ];

  let verdictBlock = '';
  if (withVerdict) {
    const body = [
      failed ? '' : findingList(report.findings ?? []),
      s.capped ? html`<p class="verdict-note">${s.capped.reason}</p>` : '',
      failed ? '' : html`<p class="verdict-note">覆盖率 ${s.coverage}%：有 ${s.coverage}% 的检测项（按权重）拿到了可判定的结果。</p>`,
    ].filter((x) => String(x).trim());
    verdictBlock = html`<div class="cert-verdict">
<div class="score cert-gauge" aria-label="综合得分 ${s.total ?? '无'}，等级 ${s.grade ?? '—'}">
${failed || s.total == null ? '' : scoreRing(s.total)}
<div class="score-num">${failed || s.total == null ? '—' : s.total}</div>
<div class="score-side"><span class="score-of">/ 100</span><span class="grade">等级 ${s.grade ?? '—'}</span></div>
</div>
<div class="verdict-head cert-vhead">
<p class="verdict-label"><span class="chip-ico" aria-hidden="true">${VERDICT_ICON[tone] ?? '?'}</span>${v.label ?? '—'}</p>
<p class="verdict-headline">${v.headline ?? ''}</p>
</div>
<div class="verdict-body cert-vbody">
${channelBadge(report)}
${body.length ? body : ''}
</div>
</div>`;
  }

  return html`<header class="card cert tone-${tone}" id="sec-cert">
<div class="cert-mast">
<div class="cert-brand">
<span class="cert-emblem" aria-hidden="true">${icon('seal', 26)}</span>
<span class="cert-brand-text"><span class="cert-brand-org">${siteName}</span><span class="cert-brand-en">MODEL AUDIT CERTIFICATE</span></span>
</div>
<div class="cert-ident"><span class="cert-ident-k">证书编号 · CERT NO.</span><span class="cert-ident-v"><code>${cert.certNo}</code></span></div>
</div>
<div class="cert-rule" aria-hidden="true"></div>
<div class="cert-top">
<div class="cert-title-wrap">
<p class="cert-kind"><span class="cert-tag">鉴定报告</span>${report.suite === 'draw' ? '绘图对比报告' : '中转站检测报告'}<span class="cert-sep" aria-hidden="true">/</span>${SUITE_TITLE[report.suite] ?? report.suite}</p>
<h1 class="cert-model">${t.model}</h1>
<p class="cert-sub">
<span class="cert-sub-item"><i>检测时间</i>${time}</span>
<span class="cert-sub-item"><i>套餐</i>${SUITE_TITLE[report.suite] ?? report.suite}</span>
<span class="cert-sub-item"><i>协议</i>${t.protocolLabel ?? '未能确定'}</span>
${tokens ? html`<span class="cert-sub-item"><i>实测消耗</i><b>${fmtNum(tokens)}</b> token${u.requests ? html` · ${u.requests} 次请求` : ''}</span>` : ''}
</p>
</div>
<div class="cert-stamp" aria-hidden="true"><span class="cert-stamp-t">${stampText}</span><span class="cert-stamp-s">${seal ? `${seal.alg ?? 'HMAC-SHA256'} 签章` : '未签章'}</span></div>
</div>
${report.demo ? html`<p class="banner"><strong>演示数据。</strong>这份报告检测的是本站内置的模拟中转站（角色 ${report.demo.persona}：${report.demo.note}），不代表任何真实服务。</p>` : ''}
${report.status === 'cancelled' ? html`<p class="banner">这次检测被中途取消，结果不完整。</p>` : ''}
${verdictBlock}
${withVerdict && !failed ? dimGrid(report) : ''}
${withVerdict && !failed ? strip(report) : ''}
${withVerdict && !failed ? channelChips(report) : ''}
<div class="rp-box cert-meta-box"><dl class="rp-meta">${items.map(([k, val]) => html`<div><dt>${k}</dt><dd>${val}</dd></div>`)}</dl>${o.actions ?? ''}</div>
${showVerify ? html`<p class="cert-verify">${icon('seal', 14)}<span>验真</span><a href="${cert.verifyUrl}" rel="noopener">${cert.verifyUrl}</a><code>${cert.certNo}</code>${cert.signed ? html`<span class="cert-verify-ok">已签章</span>` : ''}</p>` : ''}
${o.tools ?? ''}
</header>`;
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
    // 指纹归因卡已经提到"身份与渠道"里单独展示；逐项明细里不再重复一遍。
    const list = report.probes.filter((p) => p.group === d.id && p.id !== 'identity.fingerprint');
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
 * @param {{siteName?: string, siteUrl?: string|null, cert?: object|null, utc?: boolean, art?: (probeId: string, side: 'target'|'control') => string, metrics?: string[][], actions?: unknown, tools?: unknown, probeTools?: unknown}} [o]
 *   actions / tools / probeTools：网页上的操作按钮（html`` 的结果），分别放在证书卡的信息框里、证书卡底部、逐项明细的标题行；导出文件不传
 *   cert：服务端给的证书元信息（doc.cert）；没有时按 XC-YYYYMMDD(UTC+8)-<id 前8位大写> 兜底
 *   art：模型画作的图片地址（网页上指向本站的画作接口；不给则内嵌为 data: 地址，导出离线文件时用）
 * @returns {string}
 */
export function renderReport(report, o = {}) {
  if (report.suite === 'draw' && report.status !== 'failed') {
    return String(html`<article class="report report-draw" data-report="${report.id}">
${reportHead(report, o)}
${drawReportBody(report, o)}
</article>`);
  }
  const failed = report.status === 'failed';
  return String(html`<article class="report" data-report="${report.id}">
${reportHead(report, o)}
${verdictCard(report)}
${failureSection(report)}
${group('身份与渠道', [{ body: signalsSection(report), wide: true }, { body: fingerprintSection(report) }, { body: channelSection(report) }, { body: failed ? '' : gatewaySection(report) }])}
${group('能力与性能', [{ body: quizSection(report) }, { body: failed ? '' : statsSection(report) }, { body: comparisonSection(report), wide: true }])}
${probes(report, o)}
${methodSection(report, o)}
</article>`);
}

export { chip, STATUS, channelProbe };
