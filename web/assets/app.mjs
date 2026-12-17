// 入口：基于地址栏 # 的路由。所有资源和 API 都用相对地址，站点部署在根路径或子路径下都可以。
import { html } from './util.mjs';
import { homePage } from './page-home.mjs';
import { jobPage } from './page-job.mjs';
import { reportPage } from './page-report.mjs';
import { minePage, verifyPage } from './page-misc.mjs';
import { reportsPage } from './page-reports.mjs';
import { adminPage } from './page-admin.mjs';
import { drawPage } from './page-draw.mjs';
import { docsPage } from './page-docs.mjs';
import { apiPage } from './page-api.mjs';
import { tokenOf } from './local.mjs';

const view = document.getElementById('view');
const root = document.documentElement;
root.dataset.app = '1'; // 告诉 theme.js：应用脚本跑起来了（没跑起来时它会给访客一句提示）
const SITE = root.dataset.site || '星辰模型检测';
const HOME_TITLE = document.title; // 首页标题由服务端给出（带关键词），不在这里改写
const ID = '([a-f0-9]{24})';
// nav：侧边栏里高亮哪个栏目。报告页看是谁打开的：自己发起的检测算"我的报告"，别人的算"全站报告"
const ROUTES = [
  { re: /^\/$/, nav: 'home', page: homePage, title: '工作台' },
  { re: /^\/draw$/, nav: 'draw', page: drawPage, title: '绘图对比' },
  { re: new RegExp(`^/job/${ID}$`), nav: 'home', page: jobPage, title: '检测进行中' },
  { re: new RegExp(`^/r/${ID}$`), nav: (id) => (tokenOf(id) ? 'mine' : 'reports'), page: reportPage, title: '检测报告' },
  { re: /^\/mine$/, nav: 'mine', page: minePage, title: '我的报告' },
  // "最新动态"已经并入全站报告：旧链接照样能打开
  { re: /^\/(?:reports|feed)$/, nav: 'reports', page: reportsPage, title: '全站报告' },
  // 中转站排行、中转站详情和申请收录已经取消：旧链接转到全站报告
  { re: /^\/(?:station\/.*|apply|rank)$/, redirect: '#/reports' },
  { re: /^\/admin$/, nav: '', page: adminPage, title: '公开报告管理' },
  { re: /^\/verify$/, nav: 'verify', page: verifyPage, title: '验真中心' },
  { re: /^\/docs$/, nav: 'docs', page: docsPage, title: '评分标准' },
  // 接口文档（公共 API / 单问单答 / 证书验真）。/docs 会 301 到这里。
  { re: /^\/api$/, nav: 'api', page: apiPage, title: '接口文档' },
];

let dispose = null;
let seq = 0;
let started = false;

/** 把 hash 里的查询串（`#/verify?id=…&sig=…`）解析成对象；解析不了的片段按原文保留。 */
function parseQuery(q) {
  const out = {};
  if (!q) return out;
  for (const part of q.split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    let k = i < 0 ? part : part.slice(0, i);
    let v = i < 0 ? '' : part.slice(i + 1);
    try {
      k = decodeURIComponent(k.replace(/\+/g, ' '));
      v = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      /* 保留原文 */
    }
    if (k && !Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
  }
  return out;
}

async function route() {
  const raw = location.hash || '#/';
  // hash 里可能带查询串：`#/verify?id=…&sig=…`。路由只匹配 ? 之前的部分，查询串单独解析后交给页面
  const qAt = raw.indexOf('?');
  const rawPath = qAt === -1 ? raw : raw.slice(0, qAt);
  const query = parseQuery(qAt === -1 ? '' : raw.slice(qAt + 1));
  // 不是路由的 #（如专题页链过来的 #start）：按首页处理，渲染完滚到那个位置
  const anchor = rawPath.startsWith('#/') ? null : rawPath.slice(1);
  const path = anchor === null ? rawPath.slice(1) : '/';
  const first = !started;
  started = true;
  const mine = ++seq;
  const alive = () => mine === seq;
  try {
    dispose?.();
  } catch {
    /* 上一个页面的清理出错不影响切换 */
  }
  dispose = null;
  const hit = ROUTES.map((r) => ({ r, m: r.re.exec(path) })).find((x) => x.m);
  if (hit && hit.r.redirect) return void location.replace(hit.r.redirect);
  // 侧边栏里的当前栏目
  const nav = hit ? (typeof hit.r.nav === 'function' ? hit.r.nav(...hit.m.slice(1)) : hit.r.nav) : null;
  for (const a of document.querySelectorAll('.sb-nav a')) {
    if (nav && a.dataset.nav === nav) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  // 顶栏的"新建检测 / 全站报告 / 接口文档"标出当前所在栏目；其它页面都不标
  const topNav = { '/': 'new', '/reports': 'reports', '/feed': 'reports', '/api': 'api' }[path] ?? null;
  for (const a of document.querySelectorAll('.top-tabs a')) {
    if (topNav && a.dataset.top === topNav) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = path === '/' ? HOME_TITLE : `${hit?.r.title ?? '页面不存在'} · ${SITE}`;
  const topTitle = document.getElementById('top-title');
  if (topTitle) topTitle.textContent = hit?.r.title ?? '页面不存在';
  root.classList.toggle('not-home', path !== '/');
  // 首次打开首页时，服务端已经把表单直出在页面里了：不清空，等数据到了原地替换
  if (!(first && path === '/')) {
    view.innerHTML = '<p class="muted">正在加载…</p>';
    window.scrollTo(0, 0);
  }
  if (!hit) {
    view.innerHTML = String(html`<section class="card"><h1 class="h1">页面不存在</h1><p>这个地址没有对应的页面。</p><p><a href="#/">回到首页</a></p></section>`);
    return;
  }
  try {
    // query 作为最后一个参数传给页面（不影响只收 view / id / alive 的既有页面）
    const d = await hit.r.page(view, ...hit.m.slice(1), alive, query);
    if (!alive()) return void d?.();
    dispose = d ?? null;
    if (anchor) jump(document.getElementById(anchor), false);
  } catch (e) {
    if (!alive()) return;
    console.error(e);
    view.innerHTML = String(html`<section class="card"><h1 class="h1">页面没能加载</h1><p>${e?.message ?? '未知错误'}</p><p><a href="#/">回到首页</a></p></section>`);
  }
}

// 站内的 # 链接分两种："#/…" 是路由（交给 hashchange），其余是页内位置（"看证据"、"开始检测"）。
// 页内位置不改地址栏，直接展开、切换选项卡并滚动到目标；写成 "./#start" 的链接在别的页面上会先回到首页。
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.('a[href]');
  const m = a && /^(\.\/)?#(.*)$/.exec(a.getAttribute('href'));
  if (!m) return;
  const onHome = !root.classList.contains('not-home');
  if (m[2].startsWith('/')) {
    // 已经在首页时再点"工作台"或站名：地址不会变，浏览器什么也不做 —— 这里滚回页面顶部
    if (m[2] === '/' && onHome && (location.hash === '' || location.hash === '#/')) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    return;
  }
  const target = document.getElementById(m[2]);
  if (m[1] && (!onHome || !target)) return;
  e.preventDefault();
  jump(target);
});

function jump(target, flash = true) {
  if (!target) return;
  if (target.tabIndex === -1) target.focus({ preventScroll: true });
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    // 目标在没选中的选项卡里：切到那个选项卡（而不是只把它显示出来）
    if (el.hidden && el.dataset.panel) el.closest('[data-tabs]')?.querySelector(`[data-tab="${el.dataset.panel}"]`)?.click();
    if (el.hidden) el.hidden = false;
    if (el.tagName === 'DETAILS') el.open = true;
  }
  target = target.closest('[data-tabs]') ?? target; // 目标在检测台里：滚到整张卡片
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!flash) return;
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 1800);
}

window.addEventListener('hashchange', route);
route();
