// 更新日志：服务端直出，完整列出每个版本的改动；首页只展示最新几条，并链到这里。
import { html } from '../../web/assets/util.mjs';
import { icon } from './icons.mjs';
import { CHANGELOG, PROJECT } from './changelog-data.mjs';

const TAG_LABEL = { NEW: '新增', UPDATE: '更新', FIX: '修复' };

export function changelogPage({ site }) {
  const latest = CHANGELOG[0]?.version;
  const body = html`<article class="cl-page">
<header class="pg-head">
  <p class="eyebrow">开源 · 版本记录</p>
  <h1 class="h1">更新日志</h1>
  <p class="pg-lead">${site.name}（RelayLens）的每个版本做了什么、渠道鉴定和检测算法改了什么，都记在这里。项目以 MIT 许可证开源，欢迎在 GitHub 上查看源码、提 Issue 或参与改进。</p>
  <p class="cl-links"><a class="btn primary" href="${PROJECT.repo}" target="_blank" rel="noopener">${icon('github', 16)}GitHub 开源仓库${icon('external', 14)}</a><a class="btn" href="${PROJECT.releases}" target="_blank" rel="noopener">${icon('star', 16)}GitHub Releases${icon('external', 14)}</a><a class="btn" href="${PROJECT.issues}" target="_blank" rel="noopener">${icon('chat', 16)}提交反馈</a></p>
</header>
<div class="cl-list">${CHANGELOG.map((entry) => html`<section class="card cl-card" id="v${entry.version.replace(/\./g, '-')}">
  <header class="cl-head">
    <p class="cl-meta"><span class="cl-ver">v${entry.version}</span><time class="cl-date" datetime="${entry.date}">${entry.date}</time>${entry.version === latest ? html`<span class="cl-latest">最新</span>` : ''}</p>
    <h2>${entry.title}</h2>
    <p class="cl-summary">${entry.summary}</p>
  </header>
  <ul class="cl-items">${entry.items.map((item) => html`<li>
    <span class="cl-tag cl-tag-${(item.tag ?? 'UPDATE').toLowerCase()}">${TAG_LABEL[item.tag] ?? item.tag ?? '更新'}</span>
    <div class="cl-item-body"><h3>${item.title}</h3><p>${item.text}</p></div>
  </li>`)}</ul>
</section>`)}</div>
<section class="card cl-open">
  <div class="cl-open-main">
    <p class="eyebrow">开源地址</p>
    <h2>${PROJECT.name} · 零依赖的中转站检测站</h2>
    <p>源码、检测项、模拟中转站和部署脚本都在 GitHub 上，使用 MIT 许可证。你可以直接查看每一项检测是怎么做的，也可以把它部署到自己的服务器，用一行命令在本机运行。</p>
    <p class="cl-repo"><code>${PROJECT.repo}</code><button class="btn" type="button" data-copy="${PROJECT.repo}">${icon('copy', 15)}复制地址</button></p>
    <p class="cl-commands"><code>git clone ${PROJECT.repo}.git &amp;&amp; cd relaylens &amp;&amp; node server/main.mjs</code></p>
  </div>
  <div class="cl-open-side">
    <p class="cl-open-h">也看看</p>
    <a href="./#/api">${icon('code', 16)}<span><strong>公共检测 API</strong><small>OpenAPI 3.1 · 脚本与 Agent 接入</small></span>${icon('arrow', 15)}</a>
    <a href="./#/docs">${icon('scale', 16)}<span><strong>评分标准</strong><small>每一项怎么测、怎么判、怎么计分</small></span>${icon('arrow', 15)}</a>
    <a href="zhongzhuanzhan-chanshui">${icon('drop', 16)}<span><strong>掺水手法</strong><small>常见手法与对应的检测项</small></span>${icon('arrow', 15)}</a>
  </div>
</section>
</article>`;

  return {
    seo: {
      title: `更新日志与版本记录 - ${site.name}`,
      description: `${site.name}（RelayLens）更新日志：GPT 渠道鉴定、Kimi KVV、DeepSeek 原厂升级、鉴定报告卡与证书 PNG、公共检测 API、首页改版与检测算法更新。`,
      path: 'changelog',
    },
    main: body,
  };
}
