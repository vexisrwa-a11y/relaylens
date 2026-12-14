// 表单里共用的片段（纯函数）：首页的接口检测、绘图对比两个表单都用。
import { html } from './util.mjs';

/** "常用模型"快捷按钮 + 模型输入框。prefix 用来区分同一页面上的两个表单。 */
export function modelField(meta, prefix, value = '') {
  return html`<div class="field"><label for="${prefix}-model">目标模型</label>
  <div class="chips" data-chips-for="${prefix}-model">${(meta.models ?? []).map((m) => html`<button type="button" class="chip-btn" data-model="${m.id}" aria-pressed="${m.id === value ? 'true' : 'false'}"><strong>${m.name}</strong><span>${m.id}</span></button>`)}</div>
  <div class="input-row"><input id="${prefix}-model" name="model" type="text" list="${prefix}-model-list" placeholder="claude-opus-5-5" spellcheck="false" autocapitalize="off" value="${value}"><button type="button" class="btn" data-fetch-models>更多模型</button></div>
  <datalist id="${prefix}-model-list">${meta.modelHints.map((m) => html`<option value="${m}"></option>`)}</datalist>
  <p class="hint" data-models-hint>点选常用模型，或直接填你在这个中转站实际调用的模型名。</p></div>`;
}
