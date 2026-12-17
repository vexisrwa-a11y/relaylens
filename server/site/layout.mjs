// 页面外壳：<head>（标题、描述、关键词、canonical、Open Graph、结构化数据）、侧边栏、顶栏、页脚。
// 首页和专题页都由服务端直出完整的 HTML —— 搜索引擎不执行脚本也能读到全部正文。
// 所有站内链接都是相对地址（各页面都在同一级目录下），部署在域名根路径或子路径下都能用。
import { html, raw } from '../../web/assets/util.mjs';
import { icon, brandMark, brandMarkFoot, brandMarkTop } from './icons.mjs';
import { PROJECT } from './changelog-data.mjs';

/**
 * 侧边栏的栏目，分两组：检测 / 知识库，名称互不重复。全站的导航只有侧边栏这一处：宽屏完整显示，中等宽度收成图标栏，手机上是抽屉。
 * feed: true 的栏目只在开着全站报告时出现。
 */
export const NAV = [
  { id: 'home', href: '#/', label: '工作台', icon: 'grid', title: '发起中转站检测、模型检测' },
  { id: 'reports', href: '#/reports', label: '全站报告', icon: 'globe', title: '大家公开的检测结果（不含任何接口地址）', feed: true },
  { id: 'mine', href: '#/mine', label: '我的报告', icon: 'report', title: '这个浏览器发起过的检测' },
  { id: 'draw', href: '#/draw', label: '绘图对比', icon: 'palette', title: '让模型现场作画，与官方接口的同题画作比较' },
  { id: 'verify', href: '#/verify', label: '验真中心', icon: 'seal', title: '核对一份报告有没有被改过' },
];
const DOCS = { id: 'docs', href: '#/docs', label: '评分标准', icon: 'scale', title: '每一项怎么测、怎么判、怎么计分' };

// nav 是专题的正式名称（面包屑、页脚、结构化数据里用）；short 是侧边栏里的短名
export const TOPICS = [
  { slug: 'zhongzhuanzhan-jiance', nav: '中转站检测', short: '检测指南', icon: 'book', blurb: '中转站检测测什么、怎么测、报告怎么读' },
  { slug: 'moxing-jiance', nav: '模型检测', short: '模型鉴真', icon: 'fingerprint', blurb: '如何鉴别 API 背后模型的真伪' },
  { slug: 'zhongzhuanzhan-chanshui', nav: '中转站掺水', short: '掺水手法', icon: 'drop', blurb: '常见掺水手法与对应的检测方法' },
];

/** "外观"里的配色。第一个是默认（<html> 上不带 data-accent）。 */
export const ACCENTS = [
  { id: 'orange', label: '暖橙', title: '暖白底色、橙色点缀（默认）' },
  { id: 'mono', label: '黑白', title: '黑白灰，最素净' },
  { id: 'mint', label: '薄荷', title: '浅青底色、薄荷绿点缀' },
  { id: 'claude', label: 'Claude', title: '米白底色、陶土色点缀、浅色侧边栏，接近 Claude 网页版' },
];
const MODES = [
  { id: 'light', label: '日间', icon: 'sun' },
  { id: 'dark', label: '夜间', icon: 'moon' },
  { id: 'auto', label: '跟随系统', icon: 'monitor' },
];

export const KEYWORDS = '星辰模型检测,中转站检测,模型检测,中转站掺水检测,中转站掺水,中转站,API中转站,模型真伪检测,Claude中转站检测,GPT中转站检测,中转站测评';

/** 结构化数据块。JSON 里的 < 一律转成 \u003c，内容再怎么写也闭合不了 <script>。 */
const jsonLd = (obj) => raw(`<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`);

function head({ site, seo, app, base, noindex }) {
  const url = site.url ? `${site.url}/${seo.path ?? ''}` : null;
  // 样式、脚本和图标都从带内容指纹的目录引用，文件一改地址就变（分享图片给外部抓取用，保持固定地址）
  const dir = `${base}${site.assets ?? 'assets/'}`;
  // 浏览器地址栏的颜色：手机上和顶栏一样，宽屏上和页面底色一样。这里是默认配色的值，访客换了配色后由 theme.js 改成对应的颜色
  return html`<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${seo.title}</title>
<meta name="description" content="${seo.description}">
<meta name="keywords" content="${seo.keywords ?? KEYWORDS}">
<meta name="robots" content="${noindex ? 'noindex,follow' : 'index,follow,max-image-preview:large'}">
<meta name="applicable-device" content="pc,mobile">
<meta name="renderer" content="webkit">
<meta http-equiv="Cache-Control" content="no-transform">
<meta http-equiv="Cache-Control" content="no-siteapp">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#191714" media="(max-width: 720px)">
<meta name="theme-color" content="#f6f4ef" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#151311" media="(prefers-color-scheme: dark)">
${url ? html`<link rel="canonical" href="${url}">` : ''}
<meta property="og:type" content="${seo.type ?? 'website'}">
<meta property="og:site_name" content="${site.name}">
<meta property="og:locale" content="zh_CN">
<meta property="og:title" content="${seo.title}">
<meta property="og:description" content="${seo.description}">
${url ? html`<meta property="og:url" content="${url}">` : ''}
${site.url && site.ogImage ? html`<meta property="og:image" content="${site.url}/assets/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">` : html`<meta name="twitter:card" content="summary">`}
<link rel="icon" href="${dir}favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${dir}tokens.css">
<link rel="stylesheet" href="${dir}base.css">
<link rel="stylesheet" href="${dir}report.css">
<link rel="stylesheet" href="${dir}lab.css">
<link rel="stylesheet" href="${dir}shell.css">
<link rel="stylesheet" href="${dir}site.css">
<link rel="stylesheet" href="${dir}pages.css">
<link rel="stylesheet" href="${dir}board.css">
<script src="${dir}theme.js"></script>
${app ? html`<script type="module" src="${dir}app.mjs"></script>` : ''}
${(seo.jsonLd ?? []).map(jsonLd)}
</head>`;
}

const navLink = (home, n, current) => html`<a href="${home}${n.href}" data-nav="${n.id}" title="${n.title}"${current === n.id ? html` aria-current="page"` : ''}>${icon(n.icon, 20)}<span class="sb-label">${n.label}</span></a>`;
const navOf = (site) => NAV.filter((n) => !n.feed || site.feed);

/** 官方 API 状态条的空壳：数据由 theme.js 取回后填进去；取不到或被关掉时保持隐藏。 */
const officialStatus = (variant) => html`<div class="os os-${variant}" data-os hidden><span class="os-h">官方 API</span><span class="os-list"></span><span class="os-time"></span></div>`;

/** 侧边栏里的检测次数：theme.js 取回后填进去，取不到时保持隐藏。 */
const stats = () => html`<section class="sb-stats" data-stats hidden aria-label="检测次数">
    <p><b data-stat="today">0</b><span>今日检测</span></p>
    <p><b data-stat="total">0</b><span>累计检测</span></p>
  </section>`;

/** 侧边栏里"最近公开的检测"的空壳：theme.js 取回全站报告的前几条后填进去。只有模型、得分和时间，没有接口地址。 */
const recentFeed = (home) => html`<section class="sb-feed" data-recent hidden aria-label="最近公开的检测">
    <p class="sb-feed-h"><span>全站检测历史</span><a href="${home}#/reports">全部</a></p>
    <ol class="sb-feed-list"></ol>
  </section>`;

function sidebar({ site, current, base }) {
  const home = base || './';
  return html`<aside class="sb" id="sidebar" aria-label="站点导航">
  <div class="sb-top">
    <a class="brand" href="${home}#/" aria-label="${site.name} 首页">${brandMark}<span class="brand-text"><span class="brand-name">${site.name}</span><span class="brand-tag">中转站掺水检测</span></span></a>
    <button class="sb-x" type="button" data-menu-close aria-label="关闭导航菜单">${icon('close', 20)}</button>
  </div>
  <nav class="sb-nav" aria-label="主导航">
    <p class="sb-h">检测</p>
    ${navOf(site).map((n) => navLink(home, n, current))}
    <p class="sb-h">知识库</p>
    ${TOPICS.map((t) => html`<a href="${base}${t.slug}" title="${t.blurb}"${current === t.slug ? html` aria-current="page"` : ''}>${icon(t.icon, 20)}<span class="sb-label">${t.short}</span></a>`)}
    ${navLink(home, DOCS, current)}
  </nav>
  ${stats()}
  ${site.feed ? recentFeed(home) : ''}
  <div class="sb-foot">
    <a class="sb-feedback" href="${PROJECT.issues}" target="_blank" rel="noopener">${icon('chat', 17)}<span class="sb-label">提交反馈</span>${icon('external', 13)}</a>
    <p class="sb-retention">${icon('clock', 13)}<span>报告保留 30 天 · 密钥不落盘</span></p>
    <button class="sb-fold" type="button" data-sb-fold aria-pressed="false" title="收起 / 展开侧栏">${icon('fold', 18)}<span class="sb-label">收起侧栏</span></button>
  </div>
</aside>
<div class="sb-scrim" data-menu-close hidden></div>`;
}

// "外观"按钮的图标：半边实心的圆（明暗对比），和"绘图对比"的调色盘区分开
const lookIcon = raw('<svg class="ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 3.6a8.4 8.4 0 0 1 0 16.8z" fill="currentColor"/></svg>');

/** 顶栏的"外观"弹层：配色四选一、明暗三选一。选中状态（aria-pressed）由 theme.js 按访客的设置标上。 */
const look = () => html`<div class="look">
    <button class="icon-btn look-btn" type="button" data-look aria-expanded="false" aria-controls="look-pop" title="外观：配色与明暗">${lookIcon}<span class="look-label">外观</span></button>
    <div class="look-pop" id="look-pop" role="group" aria-label="外观" hidden>
      <p class="look-h">配色</p>
      <div class="look-accents">
        ${ACCENTS.map((a) => html`<button class="look-opt" type="button" data-accent-set="${a.id}" aria-pressed="false" title="${a.title}"><span class="look-sw look-sw-${a.id}" aria-hidden="true"><i></i><i></i><i></i></span><span class="look-name">${a.label}</span></button>`)}
      </div>
      <p class="look-h">明暗</p>
      <div class="look-modes">
        ${MODES.map((m) => html`<button class="look-mode" type="button" data-mode-set="${m.id}" aria-pressed="false">${icon(m.icon, 16)}<span>${m.label}</span></button>`)}
      </div>
    </div>
  </div>`;

function topbar({ site, base, title }) {
  const home = base || './';
  return html`<header class="top">
  <button class="icon-btn top-menu" type="button" data-menu-open aria-controls="sidebar" aria-expanded="false" aria-label="打开导航菜单">${icon('menu', 20)}</button>
  <a class="brand top-brand" href="${home}#/" aria-label="${site.name} 首页">${brandMarkTop}<span class="brand-name">${site.name}</span></a>
  <nav class="top-tabs" aria-label="快捷导航">
    <a href="${home}#start" data-top="new">新建检测</a>
    ${site.feed ? html`<a href="${home}#/reports" data-top="reports">全站报告</a>` : ''}
    <a href="${home}#/api" data-top="api">接口文档</a>
  </nav>
  <p class="top-title"><span class="top-site">${site.name}</span><span class="top-sep" aria-hidden="true">/</span><span id="top-title">${title}</span></p>
  ${officialStatus('bar')}
  <a class="icon-btn top-gh" href="${PROJECT.repo}" target="_blank" rel="noopener" title="GitHub 开源仓库" aria-label="GitHub 开源仓库">${icon('github', 18)}</a>
  ${look()}
  <a class="btn primary top-cta" href="${home}#start">开始检测${icon('arrow', 16)}</a>
</header>`;
}

function footer({ site, base }) {
  const home = base || './';
  return html`<footer class="foot">
  <div class="foot-in">
    <div class="foot-brand">
      <p class="foot-logo">${brandMarkFoot}<strong>${site.name}</strong></p>
      <p>专业的中转站检测平台：多维模型检测，核查 API 中转站是否掺水 —— 模型偷换、隐藏提示词、token 虚报、图片与动图丢弃、假流式，每个结论都附带证据。GPT / Claude / DeepSeek / Kimi 渠道鉴定，是官 Key 直接标出。</p>
      <p class="foot-repo">${icon('github', 15)}<a href="${PROJECT.repo}" target="_blank" rel="noopener">${PROJECT.repo.replace(/^https?:\/\//, '')}</a></p>
    </div>
    <nav class="foot-col" aria-label="功能"><p class="foot-h">功能</p>
      ${navOf(site).map((n) => html`<a href="${home}${n.href}">${n.label}</a>`)}<a href="${home}${DOCS.href}">${DOCS.label}</a></nav>
    <nav class="foot-col" aria-label="专题"><p class="foot-h">专题</p>
      ${TOPICS.map((t) => html`<a href="${base}${t.slug}">${t.nav}</a>`)}</nav>
    <nav class="foot-col" aria-label="开源"><p class="foot-h">开源</p>
      <a href="${PROJECT.repo}" target="_blank" rel="noopener">GitHub 开源仓库</a>
      <a href="${PROJECT.releases}" target="_blank" rel="noopener">发布版本</a>
      <a href="${base}changelog">更新日志</a>
      <a href="${home}#/api">接口文档</a>
      <a href="${PROJECT.issues}" target="_blank" rel="noopener">提交反馈</a></nav>
    <div class="foot-col"><p class="foot-h">承诺</p>
      <p>${icon('lock', 15)}密钥只存在内存里，不落盘、不进日志</p>
      <p>${icon('hide', 15)}检测的接口地址只有你自己看得到</p>
      <p>${icon('seal', 15)}报告带签名，可验真防篡改</p></div>
  </div>
  <p class="foot-note">© ${site.name} · ${PROJECT.name} —— 中转站检测 · 中转站掺水检测。${PROJECT.license} 许可证开源。检测结果只反映检测当时的表现，是证据而不是担保。</p>
</footer>`;
}

/**
 * @param {{site: {name: string, url: string|null, ogImage?: boolean, feed?: boolean, assets?: string}, title?: string, seo: {title: string, description: string, keywords?: string, path?: string, type?: string, jsonLd?: object[]}, main: unknown, app?: boolean, current?: string, base?: string, noindex?: boolean}} o
 *   site.feed：开着全站报告（侧边栏多一个栏目和"最近公开的检测"）
 *   base：页面不在站点根目录这一级时（404 页可能出现在任意深度），回到根目录的相对前缀，如 "../../"
 */
export function layout({ site, seo, main, app = false, current = 'home', base = '', noindex = false, title: given = null }) {
  const title = given ?? (current === 'home' ? NAV[0].label : (TOPICS.find((t) => t.slug === current)?.short ?? ''));
  return `<!doctype html>\n${html`<html lang="zh-CN" data-site="${site.name}" data-base="${base}">
${head({ site, seo, app, base, noindex })}
<body>
<a class="skip" href="#main">跳到正文</a>
<div class="shell">
${sidebar({ site, current, base })}
<div class="shell-main">
${topbar({ site, base, title })}
${officialStatus('strip')}
<main id="main" tabindex="-1"${app ? '' : html` class="doc-main"`}>
${main}
</main>
${footer({ site, base })}
</div>
</div>
${app ? html`<noscript><p class="noscript">发起检测和查看报告需要启用 JavaScript；检测内容介绍见上方正文。</p></noscript>` : ''}
</body>
</html>`}\n`;
}
