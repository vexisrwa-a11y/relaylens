// "全站报告"：大家选择公开的检测结果，加上"按检测 ID 查看"。
// 列表里只有模型、得分、结论、实测消耗和时间 —— 没有任何接口地址或域名；点开的报告也是隐藏了地址的分享版。
import { api } from './api.mjs';
import { html, fmtAgo, fmtNum, fmtTime, SUITE_TITLE, verdictChip } from './util.mjs';
import { icon } from './icons.mjs';
import { segBar } from './report-charts.mjs';
import { reveal } from './form-kit.mjs';

export const TONE_LABEL = { ok: '未发现异常', warn: '存在疑点', bad: '高风险', muted: '证据不足' };
const TONES = ['ok', 'warn', 'bad', 'muted'];
const FILTERS = [['', '全部'], ...TONES.map((t) => [t, TONE_LABEL[t]])];

/** 从粘贴的内容里找出检测 ID：可以是 ID 本身，也可以是整条报告链接或进度页链接。 */
export function idFrom(text) {
  const m = /(?:^|[^a-f0-9])([a-f0-9]{24})(?![a-f0-9])/i.exec(String(text ?? '').trim());
  return m ? m[1].toLowerCase() : null;
}

const channelTag = (c) => (c ? html`<span class="tag${c.tone === 'bad' ? ' tag-bad' : c.tone === 'warn' ? ' tag-warn' : ''}" title="渠道判定：${c.label}">${c.short ?? c.label}</span>` : '');

/** 结论分布：一条分段条 + 图例（数字写在图例里）。 */
function toneBar(tones, title) {
  const parts = TONES.map((tone) => ({ tone, n: (tones && tones[tone]) || 0, label: TONE_LABEL[tone] }));
  if (!parts.some((p) => p.n)) return html``;
  return html`${segBar(parts, `${title}：${parts.map((p) => `${p.label} ${p.n}`).join('，')}`)}
<ul class="legend">${parts.map((p) => html`<li><span class="sw tone-${p.tone}" aria-hidden="true"></span>${p.label} <strong>${p.n}</strong></li>`)}</ul>`;
}

function tiles(stats) {
  const tile = (label, value, note) => html`<div class="tile"><div class="tile-label">${label}</div><div class="tile-value">${value}</div><div class="tile-note">${note}</div></div>`;
  return html`<div class="tiles">
${tile('公开的报告', fmtNum(stats.reports ?? 0), '检测者选择公开的')}
${tile('平均得分', stats.avg ?? '—', '全部公开报告')}
${tile('今日检测', fmtNum(stats.today ?? 0), '全站，含没有公开的')}
${tile('累计检测', fmtNum(stats.total ?? 0), '全站，含没有公开的')}
</div>`;
}

/** 列表里的一行：大号得分、模型、套餐与渠道、结论、实测消耗、时间。整行是一个链接。 */
export function reportRow(r) {
  const tone = TONES.includes(r.tone) ? r.tone : 'muted';
  const sub = [SUITE_TITLE[r.suite] ?? r.suite, r.control ? '含官方对照' : null, r.protocolLabel].filter(Boolean).join(' · ');
  return html`<li><a class="pr-row tone-${tone}" href="#/r/${r.id}">
<span class="pr-score"><strong>${r.total ?? '—'}</strong><small>${r.grade ?? ''}</small></span>
<span class="pr-main"><span class="pr-model">${r.model ?? '—'}</span><span class="pr-sub">${sub}${r.channel ? html` ${channelTag(r.channel)}` : ''}</span></span>
<span class="pr-verdict">${verdictChip(tone, r.label)}</span>
<span class="pr-facts"><span class="pr-tok">${typeof r.tokens === 'number' && r.tokens > 0 ? `${fmtNum(r.tokens)} token` : ''}</span><time datetime="${r.createdAt}" title="${fmtTime(r.createdAt)}">${fmtAgo(r.createdAt)}</time></span>
</a></li>`;
}

/** "按检测 ID 查看"：粘贴 ID 或报告链接，直接打开那份报告（别人的报告同样看不到接口地址）。 */
const lookupCard = () => html`<section class="card pr-lookup" aria-labelledby="pr-lookup-h">
<div class="pr-lookup-text"><h2 id="pr-lookup-h">${icon('search', 18)}按检测 ID 查看</h2>
<p class="muted">别人发给你的报告链接、检测 ID 都可以粘贴在这里。检测 ID 是链接末尾 <code>#/r/</code> 后面那 24 位字母和数字。</p></div>
<form class="input-row" id="pr-go" novalidate autocomplete="off"><input class="plain" type="text" name="ref" maxlength="400" placeholder="粘贴检测 ID 或报告链接" aria-label="检测 ID 或报告链接" spellcheck="false" autocapitalize="off"><button class="btn primary" type="submit">查看报告</button></form>
<p class="form-error" id="pr-go-err" role="alert" hidden></p>
</section>`;

export async function reportsPage(view, alive) {
  const state = { page: 1, q: '', tone: '' };
  const first = await api('public/reports?size=20');
  if (!alive()) return undefined;
  const head = html`<header class="pg-head"><p class="eyebrow">全站</p><h1 class="h1">全站报告</h1>
<p class="pg-lead">检测者选择公开的检测结果，每一份都能点开看证据。为了保护检测者，列表和报告里都不显示被测的接口地址 —— 只有发起检测的人自己看得到。</p></header>`;
  const empty = !first.enabled || !first.stats.reports;
  view.innerHTML = String(html`${head}
${lookupCard()}
${empty ? html`<section class="card empty"><span class="feat-ico">${icon('globe')}</span><h2>${first.enabled ? '还没有公开的检测报告' : '这个检测站没有开启全站报告'}</h2>
<p class="muted">${first.enabled ? '发起检测时勾选"公开本次结果"，检测完成后模型、得分和报告就会出现在这里（不含接口地址）。' : '检测结果只对拿到报告链接的人可见。'}</p>
<p class="lp-cta"><a class="btn primary" href="#/">开始检测${icon('arrow', 16)}</a></p></section>` : html`<section class="card" aria-label="概况">${tiles(first.stats)}
<h2 class="board-h">公开报告的结论分布</h2>${toneBar(first.stats.tones, '公开报告的结论分布')}</section>
<form class="filter" id="pr-filter" role="search" novalidate autocomplete="off">
<input class="plain" type="text" name="q" maxlength="60" placeholder="按模型名搜索" aria-label="按模型名搜索" spellcheck="false" autocapitalize="off">
<div class="switch" role="group" aria-label="按结论筛选">${FILTERS.map(([id, label]) => html`<button type="button" class="switch-btn" data-tone="${id}" aria-pressed="${id === '' ? 'true' : 'false'}">${label}</button>`)}</div>
</form>
<div id="pr-list" aria-live="polite"></div>`}`);

  const go = view.querySelector('#pr-go');
  const goErr = view.querySelector('#pr-go-err');
  const onGo = (e) => {
    e.preventDefault();
    const id = idFrom(go.elements.ref.value);
    goErr.hidden = Boolean(id);
    if (!id) {
      goErr.textContent = '没有找到检测 ID。请粘贴完整的报告链接，或者链接末尾那 24 位字母和数字。';
      go.elements.ref.focus();
      return;
    }
    location.hash = `#/r/${id}`;
  };
  go.addEventListener('submit', onGo);
  if (empty) return () => go.removeEventListener('submit', onGo);

  const list = view.querySelector('#pr-list');
  const form = view.querySelector('#pr-filter');
  let seq = 0;
  const draw = (r) => {
    state.page = r.page;
    if (!r.reports.length) {
      list.innerHTML = String(html`<section class="card empty"><h2>没有符合条件的报告</h2><p class="muted">换一个模型名，或者把结论筛选改回"全部"。</p></section>`);
      return;
    }
    list.innerHTML = String(html`<section class="card list-card"><ol class="pr-list">${r.reports.map(reportRow)}</ol></section>
<nav class="pager" aria-label="翻页"><button class="btn" type="button" data-go="${r.page - 1}"${r.page <= 1 ? html` disabled` : ''}>上一页</button>
<span>第 ${r.page} / ${r.pages} 页 · 共 ${r.total} 份</span>
<button class="btn" type="button" data-go="${r.page + 1}"${r.page >= r.pages ? html` disabled` : ''}>下一页</button></nav>`);
  };
  const load = async (scroll) => {
    const mine = ++seq;
    const qs = `page=${state.page}&size=20${state.q ? `&q=${encodeURIComponent(state.q)}` : ''}${state.tone ? `&tone=${state.tone}` : ''}`;
    try {
      const r = await api(`public/reports?${qs}`);
      if (!alive() || mine !== seq) return;
      draw(r);
      if (scroll) form.scrollIntoView({ block: 'start' });
    } catch (e) {
      if (alive() && mine === seq) list.innerHTML = String(html`<section class="card"><p>${e.message}</p></section>`);
    }
  };
  draw(first);

  let timer = null;
  const search = () => {
    state.q = form.elements.q.value.trim();
    state.page = 1;
    load(false);
  };
  const onInput = () => {
    clearTimeout(timer);
    timer = setTimeout(search, 280);
  };
  const onSubmit = (e) => {
    e.preventDefault();
    clearTimeout(timer);
    search();
  };
  const onClick = (e) => {
    const tone = e.target.closest('[data-tone]');
    if (tone) {
      for (const b of form.querySelectorAll('[data-tone]')) b.setAttribute('aria-pressed', String(b === tone));
      state.tone = tone.dataset.tone;
      state.page = 1;
      return void load(false);
    }
    const btn = e.target.closest('[data-go]');
    if (!btn || btn.disabled) return undefined;
    state.page = Number(btn.dataset.go) || 1;
    return void load(true);
  };
  form.addEventListener('input', onInput);
  form.addEventListener('submit', onSubmit);
  view.addEventListener('click', onClick);
  const stop = reveal(view);
  return () => {
    clearTimeout(timer);
    go.removeEventListener('submit', onGo);
    view.removeEventListener('click', onClick);
    stop();
  };
}
