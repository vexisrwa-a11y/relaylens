// 首页的交互：检测台（接口检测 / 绘图对比两个选项卡）和"最近公开的检测"。
// 页面骨架、首屏和介绍区块由服务端直出（server/site/）；检测台在这里按访客上次填的内容重绘一遍。
import { api, getMeta } from './api.mjs';
import { loadForm, saveForm } from './local.mjs';
import { html, fmtNum } from './util.mjs';
import { icon } from './icons.mjs';
import { LEVEL, consoleTemplate } from './home-view.mjs';
import { reportRow } from './page-reports.mjs';
import { bindFormKit, bindTabs, fail, hostOf, launch, reveal } from './form-kit.mjs';
import { bindDrawForm } from './page-draw.mjs';

const recentTeaser = (r) => html`<section class="lp-sec board-sec" aria-labelledby="recent-h"><header class="sec-head"><p class="eyebrow">全站报告</p><h2 id="recent-h">最近公开的检测</h2>
<p class="sec-lead">检测者选择公开的结果：只有模型、得分和结论，不显示被测的接口地址。点开能看到完整的证据。</p></header>
<div class="card list-card"><ol class="pr-list">${r.reports.map(reportRow)}</ol></div>
<p class="sec-more"><a href="#/reports">查看全站报告（共 ${r.total} 份）${icon('arrow', 16)}</a><a href="#/reports">按检测 ID 查看报告${icon('arrow', 16)}</a></p></section>`;

export async function homePage(view, alive) {
  const meta = await getMeta();
  if (!alive()) return undefined;
  const desk = document.getElementById('start');
  if (!desk) return undefined;
  const ac = new AbortController();
  desk.innerHTML = String(consoleTemplate(meta, loadForm()));
  bindTabs(desk, ac.signal);
  const form = desk.querySelector('#audit-form');
  const errorBox = desk.querySelector('#form-error');
  bindFormKit(form, alive);
  bindDrawForm(desk.querySelector('[data-draw-form]'), alive);

  const estimate = () => {
    const data = new FormData(form);
    const suite = meta.suites.find((s) => s.id === data.get('suite'));
    const level = LEVEL[data.get('suite')] ?? 1;
    const groups = new Set(data.getAll('groups'));
    const list = meta.probes.filter((p) => LEVEL[p.level] <= level && groups.has(p.group));
    const sum = (k) => list.reduce((a, p) => a + (p.cost?.[k] ?? 0), 0);
    const control = String(data.get('controlUrl') ?? '').trim();
    desk.querySelector('#suite-hint').textContent = suite?.desc ?? '';
    desk.querySelector('#estimate').textContent = list.length
      ? `本次共 ${list.length} 项，约 ${sum('req') + 1} 次请求，输入约 ${fmtNum(sum('tin'))} token，输出约 ${fmtNum(sum('tout'))} token。${control ? '对照组密钥上会再产生大致相同的用量。' : ''}`
      : '至少要选一个检测维度。';
    // 只选了部分维度的检测不进全站报告（总分没法和别人比）：把"公开本次结果"置灰并说明原因
    const pub = form.elements.publish;
    if (pub) {
      const partial = groups.size < meta.dimensions.length;
      pub.disabled = partial;
      desk.querySelector('#publish-note').hidden = !partial;
    }
  };
  form.addEventListener('change', estimate);
  form.addEventListener('input', estimate);
  estimate();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = new FormData(form);
    const v = (k) => String(d.get(k) ?? '').trim();
    if (!v('baseUrl')) return fail(errorBox, '请填写接口地址。');
    if (!v('apiKey')) return fail(errorBox, '请填写 API 密钥。');
    if (!v('model')) return fail(errorBox, '请填写模型名。');
    const groups = d.getAll('groups');
    if (!groups.length) return fail(errorBox, '至少要选一个检测维度。');
    if (Boolean(v('controlUrl')) !== Boolean(v('controlKey'))) return fail(errorBox, '对照组的地址和密钥要么都填，要么都不填。');
    const body = { baseUrl: v('baseUrl'), apiKey: v('apiKey'), model: v('model'), protocol: v('protocol') || 'auto', suite: v('suite') || 'standard', publish: d.get('publish') === 'on' };
    if (groups.length < meta.dimensions.length) body.groups = groups;
    if (v('controlUrl')) body.control = { baseUrl: v('controlUrl'), apiKey: v('controlKey'), model: v('controlModel') || undefined };
    // 记住的是勾选状态本身：因为只选了部分维度而被置灰时，不当成"用户不想公开"
    saveForm({ baseUrl: body.baseUrl, model: body.model, protocol: body.protocol, suite: body.suite, publish: form.elements.publish ? form.elements.publish.checked : undefined });
    return launch(body, { host: hostOf(body.baseUrl), model: body.model, suite: body.suite }, errorBox, desk.querySelector('#submit'));
  });

  view.innerHTML = '';
  let stop = reveal(document.getElementById('main'));
  if (meta.publicFeed) {
    // 最近公开的检测：有公开的结果时才出现。只有模型、得分和结论，没有接口地址
    api('public/reports?size=5')
      .then((r) => {
        if (!alive() || !r.reports?.length) return;
        view.innerHTML = String(recentTeaser(r));
        stop();
        stop = reveal(document.getElementById('main'));
      })
      .catch(() => {});
  }
  return () => {
    ac.abort();
    stop();
  };
}
