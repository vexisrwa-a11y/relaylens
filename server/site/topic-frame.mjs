// 专题页的公共骨架：标题区、正文、"继续阅读"、行动按钮，以及 Article / 面包屑结构化数据。
import { html } from '../../web/assets/util.mjs';
import { icon } from './icons.mjs';
import { TOPICS } from './layout.mjs';

export const wan = (v) => (v >= 10000 ? `${(v / 10000).toFixed(2).replace(/\.?0+$/, '')} 万` : String(v));

/**
 * @param {{site: object, slug: string, title: string, description: string, keywords: string, h1: string, lead: string, body: unknown, cta: string}} o
 */
export function topic({ site, slug, title, description, keywords, h1, lead, body, cta }) {
  const me = TOPICS.find((t) => t.slug === slug);
  const others = TOPICS.filter((t) => t.slug !== slug);
  const url = site.url ? `${site.url}/${slug}` : undefined;
  const home = site.url ? `${site.url}/` : undefined;
  const jsonLd = [
    { '@context': 'https://schema.org', '@type': 'Article', headline: h1, description, inLanguage: 'zh-CN', mainEntityOfPage: url, author: { '@type': 'Organization', name: site.name, url: home }, publisher: { '@type': 'Organization', name: site.name, url: home } },
    ...(url ? [{ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: site.name, item: home }, { '@type': 'ListItem', position: 2, name: me.nav, item: url }] }] : []),
  ];
  return {
    seo: { title, description, keywords, path: slug, type: 'article', jsonLd },
    main: html`<section class="doc-hero"><div class="doc-hero-in">
  <nav class="crumbs" aria-label="面包屑"><a href="./">${site.name}</a> › ${me.nav}</nav>
  <h1>${h1}</h1>
  <p class="doc-lead">${lead}</p>
  <p class="lp-cta"><a class="btn primary big" href="./#start">立即检测中转站${icon('arrow', 18)}</a></p>
</div></section>
<article class="doc-body">
${body}
<h2>继续阅读</h2>
<div class="doc-next">${others.map((t) => html`<a href="${t.slug}"><strong>${t.nav}</strong><span>${t.blurb}</span></a>`)}</div>
<div class="doc-cta"><p>${cta}</p><a class="btn hero-btn big" href="./#start">开始检测${icon('arrow', 18)}</a></div>
</article>`,
  };
}
