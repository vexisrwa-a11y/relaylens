// "绘图对比"页：表单 + 示例画作 + 读法说明。首页检测台里的"绘图对比"选项卡用的是同一个表单。
import { getMeta } from './api.mjs';
import { loadForm, saveForm } from './local.mjs';
import { html } from './util.mjs';
import { icon } from './icons.mjs';
import { drawFormTemplate, drawShowcase } from './draw-view.mjs';
import { bindFormKit, fail, hostOf, launch, reveal } from './form-kit.mjs';

/** 接上绘图对比的表单：校验、提交。 */
export function bindDrawForm(form, alive) {
  if (!form) return;
  bindFormKit(form, alive);
  const box = form.querySelector('[data-error]');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = new FormData(form);
    const v = (k) => String(d.get(k) ?? '').trim();
    if (!v('baseUrl')) return fail(box, '请填写接口地址。');
    if (!v('apiKey')) return fail(box, '请填写 API 密钥。');
    if (!v('model')) return fail(box, '请填写模型名。');
    const kinds = d.getAll('draw');
    if (!kinds.length) return fail(box, '静态插画和循环动画至少选一种。');
    if (Boolean(v('controlUrl')) !== Boolean(v('controlKey'))) return fail(box, '官方对照的地址和密钥要么都填，要么都不填。');
    const body = { suite: 'draw', baseUrl: v('baseUrl'), apiKey: v('apiKey'), model: v('model'), draw: kinds };
    if (v('controlUrl')) body.control = { baseUrl: v('controlUrl'), apiKey: v('controlKey'), model: v('controlModel') || undefined };
    saveForm({ ...loadForm(), baseUrl: body.baseUrl, model: body.model });
    return launch(body, { host: hostOf(body.baseUrl), model: body.model, suite: 'draw' }, box, form.querySelector('button[type="submit"]'));
  });
}

const NOTES = [
  ['dice', '题目现场随机', '动物、交通工具、场景三样随机组合，再加一个 6 位校验码写在画面右下角。预存的旧回答对不上校验码。'],
  ['scale', '两边同题同画', '填了官方对照时，官方接口用同一道题也画一遍。两幅画并排展示，肉眼就能比。'],
  ['gauge', '量化成比例', '把画作拆成图形数量、路径细节、用色、渐变滤镜、动画数量，合成"精细度"，再除以官方的数值。'],
  ['seal', '只作辅助信号', '作画有随机性，所以精细度不到官方四成才记为"存疑"，而且单凭画作最多只到"存在疑点"。要下结论，请再跑一次完整检测。'],
];

export async function drawPage(view, alive) {
  const meta = await getMeta();
  if (!alive()) return undefined;
  const sample = meta.draw?.sample;
  const kinds = sample?.pairs ?? [];
  view.innerHTML = String(html`
<header class="pg-head"><p class="eyebrow">实验项</p><h1 class="h1">绘图对比</h1>
  <p class="pg-lead">让模型现场画一幅插画和一段循环动画，再与官方接口的同题画作并排比较。题目和校验码每次随机 —— 把"是不是你买的那个模型"变成一眼能看出来的事。</p></header>
<div class="draw-grid">
  <section class="card console-card" aria-label="发起绘图对比">${drawFormTemplate(meta, loadForm(), { prefix: 'dr', intro: false })}</section>
  <section class="draw-side" aria-label="示例">
    ${kinds.length > 1 ? html`<div class="switch" role="group" aria-label="示例类型">${kinds.map((p, i) => html`<button type="button" class="switch-btn" data-kind="${p.kind}" aria-pressed="${i === 0 ? 'true' : 'false'}">${p.title}</button>`)}</div>` : ''}
    <div id="draw-sample">${drawShowcase(sample, { metrics: meta.draw?.metrics, kind: kinds[0]?.kind })}</div>
  </section>
</div>
<section class="pg-notes" aria-label="绘图对比是怎么工作的">${NOTES.map(([ico, title, text]) => html`<article class="feat"><span class="feat-ico">${icon(ico)}</span><h3>${title}</h3><p>${text}</p></article>`)}</section>`);
  bindDrawForm(view.querySelector('[data-draw-form]'), alive);
  let stop = reveal(view);
  const side = view.querySelector('.draw-side');
  side?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-kind]');
    if (!btn) return;
    for (const b of side.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String(b === btn));
    view.querySelector('#draw-sample').innerHTML = String(drawShowcase(sample, { metrics: meta.draw?.metrics, kind: btn.dataset.kind }));
    stop();
    stop = reveal(view);
  });
  return () => stop();
}
