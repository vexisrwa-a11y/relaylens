// 首页：首屏（主标题 + 检测台）+ 介绍区块（报告样例、掺水手法、九大维度、绘图对比、流程、可信依据、常见问题）。
import { html } from '../../web/assets/util.mjs';
import { drawShowcase } from '../../web/assets/draw-view.mjs';
import { icon } from './icons.mjs';
import { hero, preview } from './home-hero.mjs';
import { TRICKS, STEPS, PROOFS, faq } from './home-data.mjs';

const LEVEL_TITLE = { quick: '快速体检', standard: '标准检测', deep: '深度审计' };

const head = (eyebrow, id, title, lead) => html`<header class="sec-head"><p class="eyebrow">${eyebrow}</p><h2 id="${id}">${title}</h2>${lead ? html`<p class="sec-lead">${lead}</p>` : ''}</header>`;

/** 常见问题分成左右两栏，各排各的：展开一条只会把同一栏下面的往下推，另一栏不会被撑出空白。窄屏上两栏上下相接，顺序不变。 */
const faqColumns = (faqs) => [faqs.slice(0, Math.ceil(faqs.length / 2)), faqs.slice(Math.ceil(faqs.length / 2))];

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
<section class="lp-sec" aria-labelledby="sample-h">
  <div class="lp-split">
    <div class="lp-split-copy">
      <p class="eyebrow">检测报告</p><h2 id="sample-h">几分钟后，你会拿到这样一份中转站检测报告</h2>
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
  ${head('模型检测', 'dims-h', `${n.dims} 大维度、${n.probes} 项检测，完整的模型检测`, '从"是不是这个模型"到"有没有多收钱"，每个维度单独打分，再按权重汇总成总分。')}
  <div class="lp-grid3">${meta.dimensions.map((d) => html`<article class="card dim-card"><h3>${d.title}<span class="dim-w">权重 ${d.weight} · ${of(d.id).length} 项</span></h3><p>${d.desc}</p>
    <details class="fold"><summary>看这 ${of(d.id).length} 项检测</summary><ul class="details">${of(d.id).map((p) => html`<li><strong>${p.title}</strong><span class="muted">（${LEVEL_TITLE[p.level] ?? p.level}起）</span></li>`)}</ul></details></article>`)}</div>
  <p class="sec-more"><a href="moxing-jiance">模型检测是怎么鉴别真伪的${icon('arrow', 16)}</a><a href="./#/docs">每一项怎么测、怎么判${icon('arrow', 16)}</a></p>
</section>
<section class="lp-sec alt" aria-labelledby="draw-h">
  ${head('绘图对比', 'draw-h', '让模型现场作画，和官方同题比一比', '同一道随机题目，中转站和官方接口各画一遍：两幅画并排放，再把画作量化成"相对官方的比例"。小模型冒充旗舰，一眼就能看出来。')}
  ${drawShowcase(meta.draw?.sample, { metrics: meta.draw?.metrics })}
  <p class="sec-more"><a class="btn primary big" href="./#/draw">试试绘图对比${icon('arrow', 18)}</a></p>
</section>
<section class="lp-sec" aria-labelledby="steps-h">
  ${head('检测流程', 'steps-h', '三步完成一次中转站检测', '不用注册，不用安装。快速体检一分钟左右，深度审计十几分钟。')}
  <ol class="lp-steps">${STEPS.map((s, i) => html`<li><span class="step-n">${i + 1}</span><span class="feat-ico">${icon(s.icon)}</span><h3>${s.title}</h3><p>${s.text}</p></li>`)}</ol>
  <p class="sec-more"><a href="zhongzhuanzhan-jiance">中转站检测测什么、报告怎么读${icon('arrow', 16)}</a></p>
</section>
<section class="lp-sec alt" aria-labelledby="proofs-h">
  ${head('为什么可信', 'proofs-h', '结论有证据，证据可复查', '检测站给出的每一条"确凿"结论，背后都是可以对照原始请求与响应复查的证据。')}
  <div class="lp-grid2">${PROOFS.map((p) => html`<article class="proof"><span class="feat-ico">${icon(p.icon)}</span><div><h3>${p.title}</h3><p>${p.text}</p></div></article>`)}</div>
</section>
<section class="lp-sec" aria-labelledby="faq-h">
  ${head('常见问题', 'faq-h', '关于中转站检测与模型检测')}
  <div class="lp-faq">${faqColumns(faqs).map((col, c) => html`<div class="lp-faq-col">${col.map(([q, a], i) => html`<details${c === 0 && i === 0 ? html` open` : ''}><summary><h3>${q}</h3></summary><p>${a}</p></details>`)}</div>`)}</div>
</section>
<section class="lp-cta-band" aria-labelledby="cta-h">
  <h2 id="cta-h">你用的中转站，掺水了吗？</h2>
  <p>填入接口地址和密钥，几分钟拿到一份带证据的中转站掺水检测报告。</p>
  <p><a class="btn hero-btn big" href="#start">立即检测${icon('arrow', 18)}</a></p>
</section>
</div>`;
}

/** @returns {{seo: object, main: unknown}} */
export function homePage({ meta, site, tricks }) {
  const n = { probes: meta.probes.length, dims: meta.dimensions.length, protocols: meta.protocols.length - 1, tricks, suites: meta.suites, feed: Boolean(meta.publicFeed) };
  const faqs = faq(n);
  const description = `${site.name}是专业的中转站检测平台：${n.probes} 项检测、${n.dims} 大维度，核查 API 中转站是否掺水——模型降级偷换、隐藏提示词注入、token 虚报、假流式、图片与动图丢弃。多维模型检测准确率99%，几分钟出具带证据的中转站掺水检测报告。`;
  const url = site.url ? `${site.url}/` : undefined;
  const jsonLd = [
    { '@context': 'https://schema.org', '@type': 'WebSite', name: site.name, alternateName: ['中转站检测', '中转站掺水检测'], url, inLanguage: 'zh-CN', description },
    {
      '@context': 'https://schema.org', '@type': 'WebApplication', name: `${site.name} - 中转站检测`, url, applicationCategory: 'DeveloperApplication', operatingSystem: 'Web', inLanguage: 'zh-CN',
      description, offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' }, featureList: meta.dimensions.map((d) => d.title),
    },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ];
  return {
    seo: { title: `${site.name} - 中转站检测 · 中转站掺水检测｜多维模型检测准确率99%`, description, path: '', jsonLd },
    main: html`${hero(meta, n)}
<div id="view" class="page" tabindex="-1"></div>
${sections(meta, n, faqs)}`,
  };
}
