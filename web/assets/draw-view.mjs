// "绘图对比"的模板（纯函数）：表单、示例画作、报告正文。服务端直出、浏览器重绘、导出 HTML 共用。
//
// 模型画的 SVG 一律以 <img> 显示：浏览器按图片渲染，不执行脚本、不加载外部资源。
// 网页上图片地址指向本站的画作接口（响应自带沙箱 CSP）；导出的离线文件里换成 data: 地址。
import { html, fmtNum } from './util.mjs';
import { icon } from './icons.mjs';
import { modelField } from './form-view.mjs';
import { ratioChart } from './ratio-chart.mjs';
import { scoreRing } from './report-charts.mjs';
import { probeCard, chip } from './report-probe.mjs';

const B64 = /^[A-Za-z0-9+/=]+$/;
const DEFAULT_METRICS = [['detail', '精细度', '分'], ['shapes', '图形数量', '个'], ['pathCommands', '路径细节', '段'], ['colors', '用色数量', '种'], ['gradients', '渐变与滤镜', '处'], ['animations', '动画数量', '处']];
const VERDICT_ICON = { ok: '✓', warn: '!', bad: '✕', muted: '?' };

export function drawFormTemplate(meta, saved = {}, { prefix = 'dr', intro = true } = {}) {
  const lab = (meta.labs ?? []).find((l) => l.id === 'draw');
  const kinds = lab?.probes ?? [];
  return html`<form class="form draw-form" data-draw-form novalidate autocomplete="off">
  ${intro ? html`<p class="tab-intro">让模型现场画一幅插画和一段循环动画，再与官方接口的同题画作并排比较。题目和校验码每次随机 —— 画得明显更糙，背后多半不是你买的那个模型。</p>` : ''}
  <div class="form-row">
    <div class="field"><label for="${prefix}-url">API 接口地址</label>
      <input id="${prefix}-url" name="baseUrl" type="text" inputmode="url" placeholder="https://api.example.com/v1" spellcheck="false" autocapitalize="off" value="${saved.baseUrl ?? ''}"></div>
    <div class="field"><label for="${prefix}-key">API 密钥</label>
      <div class="input-row"><input id="${prefix}-key" name="apiKey" type="password" placeholder="sk-…" spellcheck="false" autocomplete="off"><button type="button" class="btn" data-toggle-key>显示</button></div></div>
  </div>
  ${modelField(meta, prefix, saved.model ?? '')}
  <fieldset class="field"><legend>画什么</legend>
    <div class="pills">${kinds.map((p) => html`<label class="pill"><input type="checkbox" name="draw" value="${p.id.split('.')[1]}" checked><span>${icon(p.id.endsWith('motion') ? 'play' : 'image', 16)}${p.title}</span></label>`)}</div></fieldset>
  <fieldset class="field"><legend>官方对照（建议填写）</legend>
    <p class="hint">填一个官方接口的地址和密钥：同一道题两边各画一遍，报告才能算出"相对官方的比例"。不填则只展示画作，不做判定。</p>
    <div class="form-row three">
    <input name="controlUrl" type="text" inputmode="url" placeholder="https://api.anthropic.com" spellcheck="false" autocapitalize="off" aria-label="官方接口地址">
    <input name="controlKey" type="password" placeholder="官方接口的密钥" spellcheck="false" autocomplete="off" aria-label="官方接口的密钥">
    <input name="controlModel" type="text" placeholder="官方接口上的模型名（留空则与上面相同）" spellcheck="false" autocapitalize="off" aria-label="官方接口上的模型名"></div></fieldset>
  <p class="form-error" data-error role="alert" hidden></p>
  <div class="form-foot">
    <div class="form-notes"><p class="estimate">每幅画输出约 4 千～1.6 万 token，通常 1～3 分钟画完；填了官方对照时，官方那把密钥上会产生大致相同的用量。</p>
      <p class="trust">${icon('lock', 15)}密钥仅存于内存，不落盘、不进日志，检测结束即清除</p></div>
    <div class="form-actions"><button class="btn primary big" type="submit">${icon('palette', 18)}开始作画</button></div>
  </div>
</form>`;
}

const facts = (m, motion) => [m.shapes != null ? `${fmtNum(m.shapes)} 个图形` : null, m.colors != null ? `${m.colors} 种颜色` : null, m.gradients ? `${m.gradients} 处渐变` : null, motion && m.animations != null ? `${m.animations} 处动画` : null].filter(Boolean).join(' · ');
const metricRows = (metrics, mine, theirs) => (metrics ?? DEFAULT_METRICS).map(([key, label, unit]) => ({ label, unit, target: mine?.[key], control: theirs?.[key] }));

/** 一幅画的画框。src 为空时显示占位说明。 */
function easel({ side, name, src, alt, note, tag, motion }) {
  return html`<figure class="easel easel-${side}">
<div class="easel-bar"><span class="easel-dots" aria-hidden="true"><i></i><i></i><i></i></span><strong>${side === 'control' ? '官方接口' : '中转站'}</strong>${name ? html`<span class="easel-host">${name}</span>` : ''}${tag ? html`<span class="tag">${tag}</span>` : ''}${motion ? html`<span class="tag tag-live">动画</span>` : ''}</div>
<div class="easel-img">${src ? html`<img src="${src}" alt="${alt}" width="800" height="600" loading="lazy" decoding="async">` : html`<p class="easel-empty">${note}</p>`}</div>
${src && note ? html`<figcaption>${note}</figcaption>` : ''}
</figure>`;
}

/** 示例画作 + 示例比例图（数据来自本站内置的模拟站）。 */
export function drawShowcase(sample, { metrics = null, kind = 'motion', base = '' } = {}) {
  const pair = sample?.pairs?.find((p) => p.kind === kind) ?? sample?.pairs?.[0];
  if (!pair) return html``;
  const motion = pair.kind === 'motion';
  return html`<div class="showcase">
<div class="easels">
${easel({ side: 'target', tag: '示例', motion, src: `${base}${pair.relay}`, alt: `示例：模拟的掺水中转站画的${pair.title}（${sample.subject}）`, note: facts(pair.metrics.relay, motion) })}
${easel({ side: 'control', tag: '示例', motion, src: `${base}${pair.official}`, alt: `示例：模拟官方接口画的${pair.title}（${sample.subject}）`, note: facts(pair.metrics.official, motion) })}
</div>
<div class="showcase-chart"><h3>相对官方的比例<span class="tag">示例</span></h3>
${ratioChart(metricRows(metrics, pair.metrics.relay, pair.metrics.official), { caption: '条越长，说明画里的内容越丰富；虚线是官方接口的水平。' })}</div>
<p class="showcase-note muted">示例题目：${sample.subject}。两幅画都由本站内置的模拟站现场生成，用来演示报告的样子，不是任何真实模型或真实中转站的输出。</p>
</div>`;
}

function artSrc(report, p, side, o) {
  const key = side === 'control' ? p.control?.art : p.art;
  if (!key) return null;
  if (o.art) return o.art(p.id, side);
  const item = report.media?.[key];
  return item && item.mime === 'image/svg+xml' && B64.test(item.data ?? '') ? `data:image/svg+xml;base64,${item.data}` : null;
}

const cost = (m) => [m?.outputTokens != null ? `输出 ${fmtNum(m.outputTokens)} token` : null, m?.seconds != null ? (m.seconds < 0.1 ? '用时不到 0.1 秒' : `用时 ${m.seconds} 秒`) : null].filter(Boolean).join(' · ');

function drawCard(report, p, o) {
  const motion = Boolean(p.motion);
  const c = p.control;
  const mine = p.metrics ?? {};
  const theirs = c?.metrics ?? null;
  const rows = metricRows(o.metrics, mine, theirs);
  const hasChart = theirs && rows.some((r) => r.target != null && r.control > 0);
  return html`<section class="card draw-card tone-${p.status === 'warn' ? 'warn' : p.status === 'pass' ? 'ok' : 'muted'}">
<header class="draw-head"><h2>${p.title}</h2>${chip(p.status, p.excused ? '（对照组豁免）' : '')}${p.ratio != null ? html`<span class="draw-ratio">相对官方 <strong>${Math.round(p.ratio * 100)}%</strong></span>` : ''}</header>
${p.subject ? html`<p class="draw-subject"><span class="label">题目</span>${p.subject}<span class="label label-gap">校验码</span><code>${p.code}</code></p>` : ''}
<p class="lead">${p.summary}</p>
<div class="easels">
${easel({ side: 'target', name: report.target.host || '中转站', motion, src: artSrc(report, p, 'target', o), alt: `中转站画的${p.title}：${p.subject ?? ''}`, note: p.art ? [facts(mine, motion), cost(mine)].filter(Boolean).join(' · ') : '没有得到可以渲染的画作。' })}
${easel({ side: 'control', name: report.control?.ok ? report.control.host || '官方接口' : '', motion, src: artSrc(report, p, 'control', o), alt: `官方接口画的${p.title}：${p.subject ?? ''}`, note: c ? (c.art ? [facts(theirs ?? {}, motion), cost(theirs)].filter(Boolean).join(' · ') : `官方接口这次没有画出来：${c.summary ?? ''}`) : '没有填写官方对照，所以只有中转站这一幅。' })}
</div>
${hasChart ? html`<h3>相对官方的比例</h3>${ratioChart(rows, { caption: '条越长，说明画里的内容越丰富；虚线是官方接口的水平。只有"精细度"参与判定，其余几项是它的组成部分。' })}` : ''}
<details class="fold draw-fold"><summary>检测明细与请求原文</summary>${probeCard(p, null)}</details>
</section>`;
}

function drawVerdict(report) {
  const v = report.verdict;
  const ratios = report.probes.map((p) => p.ratio).filter((r) => r != null);
  const avg = ratios.length ? Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 100) : null;
  return html`<section class="card verdict draw-verdict tone-${v.tone}" id="sec-verdict">
<p class="sec-label">对比结论</p>
<div class="verdict-main">
<div class="score" aria-label="${avg != null ? `精细度相当于官方的 ${avg}%` : '没有可比较的数据'}">${avg != null ? scoreRing(avg) : ''}<div class="score-num${avg >= 100 ? ' score-num-sm' : ''}">${avg != null ? `${avg}%` : '—'}</div><div class="score-side"><span class="grade">相对官方</span></div></div>
<div class="verdict-head">
<p class="verdict-label"><span class="chip-ico" aria-hidden="true">${VERDICT_ICON[v.tone] ?? '?'}</span>${v.label}</p>
<p class="verdict-headline">${v.headline}</p>
</div>
<div class="verdict-body">
<p class="verdict-note">${avg != null ? `${ratios.length} 幅画的"精细度"平均相当于官方同题画作的 ${avg}%。低于 ${Math.round((report.probes.find((p) => p.warnBelow != null)?.warnBelow ?? 0.4) * 100)}% 记为存疑。` : '填写官方对照后，这里会给出"相对官方的比例"。'}${v.level === 'trusted' ? '这只说明画作这一项没有看出差别；计费、缓存、提示词注入等要做完整检测才查得到。' : ''}</p>
</div>
</div>
</section>`;
}

/** 绘图对比报告的正文（结论、每幅画的并排对比与比例图、读法说明）。 */
export function drawReportBody(report, o = {}) {
  const c = report.control;
  // 请求流水里的确凿证据（跨探针的反作弊信号）：与画面无关，单独列出来
  const hard = (report.signals ?? []).filter((s) => !s.fromProbe);
  return html`${drawVerdict(report)}
${hard.length ? html`<section class="card draw-signals tone-bad" id="sec-signals"><h2>请求流水里的异常</h2>
<p class="lead">下面这些不是从画面里看出来的，而是从请求记录里发现的。它们与画得好不好无关，说明这些回答不像是模型现场生成的。</p>
<ul class="details">${hard.map((s) => html`<li><strong>${s.title}</strong>：${s.detail}</li>`)}</ul></section>` : ''}
${c && !c.ok ? html`<section class="card"><h2>官方对照</h2><p class="note">官方对照没能用上：${c.error ?? '未知原因'}。这份报告只展示中转站的画作，不做判定。</p></section>` : ''}
${report.probes.map((p) => drawCard(report, p, o))}
<section class="card" id="sec-method"><h2>怎么读这份对比</h2>
<ul class="details">
<li><strong>先用眼睛看。</strong>旗舰模型画出来的通常有渐变、有细节、动画协调；小模型冒充时，往往只有几个色块，动画也只是整体平移。</li>
<li><strong>再看比例图。</strong>检测站把画作量化成图形数量、路径细节、用色、渐变滤镜、动画数量，合成"精细度"，再除以官方同题画作的精细度。</li>
<li><strong>它只是辅助信号。</strong>模型作画本身有随机性，同一个模型两次的精细度可以差出一倍。所以单凭画作，这里最多只会给出"存在疑点"，要下结论请再做一次完整检测。请求流水里的确凿证据（比如长回答瞬间返回、有回答却不计 token）不受这个限制。</li>
<li><strong>题目是现场随机的。</strong>动物、交通工具、场景和右下角的校验码每次都不同（本次随机种子 ${report.seed}）；画面里没有本次的校验码，说明拿到的可能是旧回答。</li>
</ul>
${report.seal ? html`<h3>报告封印</h3><p class="seal"><code>${report.seal.alg} · 密钥指纹 ${report.seal.keyId} · ${report.seal.mac}</code></p>` : ''}
<p class="muted">报告编号 ${report.id} · 检测引擎 ${report.version}${o.siteName ? ` · ${o.siteName}` : ''}${o.siteUrl ? html` · <a href="${o.siteUrl}" rel="noopener">${o.siteUrl}</a>` : ''}</p>
</section>`;
}

