// 首页：首屏（"你的模型，掺水了吗？" + 检测台）+ 本地零信任运行 + 最近公开的检测 +
// 关于（4 张说明卡）+ 示例报告 + 掺水手法 + 九大维度 + 常见问题。
// 绘图对比已移到侧边栏的「绘图对比」栏目，首页不再放大模块；单问单答在检测台下方。
import { html } from '../../web/assets/util.mjs';
import { icon } from './icons.mjs';
import { hero, preview } from './home-hero.mjs';
import { TRICKS, ABOUT, faq } from './home-data.mjs';
import { PROJECT } from './changelog-data.mjs';

const head = (eyebrow, id, title, lead) => html`<header class="sec-head"><p class="eyebrow">${eyebrow}</p><h2 id="${id}">${title}</h2>${lead ? html`<p class="sec-lead">${lead}</p>` : ''}</header>`;

/** 常见问题分成左右两栏，各排各的：展开一条只会把同一栏下面的往下推，另一栏不会被撑出空白。窄屏上两栏上下相接，顺序不变。 */
const faqColumns = (faqs) => [faqs.slice(0, Math.ceil(faqs.length / 2)), faqs.slice(Math.ceil(faqs.length / 2))];

const LOCAL_CMD = `git clone ${PROJECT.repo}.git && cd relaylens && node server/main.mjs`;

function localRun() {
  return html`<section class="local-run" id="local-run" data-home aria-labelledby="local-h">
  <div class="local-run-in">
    <div class="local-run-copy">
      <p class="local-kicker">${icon('lock', 15)}本地零信任运行</p>
      <h2 id="local-h">不放心填入付费 Key？先建临时子 Key，或一行命令在本机直连运行</h2>
      <p>密钥永不出本机。RelayLens 零依赖、只有一个 Node.js 进程，克隆下来就能跑；也可以 Docker 自托管。</p>
    </div>
    <div class="local-run-side">
      <div class="local-cmd"><code>${LOCAL_CMD}</code><button class="btn" type="button" data-copy="${LOCAL_CMD}">${icon('copy', 15)}复制命令</button></div>
      <p class="local-links"><a href="${PROJECT.repo}" target="_blank" rel="noopener">${icon('github', 15)}GitHub 开源仓库${icon('external', 13)}</a><a href="${PROJECT.releases}" target="_blank" rel="noopener">下载发布版${icon('external', 13)}</a><a href="${PROJECT.issues}" target="_blank" rel="noopener">提交反馈</a></p>
    </div>
  </div>
</section>`;
}

function about() {
  return html`<section class="lp-sec about-sec" aria-labelledby="about-h">
  <div class="about-head">
    <div class="about-copy">
      <p class="eyebrow">中转站检测说明</p>
      <h2 id="about-h">关于 ${PROJECT.site}（${PROJECT.name}）</h2>
      <p class="sec-lead">开源免费的大模型中转站检测与 API 审计检测站，面向 Claude、DeepSeek、Kimi、GPT、Gemini 等主流接口，用公开可复现的探针核验降智、偷换模型、隐藏注入、渠道来源与协议改写。</p>
    </div>
    <div class="about-links">
      <a class="btn" href="./#/api">${icon('code', 16)}浏览公共检测 API</a>
      ${PROJECT ? html`<a class="btn" href="./#/reports">${icon('report', 16)}查询历史检测报告</a>` : ''}
      <a class="btn primary" href="${PROJECT.repo}" target="_blank" rel="noopener">${icon('github', 16)}GitHub 开源仓库${icon('external', 14)}</a>
    </div>
  </div>
  <div class="about-grid">${ABOUT.map((a, i) => html`<article class="about-card"><span class="about-n">${String(i + 1).padStart(2, '0')}</span><div><h3>${a.title}</h3><p>${a.text}</p></div></article>`)}</div>
  <p class="about-repo">${icon('github', 15)}开源地址：<a href="${PROJECT.repo}" target="_blank" rel="noopener">${PROJECT.repo.replace(/^https?:\/\//, '')}</a><span>·</span>${PROJECT.license} 许可证<span>·</span><a href="changelog">查看更新日志${icon('arrow', 14)}</a></p>
</section>`;
}

function sections(meta, n, faqs) {
  const titleOf = new Map(meta.probes.map((p) => [p.id, p.title]));
  const of = (g) => meta.probes.filter((p) => p.group === g);
  const READS = [
    ['gauge', '总分与结论', '0～100 分加一句话结论。出现确凿证据时总分直接封顶，不会被几十个通过项冲淡。'],
    ['search', '主要发现', '按"确凿 / 异常 / 疑点"分级列出，每一条都能点开看对应的证据。'],
    ['layers', '九个维度的得分', '模型真实性、计费、图片、动图、流式……哪一块有问题一目了然。'],
    ['report', '请求与响应原文', '发了什么、模型回了什么、token 怎么计的，全部留档，可导出、可验真。'],
  ];
  return html`<div class="lp-more" data-home>
${about()}
<section class="lp-sec" aria-labelledby="sample-h">
  <div class="lp-split">
    <div class="lp-split-copy">
      <p class="eyebrow">鉴定报告卡</p><h2 id="sample-h">几分钟后，你会拿到这样一份中转站鉴定报告</h2>
      <ul class="lp-reads">${READS.map(([ico, title, text]) => html`<li><span class="feat-ico">${icon(ico)}</span><div><h3>${title}</h3><p>${text}</p></div></li>`)}</ul>
      <p class="lp-cta"><a class="btn primary big" href="#start">开始检测${icon('arrow', 18)}</a>${meta.publicFeed ? html`<a class="btn big" href="./#/reports">看看别人的检测报告</a>` : ''}</p>
    </div>
    ${preview()}
  </div>
</section>
<section class="lp-sec alt" aria-labelledby="tricks-h">
  ${head('中转站掺水', 'tricks-h', `中转站掺水的 ${TRICKS.length} 类常见手法，逐项检测`, '掺水不只是"换个便宜模型"。下面每一类手法，都有对应的检测项负责把它揪出来。')}
  <div class="lp-grid4">${TRICKS.map((t) => html`<article class="feat"><span class="feat-ico">${icon(t.icon)}</span><h3>${t.title}</h3><p>${t.text}</p>
    <p class="feat-tags">${t.probes.map((id) => html`<span>${titleOf.get(id) ?? id}</span>`)}</p></article>`)}</div>
  <p class="sec-more"><a href="zhongzhuanzhan-chanshui">查看全部 ${n.tricks} 种中转站掺水手法与识别方法${icon('arrow', 16)}</a></p>
</section>
<section class="lp-sec" aria-labelledby="dims-h">
  ${head('模型检测', 'dims-h', `${n.dims} 大维度、${n.probes} 项检测，完整的模型检测`, '从"是不是这个模型"到"有没有多收钱"、上游到底是什么渠道，每个维度单独打分，再按权重汇总成总分。')}
  <div class="lp-grid3">${meta.dimensions.map((d) => html`<article class="card dim-card"><h3>${d.title}<span class="dim-w">权重 ${d.weight} · ${of(d.id).length} 项</span></h3><p>${d.desc}</p>
    <details class="fold"><summary>看这 ${of(d.id).length} 项检测</summary><ul class="details">${of(d.id).map((p) => html`<li><strong>${p.title}</strong><span class="muted">（${p.level === 'quick' ? '快速体检' : p.level === 'standard' ? '标准检测' : '深度审计'}起）</span></li>`)}</ul></details></article>`)}</div>
  <p class="sec-more"><a href="moxing-jiance">模型检测是怎么鉴别真伪的${icon('arrow', 16)}</a><a href="./#/docs">每一项怎么测、怎么判${icon('arrow', 16)}</a></p>
</section>
<section class="lp-sec" aria-labelledby="faq-h">
  ${head('常见问题', 'faq-h', '关于中转站检测与模型检测')}
  <div class="lp-faq">${faqColumns(faqs).map((col, c) => html`<div class="lp-faq-col">${col.map(([q, a], i) => html`<details${c === 0 && i === 0 ? html` open` : ''}><summary><h3>${q}</h3></summary><p>${a}</p></details>`)}</div>`)}</div>
</section>
<section class="lp-cta-band" aria-labelledby="cta-h">
  <h2 id="cta-h">你用的中转站，掺水了吗？</h2>
  <p>填入接口地址和密钥，几分钟拿到一份带证据、带渠道结论的中转站检测报告。</p>
  <p><a class="btn hero-btn big" href="#start">立即检测${icon('arrow', 18)}</a></p>
</section>
</div>`;
}

/** @returns {{seo: object, main: unknown}} */
export function homePage({ meta, site, tricks }) {
  const n = { probes: meta.probes.length, dims: meta.dimensions.length, protocols: meta.protocols.length - 1, tricks: tricks ?? TRICKS.length, trickCats: TRICKS.length, suites: meta.suites, feed: Boolean(meta.publicFeed) };
  const faqs = faq(n);
  const description = `${site.name}是专业的中转站检测平台：${n.probes} 项检测、${n.dims} 大维度，核查 API 中转站是否掺水——模型降级偷换、隐藏提示词注入、token 虚报、假流式、图片与动图丢弃，并鉴定 Claude / DeepSeek / GPT / Kimi 上游渠道，是官 Key 直接标出。综合准确率 99%，几分钟出具带证据、可验真的中转站检测报告。`;
  const url = site.url ? `${site.url}/` : undefined;
  const jsonLd = [
    { '@context': 'https://schema.org', '@type': 'WebSite', name: site.name, alternateName: ['中转站检测', '中转站掺水检测', 'RelayLens'], url, inLanguage: 'zh-CN', description },
    {
      '@context': 'https://schema.org', '@type': 'WebApplication', name: `${site.name} - 中转站检测`, url, applicationCategory: 'DeveloperApplication', operatingSystem: 'Web', inLanguage: 'zh-CN',
      description, offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' }, featureList: [...meta.dimensions.map((d) => d.title), 'GPT / Claude / DeepSeek / Kimi 渠道鉴定'],
    },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ];
  return {
    seo: { title: `${site.name} - 中转站检测｜GPT/Claude/DeepSeek/Kimi 渠道鉴定与官 Key 审计`, description, path: '', jsonLd },
    main: html`${hero(meta, n)}
${localRun()}
<div id="view" class="page" tabindex="-1"></div>
${sections(meta, n, faqs)}`,
  };
}
