// 站点页面的入口：首页、专题页、robots.txt、sitemap.xml。全部在内存里渲染一次后缓存。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { html } from '../../web/assets/util.mjs';
import { assetFingerprint } from '../web/http.mjs';
import { layout, TOPICS } from './layout.mjs';
import { icon } from './icons.mjs';
import { homePage } from './home.mjs';
import { TOPIC_BUILDERS } from './topics.mjs';
import { changelogPage } from './changelog.mjs';

const HTML = 'text/html; charset=utf-8';

/** 中转站排行已经取消：旧的排行页地址转到全站报告。 */
const OLD_RANK_SLUG = 'zhongzhuanzhan-paihang';

/**
 * @param {{meta: object, siteName: string, webDir: string, tricks: number, personas: Record<string, string>, publicFeed?: boolean}} o
 *   publicFeed：开启了全站报告（公开列表）时，侧边栏里有"全站报告"和最近公开的检测
 * @returns {{respond(pathname: string, siteUrl: string|null): null | {redirect: string} | {body: string, etag: string, type: string, cache: string}, notFound(pathname: string): null | {body: string, etag: string, type: string, cache: string, status: number}, slugs: string[]}}
 */
export function createSite({ meta, siteName, webDir, tricks, personas, publicFeed = false }) {
  const ogImage = existsSync(path.join(webDir, 'assets', 'og.png'));
  const feed = Boolean(publicFeed);
  const lastmod = new Date().toISOString().slice(0, 10);
  // 页面里的样式和脚本都从带内容指纹的目录引用（见 server/web/http.mjs 的 assetFingerprint）。启动时算一次：改了前端文件要重启服务
  const assetVersion = assetFingerprint(path.join(webDir, 'assets'));
  const assets = `assets/v${assetVersion}/`;
  const builders = new Map([['', (site) => ({ ...homePage({ meta, site, tricks }), app: true, current: 'home' })]]);
  for (const t of TOPICS) {
    const build = TOPIC_BUILDERS[t.slug];
    if (build) builders.set(t.slug, (site) => ({ ...build({ meta, site, tricks, personas }), app: false, current: t.slug }));
  }
  builders.set('changelog', (site) => ({ ...changelogPage({ site }), app: false, current: 'changelog' }));
  // 站点地址在没有配置 PUBLIC_URL 时来自请求头（已按白名单校验）：缓存条目数设上限，免得被撑大
  const cache = new Map();
  const remember = (key, make) => {
    let hit = cache.get(key);
    if (!hit) {
      const made = make();
      hit = { ...made, etag: `W/"${createHash('sha1').update(made.body).digest('base64url').slice(0, 18)}"` };
      if (cache.size >= 64) cache.clear();
      cache.set(key, hit);
    }
    return hit;
  };

  function page(slug, siteUrl) {
    const build = builders.get(slug);
    if (!build) return null;
    return remember(`${siteUrl ?? ''}|${slug}`, () => {
      const site = { name: siteName, url: siteUrl, ogImage, feed, assets };
      const p = build(site);
      return { body: layout({ site, seo: p.seo, main: p.main, app: p.app, current: p.current }), type: HTML, cache: 'no-cache, no-transform' };
    });
  }

  const robots = (siteUrl) =>
    remember(`${siteUrl ?? ''}|robots`, () => ({
      body: `User-agent: *\nAllow: /\nDisallow: /api/\n${siteUrl ? `\nSitemap: ${siteUrl}/sitemap.xml\n` : ''}`,
      type: 'text/plain; charset=utf-8',
      cache: 'public, max-age=3600',
    }));

  const sitemap = (siteUrl) =>
    remember(`${siteUrl}|sitemap`, () => {
      const urls = [...builders.keys()].map((slug) => `  <url><loc>${siteUrl}/${slug}</loc><lastmod>${lastmod}</lastmod><changefreq>weekly</changefreq><priority>${slug ? '0.8' : '1.0'}</priority></url>`);
      return { body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`, type: 'application/xml; charset=utf-8', cache: 'public, max-age=3600' };
    });

  function respond(pathname, siteUrl) {
    if (pathname === '/' || pathname === '/index.html') return page('', siteUrl);
    if (pathname === '/robots.txt') return robots(siteUrl);
    if (pathname === '/sitemap.xml') return siteUrl ? sitemap(siteUrl) : null;
    const m = /^\/([a-z][a-z0-9-]{0,40})(\/?)$/.exec(pathname);
    if (!m) return null;
    // 以前的中转站排行页：收藏夹和搜索结果里的旧链接转到全站报告（相对地址，子路径部署也对）
    if (m[1] === OLD_RANK_SLUG) return { redirect: `${m[2] ? '../' : './'}#/reports` };
    if (!builders.has(m[1])) return null;
    // 专题页不带结尾斜杠（带了的话页面里的相对地址会错位）
    if (m[2]) return { redirect: `../${m[1]}` };
    return page(m[1], siteUrl);
  }

  // 不存在的地址：一张带导航的 404 页，而不是一行报错。它可能出现在任意深度（/a/b/c），
  // 所以资源和链接都带上回到站点根目录的相对前缀；页面里不回显访客请求的路径，按深度缓存。
  function notFound(pathname) {
    const depth = (pathname.match(/\//g) ?? []).length - 1;
    if (depth < 0 || depth > 12) return null;
    const base = '../'.repeat(depth);
    const home = base || './';
    return remember(`404|${base}`, () => ({
      status: 404,
      type: HTML,
      cache: 'no-store, no-transform', // no-transform：不许 CDN 往 404 页里塞脚本（会撞上 CSP）
      body: layout({
        site: { name: siteName, url: null, feed, assets },
        seo: { title: `页面不存在 - ${siteName}`, description: `这个地址没有对应的页面。${siteName}：中转站检测、模型检测、中转站掺水检测。` },
        base,
        noindex: true,
        current: '',
        title: '页面不存在',
        main: html`<section class="nf">
  <p class="nf-code" aria-hidden="true">404</p>
  <h1>页面不存在</h1>
  <p class="nf-lead">这个地址没有对应的页面：可能是链接写错了，也可能是内容已经挪走。</p>
  <p class="lp-cta"><a class="btn primary big" href="${home}#start">开始检测中转站${icon('arrow', 18)}</a><a class="btn big" href="${home}#/mine">我的报告</a></p>
  <nav class="doc-next" aria-label="专题">${TOPICS.map((t) => html`<a href="${base}${t.slug}"><strong>${t.nav}</strong><span>${t.blurb}</span></a>`)}</nav>
</section>`,
      }),
    }));
  }

  return { respond, notFound, assetVersion, slugs: [...builders.keys()] };
}
