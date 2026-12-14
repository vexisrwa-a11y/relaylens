// 首页检测台的模板（纯函数，不碰浏览器 API）：服务端直出首页时用它，浏览器拿到数据后再用它原地重绘。
import { html } from './util.mjs';
import { icon } from './icons.mjs';
import { modelField } from './form-view.mjs';
import { drawFormTemplate } from './draw-view.mjs';

export const LEVEL = { quick: 0, standard: 1, deep: 2 };
const SUITE_TIME = { quick: '约 1 分钟', standard: '4～8 分钟', deep: '8～15 分钟' };

function auditForm(meta, saved) {
  const suite = LEVEL[saved.suite] != null ? saved.suite : 'standard';
  return html`<form id="audit-form" class="form" novalidate autocomplete="off">
  <div class="form-row">
    <div class="field"><label for="f-url">API 接口地址</label>
      <input id="f-url" name="baseUrl" type="text" inputmode="url" placeholder="https://api.example.com/v1" spellcheck="false" autocapitalize="off" value="${saved.baseUrl ?? ''}"></div>
    <div class="field"><label for="f-key">API 密钥</label>
      <div class="input-row"><input id="f-key" name="apiKey" type="password" placeholder="sk-…" spellcheck="false" autocomplete="off"><button type="button" class="btn" data-toggle-key>显示</button></div></div>
  </div>
  ${modelField(meta, 'f', saved.model ?? '')}
  <fieldset class="field"><legend>检测套餐</legend>
    <div class="plans">${meta.suites.map((s) => html`<label class="plan"><input type="radio" name="suite" value="${s.id}"${s.id === suite ? html` checked` : ''}><span><strong>${s.title}</strong><small>${s.estimate.probes} 项 · ${SUITE_TIME[s.id] ?? ''}</small></span></label>`)}</div>
    <p class="hint" id="suite-hint">${meta.suites.find((s) => s.id === suite)?.desc ?? ''}</p></fieldset>
  <details class="adv"><summary>高级选项<span>协议、检测维度、官方对照组</span></summary>
    <div class="adv-body">
    <div class="field"><label for="f-proto">协议</label>
      <select id="f-proto" name="protocol">${meta.protocols.map((p) => html`<option value="${p.id}"${p.id === (saved.protocol ?? 'auto') ? html` selected` : ''}>${p.label}</option>`)}</select></div>
    <fieldset class="field"><legend>检测维度（默认全选）</legend>
      <div class="checks">${meta.dimensions.map((d) => html`<label class="check"><input type="checkbox" name="groups" value="${d.id}" checked>${d.title}</label>`)}</div></fieldset>
    <fieldset class="field"><legend>官方对照组（可选）</legend>
      <p class="hint">再填一个官方接口的地址和密钥，同一套题两边各做一遍。官方接口也这样表现的项目，就不会算到中转站头上；报告里还会多出一张"相对官方的比例"图。对照组的用量记在这把密钥上。</p>
      <div class="form-row three">
      <input name="controlUrl" type="text" inputmode="url" placeholder="https://api.anthropic.com" spellcheck="false" autocapitalize="off" aria-label="对照组接口地址">
      <input name="controlKey" type="password" placeholder="对照组密钥" spellcheck="false" autocomplete="off" aria-label="对照组密钥">
      <input name="controlModel" type="text" placeholder="对照组模型名（留空则与上面相同）" spellcheck="false" autocapitalize="off" aria-label="对照组模型名"></div></fieldset>
    </div>
  </details>
  ${meta.publicFeed ? html`<label class="check publish"><input type="checkbox" name="publish"${saved.publish === false ? '' : html` checked`}><span><strong>公开本次结果（不含接口地址）</strong><small>检测完成后，模型、得分、结论和这份报告会出现在"全站报告"里；被测的接口地址、域名和密钥都不会公开，只有你自己看得到。不想公开就取消勾选；之后也可以在报告页随时撤回。</small><small id="publish-note" hidden>你在高级选项里只选了一部分维度：这样的总分和别的检测没法比较，本次结果不会公开。</small></span></label>` : ''}
  <p class="form-error" id="form-error" role="alert" hidden></p>
  <div class="form-foot">
    <div class="form-notes"><p class="estimate" id="estimate"></p>
      <p class="trust">${icon('lock', 15)}密钥仅存于内存，不落盘、不进日志，检测结束即清除</p></div>
    <div class="form-actions"><a class="btn big soft" href="zhongzhuanzhan-jiance">${icon('book', 18)}检测指南</a><button class="btn primary big" type="submit" id="submit">开始检测${icon('arrow', 18)}</button></div>
  </div>
</form>`;
}

/** 首页的检测台：一张带选项卡的卡片 —— 接口检测 / 绘图对比。服务端直出和浏览器渲染用的是同一份。 */
export function consoleTemplate(meta, saved = {}) {
  const tabs = [
    { id: 'audit', label: '接口检测', icon: 'search', body: auditForm(meta, saved) },
    { id: 'draw', label: '绘图对比', icon: 'palette', body: drawFormTemplate(meta, saved, { prefix: 'hd' }) },
  ];
  return html`<div class="console-head"><div class="tabs" role="tablist" aria-label="检测方式">${tabs.map((t, i) => html`<button type="button" class="tab" role="tab" id="tab-${t.id}" data-tab="${t.id}" aria-controls="panel-${t.id}" aria-selected="${i === 0 ? 'true' : 'false'}"${i === 0 ? '' : html` tabindex="-1"`}>${icon(t.icon, 17)}<span>${t.label}</span>${t.badge ? html`<span class="badge">${t.badge}</span>` : ''}</button>`)}</div>
<a class="console-link" href="#/mine">${icon('clock', 16)}我的检测记录</a></div>
${tabs.map((t, i) => html`<div class="tab-panel" role="tabpanel" id="panel-${t.id}" data-panel="${t.id}" aria-labelledby="tab-${t.id}"${i === 0 ? '' : html` hidden`}>${t.body}</div>`)}`;
}
