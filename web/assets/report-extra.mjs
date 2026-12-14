// 报告里的两块专题：渠道判定、推理表现。和报告的其它部分一样是纯字符串，网页和导出共用。
import { html, toneOfScore } from './util.mjs';

const ICON = { ok: '✓', warn: '!', bad: '✕', muted: '?' };
const signed = (d) => (d > 0 ? `+${d}` : `−${Math.abs(d)}`);

/** 做了渠道判定的那个检测项（没做、被跳过或请求失败时返回 null）。 */
export function channelProbe(report) {
  return (report.probes ?? []).find((p) => p.channel && p.status !== 'skip') ?? null;
}

/** 渠道判定：结论 + 四五个关键指标 + 每一条依据各自支持哪种渠道（依据收在折叠里）。 */
export function channelSection(report) {
  if (report.status === 'failed') return '';
  const p = channelProbe(report);
  if (!p) return '';
  const c = p.channel;
  const tone = ICON[c.tone] ? c.tone : 'muted';
  const ev = c.evidence ?? [];
  return html`<section class="card" id="sec-channel">
<div class="card-h"><h2>渠道判定</h2>${c.confidence && c.confidence !== 'none' ? html`<span class="card-score chan-conf tone-${tone}">把握：${c.confidenceLabel}</span>` : html`<span class="card-score tone-muted">无法判定</span>`}</div>
<div class="chan tone-${tone}">
<p class="chan-kind">${c.title}</p>
<p class="chan-label"><span class="chip-ico" aria-hidden="true">${ICON[tone]}</span>${c.label}</p>
<p class="chan-sum">${c.summary}</p>
</div>
<dl class="chan-rows">${(c.rows ?? []).map((r) => {
    const t = ICON[r.tone] ? r.tone : 'muted';
    return html`<div class="chan-cell tone-${t}"><dt>${r.label}</dt><dd class="chan-val">${r.value}</dd><dd class="chan-note">${r.note}</dd></div>`;
  })}</dl>
${ev.length ? html`<details class="fold"><summary>查看判定依据（${ev.length} 条）</summary>
<ul class="chan-ev">${ev.map((e) => html`<li><span class="chan-ev-text">${e.text}</span>${(e.deltas ?? []).length ? html`<span class="chan-tags">${e.deltas.map((d) => html`<span class="tag">${d.label} ${signed(d.delta)}</span>`)}</span>` : ''}</li>`)}</ul>
<p class="card-foot">每条依据右边的标签，是它给哪一种渠道加了（或减了）多少分；最后按总分和领先幅度给出结论与把握。</p></details>` : ''}
<p class="card-foot">${c.caveat} <a href="#p-${p.id}">看这一项的请求明细</a></p>
</section>`;
}

const QUIZ_TONE = { right: 'ok', wrong: 'bad', error: 'muted', empty: 'muted' };

/** 推理表现：十道题逐题的得分（"Q1 · 题目 …… 10 / 10"）。 */
export function quizSection(report) {
  if (report.status === 'failed') return '';
  const p = (report.probes ?? []).find((x) => x.quiz && Array.isArray(x.quiz.items) && x.quiz.items.length);
  if (!p) return '';
  const q = p.quiz;
  const judged = q.possible != null;
  const lost = q.items.filter((it) => it.state === 'error' || it.state === 'empty').length;
  const tone = judged && q.possible ? toneOfScore((q.earned / q.possible) * 100) : 'muted';
  return html`<section class="card" id="sec-quiz">
<div class="card-h"><h2>推理表现</h2><span class="card-score tone-${tone}">${judged ? html`${q.earned}<small>/${q.possible}</small>` : '不计分'}</span></div>
<p class="card-desc">${judged ? html`${q.items.length} 个领域的现场出题，答对 <strong>${q.right} / ${q.judged}</strong> 道${lost ? `；另有 ${lost} 道没有拿到可判分的回答，不计入` : ''}。` : html`${q.items.length} 道题里可判分的回答太少，这一项没有给出结论。`}</p>
<ol class="quiz">${q.items.map((it) => {
    const t = QUIZ_TONE[it.state] ?? 'muted';
    const scored = it.state === 'right' || it.state === 'wrong';
    return html`<li class="quiz-row tone-${t}"><span class="quiz-name"><span class="quiz-n">Q${it.n}</span><span class="quiz-sep" aria-hidden="true">·</span>${it.title}</span><span class="quiz-domain">${it.domain}</span><span class="quiz-score">${scored ? `${it.earned} / ${it.points}` : it.label}</span></li>`;
  })}</ol>
<p class="card-foot">每道题的数字和条件都是这次检测现场随机生成的，标准答案由程序算出且唯一。答对得满分，答错 0 分；请求失败或只有思考没有正文的题不计入。<a href="#p-${p.id}">看每道题的标准答案和模型的最后一行</a></p>
</section>`;
}
