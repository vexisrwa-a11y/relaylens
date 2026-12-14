// 不在导航里的管理页（#/admin）：查看公开中和被撤下的报告，撤下或解除撤下。
// 管理口令在服务器数据目录的 admin.key 里；口令只存在这个标签页的 sessionStorage 中，关掉标签页就没了。
// 管理员看得到被测的域名：撤下之前要知道它测的是谁（普通访客在全站报告里看不到）。
import { api } from './api.mjs';
import { html, fmtTime, fmtNum, verdictChip } from './util.mjs';
import { idFrom } from './page-reports.mjs';

const KEY = 'relaylens.admin';
const remembered = () => {
  try {
    return sessionStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
};
const remember = (token) => {
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* 隐私模式：口令只留在这一次页面里 */
  }
};

function item(r) {
  return html`<li class="adm-item">
<div><h3><a href="#/r/${r.id}">${r.model}</a> ${verdictChip(r.tone, r.label)}</h3>
<p><code>${r.host}</code> · ${r.total ?? '—'} 分 · ${fmtTime(r.createdAt)} · 编号 <code>${r.id}</code></p></div>
<div class="adm-acts">${r.public ? html`<span class="tag tag-ok">公开中</span><button class="btn danger" type="button" data-take="${r.id}">撤下</button>` : ''}${r.locked ? html`<span class="tag tag-warn">已撤下</span><button class="btn" type="button" data-unlock="${r.id}">解除撤下</button>` : ''}</div>
</li>`;
}

export async function adminPage(view, alive) {
  let token = remembered();
  const call = (path, opts = {}) => api(`admin/${path}`, { ...opts, headers: { 'X-Admin-Token': token } });
  const head = html`<header class="pg-head"><p class="eyebrow">管理</p><h1 class="h1">公开报告管理</h1>
<p class="pg-lead">撤下不合适的公开报告：撤下后它不再出现在全站报告里，报告的所有者也不能再自己把它公开；拿到链接的人仍然能打开。管理口令在服务器数据目录的 <code>admin.key</code> 文件里。</p></header>`;

  const login = (msg) => {
    view.innerHTML = String(html`${head}<section class="card"><form id="adm-login" class="form" novalidate autocomplete="off">
<div class="field"><label for="adm-token">管理口令</label>
<div class="adm-row"><input id="adm-token" name="token" type="password" spellcheck="false" autocomplete="off"><button class="btn primary" type="submit">进入</button></div></div>
<p class="form-error" role="alert"${msg ? '' : html` hidden`}>${msg ?? ''}</p></form></section>`);
  };

  async function show(note) {
    let d;
    try {
      d = await call('overview');
    } catch (e) {
      if (!alive()) return;
      remember('');
      return void login(e.status === 403 ? '口令不对。' : e.message);
    }
    if (!alive()) return;
    remember(token);
    const live = d.reports.filter((r) => r.public);
    const locked = d.reports.filter((r) => r.locked);
    view.innerHTML = String(html`${head}
${note ? html`<p class="note" role="status">${note}</p>` : ''}
<section class="card"><div class="tiles">
<div class="tile"><div class="tile-label">公开中</div><div class="tile-value">${live.length}</div><div class="tile-note">出现在全站报告里</div></div>
<div class="tile"><div class="tile-label">已撤下</div><div class="tile-value">${locked.length}</div><div class="tile-note">所有者不能再公开</div></div>
<div class="tile"><div class="tile-label">今日检测</div><div class="tile-value">${fmtNum(d.stats?.today ?? 0)}</div><div class="tile-note">北京时间</div></div>
<div class="tile"><div class="tile-label">累计检测</div><div class="tile-value">${fmtNum(d.stats?.total ?? 0)}</div><div class="tile-note">不含演示</div></div>
</div></section>
<section class="card"><h2>按编号撤下</h2>
<p class="muted">填报告编号或报告链接。撤错了可以"解除撤下"（不会自动重新公开，只是允许所有者再公开）。</p>
<form class="adm-row" id="adm-unpub" novalidate autocomplete="off"><input name="report" type="text" placeholder="24 位报告编号，或 …/#/r/编号" aria-label="报告编号或链接" spellcheck="false" autocapitalize="off"><button class="btn" type="submit">撤下</button><button class="btn" type="button" data-unlock-form>解除撤下</button></form></section>
<section class="card"><h2>公开中（${live.length}）</h2>
${live.length ? html`<ul class="adm-list">${live.map(item)}</ul>` : html`<p class="muted">现在没有公开的报告。</p>`}</section>
${locked.length ? html`<section class="card"><h2>已撤下（${locked.length}）</h2><ul class="adm-list">${locked.map(item)}</ul></section>` : ''}
<p class="lp-cta"><button class="btn" type="button" data-logout>退出管理</button></p>`);
  }

  /** 执行一个管理操作，然后重新读一遍概览。 */
  const run = async (fn, done) => {
    try {
      await fn();
      if (alive()) await show(done);
    } catch (e) {
      if (alive()) await show(`操作没有成功：${e.message}`);
    }
  };
  const take = (id) => run(() => call('unpublish', { method: 'POST', body: { id } }), '报告已撤下，所有者不能再自己公开它。');
  const unlock = (id) => run(() => call('unpublish', { method: 'POST', body: { id, unlock: true } }), '已解除撤下：报告的所有者可以重新公开它。');
  /** 从输入框里取出报告编号（填的可以是编号，也可以是报告链接）；没填对就提示。 */
  const formId = (form) => {
    const id = idFrom(new FormData(form).get('report'));
    if (!id) show('请先填 24 位的报告编号，或者报告链接。');
    return id;
  };

  const onClick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.take) {
      if (!window.confirm('撤下这份报告？撤下后所有者不能再自己公开它。')) return;
      b.disabled = true;
      take(b.dataset.take);
    } else if (b.dataset.unlock) {
      b.disabled = true;
      unlock(b.dataset.unlock);
    } else if ('unlockForm' in b.dataset) {
      const id = formId(b.form);
      if (id) unlock(id);
    } else if ('logout' in b.dataset) {
      token = '';
      remember('');
      login();
    }
  };
  const onSubmit = (e) => {
    const f = e.target;
    // 用 getAttribute：表单里要是有个控件正好叫 "id"，f.id 拿到的会是那个控件，而不是表单自己的 id
    const which = f.getAttribute('id');
    if (which === 'adm-login') {
      e.preventDefault();
      token = String(new FormData(f).get('token') ?? '').trim();
      if (token) show();
    } else if (which === 'adm-unpub') {
      e.preventDefault();
      const id = formId(f);
      if (id) take(id);
    }
  };
  view.addEventListener('click', onClick);
  view.addEventListener('submit', onSubmit);
  if (token) await show();
  else login();
  return () => {
    view.removeEventListener('click', onClick);
    view.removeEventListener('submit', onSubmit);
  };
}
