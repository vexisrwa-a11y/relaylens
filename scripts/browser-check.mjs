// 可选的浏览器端到端检查（开发自检用）：用真实的 Chromium 把网站走一遍。
// 项目本身零依赖，这个脚本需要你另外准备 playwright-core 和一个 Chromium：
//
//   PLAYWRIGHT_CORE=/path/to/node_modules CHROME_BIN=/path/to/chrome \
//     node scripts/browser-check.mjs <网址> [域名]
//
// <网址> 可以是 http://127.0.0.1:3210/，也可以是经 nginx 反代后的地址（域名根路径或子路径，如 https://www.example.com/check/）。
// 给了 [域名] 时，浏览器会把它解析到 127.0.0.1 并忽略证书错误（配合 deploy/test-sandbox.sh 的 RL_SANDBOX_HOOK 使用）。
//
// 检查分两部分：
//   1. 只读的部分，任何站点都能跑（包括线上）：首页与外壳、"外观"里的配色与明暗、侧边栏的检测次数、检测表单、
//      全站报告（列表、侧边栏和别人打开的报告里都不能出现接口地址）、按检测 ID 查看、分享与下载、管理页的登录框、
//      旧的排行页地址、文档与专题页、手机端抽屉和平板图标栏。不发起检测、不输入管理口令，站点上不留任何数据。
//   2. 报告流程，只在开了演示检测的站点上跑（启动时带 DEMO=1，即开发和沙箱环境）：界面上没有演示入口，
//      由脚本在页面里直接调接口发起演示任务；检查完把生成的报告全部删掉。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const [BASE, DOMAIN] = process.argv.slice(2);
if (!BASE || !process.env.PLAYWRIGHT_CORE || !process.env.CHROME_BIN) {
  console.error('用法见本文件开头的注释（需要 PLAYWRIGHT_CORE 和 CHROME_BIN 两个环境变量）。');
  process.exit(2);
}
const require = createRequire(path.join(path.resolve(process.env.PLAYWRIGHT_CORE), 'x.js'));
const { chromium } = require('playwright-core');

const base = new URL(BASE);
const basePath = base.pathname;
const args = ['--no-sandbox', '--disable-gpu', ...(DOMAIN ? [`--host-resolver-rules=MAP ${DOMAIN} 127.0.0.1`] : [])];
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: Boolean(DOMAIN), acceptDownloads: true });
const page = await ctx.newPage();

const problems = [];
const seen = new Set();
const posted = [];
const mask = (s) => s.replace(/[a-f0-9]{24}/g, '<id>');
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') problems.push(`[console.${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('crash', () => problems.push('[崩溃] 页面的渲染进程崩溃了'));
page.on('request', (r) => {
  if (r.method() !== 'GET') posted.push(`${r.method()} ${mask(new URL(r.url()).pathname)}`);
});
page.on('requestfailed', (r) => {
  // 以前点"导出"时浏览器把导航转成下载，会报一次 ERR_ABORTED（现在改成了 fetch 下载，留着这条兼容旧页面）
  if (!/export\?format=/.test(r.url())) problems.push(`[requestfailed] ${mask(r.url())} ${r.failure()?.errorText}`);
});
page.on('response', (r) => {
  const u = new URL(r.url());
  if (u.protocol === 'data:' || u.protocol === 'blob:') return;
  seen.add(mask(u.pathname).replace(/\/assets\/v[0-9a-f]{12}\//, '/assets/v<指纹>/').replace(/\/art\/draw\.\w+$/, '/art/<画作>'));
  // 所有请求都必须落在站点自己的路径之下：子路径部署时，越界的请求会打到别的站点上
  if (u.host !== base.host || !u.pathname.startsWith(basePath)) problems.push(`[越界请求] ${mask(r.url())}`);
  if (r.status() >= 400) problems.push(`[HTTP ${r.status()}] ${mask(r.url())}`);
});
const must = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  if (!cond) problems.push(`[断言] ${what}`);
};
const text = async (selector) => String((await page.textContent(selector)) ?? '').replace(/\s+/g, ' ').trim();
const current = (nav) => page.getAttribute(`.sb-nav a[data-nav="${nav}"]`, 'aria-current').then((v) => v === 'page');
/** 当前页面里的图片是否全部能解码。 */
const decodeAll = (selector) =>
  page.$$eval(selector, async (els) => {
    let ok = 0;
    for (const el of els) {
      el.loading = 'eager';
      el.scrollIntoView();
      try {
        await el.decode();
        ok += el.naturalWidth > 0 ? 1 : 0;
      } catch {
        /* 解码失败 */
      }
    }
    return { n: els.length, ok };
  });
/** 没有横向溢出：页面不比屏幕宽。 */
const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
/**
 * 发起一次演示检测。界面上没有演示入口（演示只留给开发和回归测试），所以直接调接口，
 * 再照着应用自己的做法把所有者令牌记进"我的报告"、跳到进度页。
 */
async function launchDemo(body, entry) {
  await page.evaluate(
    async ({ body, entry }) => {
      const r = await fetch('api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`发起演示任务失败：HTTP ${r.status}`);
      const j = await r.json();
      const KEY = 'relaylens.reports.v1';
      const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
      list.unshift({ id: j.id, token: j.token, createdAt: new Date().toISOString(), demo: true, ...entry });
      localStorage.setItem(KEY, JSON.stringify(list));
      location.hash = `#/job/${j.id}`;
    },
    { body, entry },
  );
  await page.waitForURL(/#\/job\//);
}
/** 一段文字里有没有像接口地址的东西：网址、IPv4、常见后缀的域名。 */
const looksLikeAddress = (s) => /https?:\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|cn|io|ai|top|xyz|cc|dev|app|me|co|vip|pro|site|online|tech|club|fun|link)\b/i.test(s);
/** 点报告页上的"下载"：返回文件名和内容。下载走 fetch（所有者要带令牌），文件名由服务端给。 */
async function downloadAs(format) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`button[data-act="download"][data-format="${format}"]`)]);
  const file = await dl.path();
  return { name: dl.suggestedFilename(), body: file ? readFileSync(file, 'utf8') : '' };
}
/** 报告页的"分享"：链接、二维码、复制，再点一次收起。 */
async function checkShare(id) {
  await page.click('button[data-act="share"]');
  await page.waitForSelector('#share-box', { state: 'visible' });
  const link = await page.inputValue('#share-box .share-url');
  const qr = await page.$eval('#share-box svg.qr path', (el) => el.getAttribute('d').length);
  must(link === `${page.url().split('#')[0]}#/r/${id}` && qr > 100 && (await page.getAttribute('button[data-act="share"]', 'aria-expanded')) === 'true', `分享：链接 ${mask(link)}，带二维码`);
  await page.click('#share-box button[data-act="copy"]');
  must(/已复制|复制失败/.test(await text('#toolbar-note')), `复制链接：${await text('#toolbar-note')}`);
  await page.click('button[data-act="share"]');
  must(await page.isHidden('#share-box'), '再点一次"分享"收起');
}
/** 删掉当前打开的报告（顺便验证删除功能），不在站点上留垃圾数据。 */
async function removeReport() {
  page.once('dialog', (d) => d.accept());
  await page.click('button[data-act=delete]');
  await page.waitForURL(/#\/mine/);
  await page.waitForTimeout(400);
}

try {
  const first = await page.goto(BASE);
  must(String(await first.headerValue('content-security-policy')).startsWith("default-src 'none'"), '首页带严格的 CSP');
  // 样式和脚本都从带内容指纹的目录加载（部署后不会出现"新页面配旧样式"），并且允许浏览器长期缓存（经过 CDN 也要成立）
  const assetRefs = await page.evaluate(async () => {
    const refs = [...document.querySelectorAll('link[rel=stylesheet], script[src]')].map((e) => e.getAttribute('href') || e.getAttribute('src'));
    const r = await fetch(refs[0], { cache: 'no-store' });
    return { refs, cache: r.headers.get('cache-control') };
  });
  must(assetRefs.refs.length >= 10 && assetRefs.refs.every((h) => /(^|\/)assets\/v[0-9a-f]{12}\//.test(h)) && /immutable/.test(String(assetRefs.cache)), `样式和脚本从带内容指纹的目录加载（${assetRefs.refs.length} 个），缓存策略：${assetRefs.cache}`);
  await page.waitForSelector('#audit-form');
  must(/模型检测/.test(await page.title()), `标题：${await page.title()}`);
  must((await page.$$('.dim-card')).length === 9, '首页直出了 9 个维度卡片');
  must((await page.$$('h1')).length === 1 && /你的模型，\s*掺水了吗/.test(await page.textContent('h1')), '首屏标题');
  await page.waitForFunction(() => document.querySelector('#estimate')?.textContent.includes('本次共'));
  must(true, '前端接管了表单（meta 接口可用）');
  const meta = await page.evaluate(async () => (await fetch('api/meta')).json());
  const feedOn = Boolean(meta.publicFeed);
  const demoOn = Array.isArray(meta.demo) && meta.demo.length > 0;
  console.log(`     这个站点：全站报告${feedOn ? '开' : '关'}，演示检测${demoOn ? '开' : '关'}`);

  // 外壳：侧边栏里的栏目名互不重复，当前栏目有标记；官方 API 状态条（宽屏在顶栏里）
  const names = await page.$$eval('.sb-nav .sb-label', (els) => els.map((el) => el.textContent.trim()));
  const groups = await page.$$eval('.sb-nav .sb-h', (els) => els.map((el) => el.textContent.trim()));
  const wantNames = feedOn ? 9 : 8;
  must(names.length === wantNames && new Set(names).size === wantNames, `侧边栏栏目（${groups.join(' / ')}）：${names.join(' / ')}`);
  must(groups.join() === '检测,知识库', `侧边栏分 ${groups.length} 组`);
  must(await current('home'), '侧边栏标出了当前栏目');
  must((await page.$('#tab-demo, #demo-form, #d-persona, [data-draw-demo]')) === null && !(await text('#main')).includes('演示体验'), '界面上没有"演示体验"入口');
  must((await page.$('.sb-nav a[data-nav="rank"], .sb-nav a[data-nav="apply"], a[href*="zhongzhuanzhan-paihang"], a[href$="#/apply"]')) === null, '中转站排行和申请收录已经取消：页面上没有它们的入口');
  if (meta.officialStatus) {
    await page.waitForSelector('.os-bar .os-item', { timeout: 15_000 });
    const pills = await page.$$eval('.os-bar .os-item', (els) => els.map((el) => el.textContent.trim()));
    must(pills.length === 3 && (await page.isHidden('.os-strip')), `官方 API 状态（顶栏）：${pills.join(' / ')}`);
  } else {
    must((await page.isHidden('.os-bar')) && (await page.isHidden('.os-strip')), '官方 API 状态已关闭：状态条不显示');
  }
  must(await fits(), '桌面端没有横向溢出');

  // 外观：配色四选一、明暗三选一，选了立即生效、刷新后还在；Esc 关闭弹层
  const attrs = () => page.evaluate(() => [document.documentElement.getAttribute('data-accent'), document.documentElement.getAttribute('data-theme')]);
  must(JSON.stringify(await attrs()) === '[null,null]', '默认是暖橙配色、明暗跟随系统');
  await page.click('[data-look]');
  await page.waitForSelector('#look-pop', { state: 'visible' });
  const pressed = (sel) => page.$$eval(sel, (els) => els.map((el) => `${el.textContent.trim()}${el.getAttribute('aria-pressed') === 'true' ? '✓' : ''}`).join(' / '));
  const accents = await pressed('#look-pop [data-accent-set]');
  const modes = await pressed('#look-pop [data-mode-set]');
  must(accents === '暖橙✓ / 黑白 / 薄荷 / Claude' && modes === '日间 / 夜间 / 跟随系统✓', `外观：配色 ${accents}；明暗 ${modes}`);
  const paint = async () => {
    await page.waitForTimeout(250);
    return JSON.stringify(await page.evaluate(() => ['body', '.top-cta', '.sb'].map((q) => getComputedStyle(document.querySelector(q)).backgroundColor)));
  };
  const looks = new Set([await paint()]);
  for (const accent of ['mono', 'mint', 'claude']) {
    await page.click(`#look-pop [data-accent-set="${accent}"]`);
    looks.add(await paint());
  }
  must(looks.size === 4 && (await attrs())[0] === 'claude' && (await pressed('#look-pop [data-accent-set]')).endsWith('Claude✓'), `四种配色的页面、按钮和侧边栏颜色各不相同（${looks.size} 种）`);
  await page.click('#look-pop [data-mode-set="dark"]');
  must((await attrs())[1] === 'dark' && !looks.has(await paint()), '切到夜间');
  await page.reload();
  await page.waitForSelector('#audit-form');
  must(JSON.stringify(await attrs()) === '["claude","dark"]', '刷新后配色和明暗还在');
  await page.click('[data-look]');
  await page.click('#look-pop [data-accent-set="orange"]');
  await page.click('#look-pop [data-mode-set="auto"]');
  await page.keyboard.press('Escape');
  must((await page.isHidden('#look-pop')) && JSON.stringify(await attrs()) === '[null,null]' && (await page.getAttribute('[data-look]', 'aria-expanded')) === 'false', '换回默认；按 Esc 关闭弹层');

  // 侧边栏：今日 / 累计检测次数；开着全站报告时还有最近公开的检测 —— 只有模型、得分和时间，没有接口地址
  await page.waitForSelector('[data-stats]:not([hidden])', { timeout: 10_000 });
  const counts = await page.$$eval('[data-stat]', (els) => els.map((el) => `${el.nextElementSibling.textContent.trim()} ${el.textContent.trim()}`));
  must(counts.length === 2, `侧边栏的检测次数：${counts.join('，')}`);
  if (feedOn) {
    await page.waitForSelector('[data-recent]:not([hidden])', { timeout: 10_000 });
    const n = (await page.$$('[data-recent] .sb-feed-list li')).length;
    must(!looksLikeAddress(await text('[data-recent]')), `侧边栏"最近公开的检测"（${n} 条）里没有接口地址`);
  } else {
    must((await page.$('[data-recent]')) === null, '全站报告已关闭：侧边栏没有"最近公开的检测"');
  }

  // 检测表单：不填就提交只会得到提示；"公开本次结果"默认勾选，只选部分维度时置灰
  await page.click('#audit-form #submit');
  must((await page.isVisible('#form-error')) && /接口地址/.test(await text('#form-error')), `空表单不会发起检测：${await text('#form-error')}`);
  const pub = '#audit-form input[name="publish"]';
  if (feedOn) {
    must((await page.isChecked(pub)) && !(await page.isDisabled(pub)) && /不含接口地址/.test(await text('#audit-form label.publish')), '"公开本次结果（不含接口地址）"默认勾选');
    await page.click('#audit-form details.adv > summary');
    await page.uncheck('#audit-form input[name="groups"][value="stability"]');
    must((await page.isDisabled(pub)) && (await page.isVisible('#publish-note')), '只选部分维度时，"公开本次结果"置灰并说明原因');
    await page.check('#audit-form input[name="groups"][value="stability"]');
    must(!(await page.isDisabled(pub)) && (await page.isHidden('#publish-note')), '维度全选后恢复');
    await page.click('#audit-form details.adv > summary');
  } else {
    must((await page.$(pub)) === null, '全站报告已关闭：表单上没有"公开本次结果"');
  }

  if (feedOn) {
    const feed = await page.evaluate(async () => (await fetch('api/public/reports?size=20')).json());
    must(feed.reports.every((r) => !('host' in r) && !('baseUrl' in r) && !('ownerHash' in r)), '全站报告的接口不返回任何接口地址');
    // 首页的"最近公开的检测"预告：有公开的报告才出现
    if (feed.total) {
      await page.waitForSelector('#view .board-sec .pr-row');
      must(!looksLikeAddress(await text('#view .board-sec .pr-list')), `首页预告了最近公开的 ${(await page.$$('#view .board-sec .pr-row')).length} 份报告，没有接口地址`);
    }

    // 全站报告：列表、搜索、按检测 ID 查看
    await page.click('.sb-nav a[data-nav="reports"]');
    await page.waitForURL(/#\/reports$/);
    await page.waitForSelector('#view #pr-go');
    await page.waitForSelector('#view #pr-list .pr-row, #view .empty');
    must((await current('reports')) && (await text('#top-title')) === '全站报告', '"全站报告"页');
    await page.fill('#pr-go input[name="ref"]', 'not-an-id');
    await page.click('#pr-go button[type="submit"]');
    must((await page.isVisible('#pr-go-err')) && /#\/reports$/.test(page.url()), `按检测 ID 查看：填错了只提示，不跳转（${await text('#pr-go-err')}）`);
    if (feed.total) {
      const rows = (await page.$$('#pr-list .pr-row')).length;
      must(rows === Math.min(feed.total, 20), `全站报告列出了 ${rows} / ${feed.total} 份公开报告`);
      must(!looksLikeAddress(await text('#pr-list')), '列表里没有接口地址、域名或 IP');
      await page.fill('#pr-filter input[name="q"]', 'zzz-no-such-model');
      await page.waitForSelector('#pr-list .empty');
      await page.fill('#pr-filter input[name="q"]', '');
      await page.waitForSelector('#pr-list .pr-row');
      must(true, '全站报告可以按模型名搜索');
      must(await fits(), '全站报告没有横向溢出');

      // 粘贴整条报告链接，打开别人的报告：看不到接口地址，没有公开、删除按钮；可以分享、下载
      const id = feed.reports[0].id;
      await page.fill('#pr-go input[name="ref"]', `${BASE}#/r/${id}`);
      await page.click('#pr-go button[type="submit"]');
      await page.waitForURL(new RegExp(`#/r/${id}$`));
      await page.waitForSelector('article.report');
      must((await current('reports')) && (await page.$('.rp-hidden')) !== null && /分享版/.test(await text('#toolbar-note')), `别人的报告：接口地址显示为"${await text('.rp-hidden')}"`);
      must((await page.$('button[data-act="publish"], button[data-act="delete"], [data-redact]')) === null, '别人的报告没有公开、删除按钮');
      const doc = await page.evaluate(async (rid) => (await fetch(`api/reports/${rid}`)).json(), id);
      must(doc.owner === false && doc.report.redacted === true && !doc.report.target.host && !doc.report.target.baseUrl && !doc.report.gateway?.remote, '报告接口给别人的是隐藏了地址的版本');
      await checkShare(id);
      const md = await downloadAs('md');
      must(/^xingchen-.*\.md$/.test(md.name) && md.body.includes('仅检测者可见'), `别人下载到的也是隐藏了地址的版本：${md.name}`);
      must(await page.isVisible('button[data-act="print"]'), '有"打印 / PDF"');
      must(await fits(), '报告页没有横向溢出');
    } else {
      must(await page.isVisible('#view .empty'), '还没有公开的检测报告：显示空状态和"开始检测"');
    }

    // 管理页：不在导航里；没有口令时只有登录框（这里不输入口令）
    await page.goto(`${BASE}#/admin`);
    await page.waitForSelector('#adm-login');
    must((await page.$$('.sb-nav a[aria-current="page"]')).length === 0 && (await text('#top-title')) === '公开报告管理', '管理页不在导航里，没有口令时只显示登录框');
  } else {
    must((await page.$('.sb-nav a[data-nav="reports"]')) === null, '全站报告已关闭：侧边栏里没有"全站报告"');
  }

  // 以前的中转站排行页：收藏夹里的旧链接转到全站报告
  await page.goto(`${BASE}zhongzhuanzhan-paihang`);
  await page.waitForURL(/#\/reports$/);
  await page.waitForSelector('#view #pr-go');
  must(new URL(page.url()).pathname === basePath, '旧的排行页地址转到全站报告');
  must(posted.length === 0 && ![...seen].some((p) => p.includes('/api/admin/')), '到这里为止没有提交过任何东西，也没有请求过管理接口');

  // 文档页
  await page.goto(`${BASE}#/docs`);
  await page.waitForSelector('.docs table');
  const rows = (await page.$$('.docs table tbody tr')).length;
  must(rows >= 60, `文档页列出了全部检测项和实验项（${rows} 行）`);

  // 专题页：服务端直出，不加载应用脚本；"立即检测"回到首页的表单
  await page.goto(`${BASE}moxing-jiance`);
  must(new URL(page.url()).pathname === `${basePath}moxing-jiance` && (await page.$$('h1')).length === 1, `专题页：${await page.title()}`);
  await page.click('.doc-hero a.btn');
  await page.waitForSelector('#audit-form');
  must(new URL(page.url()).pathname === basePath && (await page.isVisible('.hero')), '专题页的"立即检测"回到首页');

  // 绘图对比页：示例画作
  await page.goto(`${BASE}#/draw`);
  await page.waitForSelector('#view [data-draw-form]');
  must(await current('draw'), '"绘图对比"页');
  const samples = await decodeAll('#view .showcase .easel-img img');
  must(samples.n === 2 && samples.ok === 2, `示例画作能解码：${samples.ok}/${samples.n}`);

  if (demoOn) {
    // 演示检测：假识图的站，快速体检
    await page.goto(BASE);
    await page.waitForSelector('#audit-form');
    await launchDemo({ demo: 'fake-vision', model: 'claude-opus-5-5', suite: 'quick' }, { host: '演示（fake-vision）', model: 'claude-opus-5-5', suite: 'quick' });
    await page.waitForURL(/#\/r\//, { timeout: 90_000 });
    await page.waitForSelector('article.report');
    must(new URL(page.url()).pathname === basePath, `检测完成后仍在 ${basePath} 下`);
    must(!(await page.isVisible('.hero')) && !(await page.isVisible('.lp-more')), '报告页不显示首页的介绍区块');
    must((await current('mine')) && (await text('#top-title')) === '检测报告', '报告页归在"我的报告"栏目下');
    const verdict = await text('.verdict-label');
    must(verdict.includes('高风险'), `假识图的站被判为：${verdict}（${await text('.score-num')} 分）`);
    must((await page.$('button[data-act="publish"]')) === null && (await page.$('[data-redact]')) === null, '演示报告不能公开，也没有"隐藏接口地址"的选项');
    const demoId = page.url().split('#/r/')[1];

    await page.click('button[data-act=expand]');
    const imgs = await decodeAll('.shot-img img');
    must(imgs.n > 0 && imgs.ok === imgs.n, `报告里的图片 / 动图全部能解码：${imgs.ok}/${imgs.n}`);

    // 分享与下载：下载请求必须在站点路径之下
    await checkShare(demoId);
    const page1 = await downloadAs('html');
    must(/^xingchen-demo-.*\.html$/.test(page1.name) && /^<!doctype html>/i.test(page1.body), `下载 HTML：${page1.name}`);
    const json = await downloadAs('json');
    must(/^xingchen-demo-.*\.json$/.test(json.name) && JSON.parse(json.body).id === demoId, `下载 JSON：${json.name}`);
    must(seen.has(`${basePath}api/reports/<id>/export`), '下载地址在站点路径之下');

    // "我的报告"
    await page.goto(`${BASE}#/mine`);
    await page.waitForSelector('#view a[href^="#/r/"]');
    must(true, '"我的报告"里有刚才那份');
    const link = await page.getAttribute('#view a[href^="#/r/"]', 'href');

    // 深链接：直接打开报告地址并刷新
    await page.goto(BASE + link);
    await page.waitForSelector('article.report'); // 等它加载完再刷新，否则刷新会掐断还在路上的请求
    await page.reload();
    await page.waitForSelector('article.report');
    must(true, '报告链接刷新后仍能打开');
    await removeReport();
    must((await page.$$('#view a[href^="#/r/"]')).length === 0, '删除后"我的报告"里已经没有它');

    // 渠道判定与推理表现：上游是 Claude Code 订阅号池（ccmax）的站，标准检测
    await launchDemo({ demo: 'ccmax', model: 'claude-opus-5-5', suite: 'standard' }, { host: '演示（ccmax）', model: 'claude-opus-5-5', suite: 'standard' });
    await page.waitForURL(/#\/r\//, { timeout: 240_000 });
    await page.waitForSelector('article.report #sec-channel');
    must(/Claude 渠道/.test(await text('#sec-channel .chan-kind')) && /ccmax/.test(await text('#sec-channel .chan-label')), `渠道判定：${await text('#sec-channel .chan-label')}（${await text('#sec-channel .chan-conf')}）`);
    const cells = await page.$$eval('#sec-channel .chan-cell', (els) => els.map((el) => `${el.querySelector('dt').textContent.trim()}=${el.querySelector('.chan-val').textContent.replace(/[✓!✕?]/g, '').trim()}`));
    must(cells.length >= 4 && cells.includes('ccmax=是'), `渠道判定的几项指标：${cells.join('，')}`);
    must((await page.$$('#sec-channel .chan-ev li')).length >= 3, '渠道判定列出了每一条依据');
    const quiz = await page.$$eval('#sec-quiz .quiz-row', (els) => els.map((el) => `${el.querySelector('.quiz-n').textContent.trim()} ${el.querySelector('.quiz-score').textContent.replace(/[✓!✕?]/g, '').trim()}`));
    const domains = await page.$$eval('#sec-quiz .quiz-domain', (els) => els.map((el) => el.textContent.trim()));
    must(quiz.length === 10 && new Set(domains).size === 10, `推理表现：十个领域各一题，逐题给分（${quiz.join('；')}）`);
    must(await fits(), '带渠道判定和推理表现的报告没有横向溢出');
    await removeReport();

    // 绘图对比：演示里的降级站对模拟的官方接口，两边各画一幅插画和一段循环动画
    await launchDemo({ demo: 'downgrade', suite: 'draw', draw: ['static', 'motion'] }, { host: '演示（downgrade）', model: 'claude-opus-5-5', suite: 'draw' });
    await page.waitForURL(/#\/r\//, { timeout: 90_000 });
    await page.waitForSelector('article.report-draw .ratio');
    const art = await decodeAll('.report-draw .easel-img img');
    must(art.n === 4 && art.ok === 4, `两边的画作都以图片显示：${art.ok}/${art.n}`);
    must((await text('.verdict-label')).includes('存在疑点'), `降级站的画作被判为：${await text('.verdict-label')}（相对官方 ${await text('.score-num')}）`);
    const charts = [(await page.$$('.report-draw .ratio')).length, (await page.$$('.report-draw .ratio-bar')).length];
    must(charts[0] === 2 && charts[1] >= 8, `每幅画都有"相对官方的比例"图（${charts[0]} 张图，共 ${charts[1]} 行）`);
    // 画是模型写的代码：必须只当图片用。页面里不能出现它的任何元素，图片响应带着沙箱 CSP
    must((await page.$$('.report-draw .easel-img svg, .report-draw .easel-img script')).length === 0, '画作没有被内联进页面');
    const artHeaders = await page.evaluate(async () => {
      const r = await fetch(document.querySelector('.report-draw .easel-img img').src);
      return [r.headers.get('content-type'), r.headers.get('content-security-policy')];
    });
    must(/^image\/svg\+xml/.test(artHeaders[0]) && /sandbox/.test(artHeaders[1] ?? ''), `画作接口：${artHeaders[0]}，带沙箱 CSP`);
    // 循环动画真的在动、静态插画不动：隔一会儿各截两次图比较
    const frames = async (i) => {
      const el = (await page.$$('.report-draw .easel-control .easel-img'))[i];
      await el.scrollIntoViewIfNeeded();
      const a = await el.screenshot();
      await page.waitForTimeout(700);
      return a.equals(await el.screenshot());
    };
    must((await frames(0)) === true, '静态插画两次截图一致');
    must((await frames(1)) === false, '循环动画两次截图不同（动画在播放）');
    must((await page.$('button[data-act="publish"]')) === null, '绘图对比的报告没有"公开结果"');
    const drawn = await downloadAs('html');
    must(/^xingchen-.*\.html$/.test(drawn.name), `绘图报告可以下载：${drawn.name}`);
  } else {
    console.log('skip 这个站点没有开演示检测（DEMO=1）：跳过报告流程，不在站点上产生任何报告');
  }

  // 手机端：导航只有侧边栏这一处（收成抽屉，从顶栏的菜单按钮打开），屏幕底部没有任何固定的栏；页面不比屏幕宽
  const far = feedOn ? 'reports' : 'verify';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const pinned = await page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.position === 'fixed' && cs.display !== 'none' && cs.visibility !== 'hidden' && r.height > 0 && r.height < 240 && r.top > window.innerHeight / 2;
  }).length);
  must((await page.$('.tabbar')) === null && pinned === 0, '手机端没有底部标签栏：屏幕底部没有固定的栏');
  must(await fits(), `手机端的${demoOn ? '报告' : '绘图对比'}页没有横向溢出`);
  must(!(await page.isVisible('.sb-nav')), '手机端默认收起侧边栏');
  await page.click('.top-menu');
  await page.waitForSelector(`.sb-nav a[data-nav="${far}"]`, { state: 'visible' });
  await page.waitForTimeout(400);
  const drawer = await page.$eval('.sb', (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height), vh: window.innerHeight, vw: window.innerWidth }; });
  must(drawer.left === 0 && drawer.h === drawer.vh && drawer.w < drawer.vw, `抽屉菜单从左侧滑出、占满整屏高度（${drawer.w}×${drawer.h}）`);
  const room = await page.$eval('.sb-nav', (el) => ({ need: el.scrollHeight, have: el.clientHeight, n: el.querySelectorAll('a').length }));
  must(room.need <= room.have && room.n === wantNames, `抽屉里 ${room.n} 个栏目不用滚动就能看全`);
  await page.click(`.sb-nav a[data-nav="${far}"]`);
  await page.waitForURL(new RegExp(`#/${far}$`));
  await page.waitForTimeout(400);
  must(!(await page.isVisible('.sb-nav')) && (await fits()), '点栏目后抽屉自动收起');
  // 手机端的"外观"：顶栏上只剩图标，弹层整个在屏幕里
  await page.click('[data-look]');
  await page.waitForSelector('#look-pop', { state: 'visible' });
  const pop = await page.$eval('#look-pop', (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, vw: innerWidth, vh: innerHeight }; });
  must(pop.l >= 0 && pop.r <= pop.vw && pop.t >= 0 && pop.b <= pop.vh && (await page.isHidden('.look-label')), `手机端的"外观"弹层完整显示在屏幕里（${Math.round(pop.r - pop.l)}×${Math.round(pop.b - pop.t)}）`);
  await page.keyboard.press('Escape');
  must(await page.isHidden('#look-pop'), '按 Esc 关闭');
  await page.click('.top-menu');
  await page.waitForSelector('.sb-nav a[data-nav="home"]', { state: 'visible' });
  await page.click('.sb-nav a[data-nav="home"]');
  await page.waitForSelector('#audit-form', { state: 'visible' });
  await page.waitForTimeout(400);
  must((await fits()) && (await current('home')), '手机端首页没有横向溢出');
  // 平板宽度：侧边栏收成图标栏，图标下面仍然带着栏目名
  await page.setViewportSize({ width: 900, height: 900 });
  await page.waitForTimeout(400);
  const rail = await page.$eval('.sb', (el) => Math.round(el.getBoundingClientRect().width));
  must(rail > 60 && rail < 100 && (await page.isVisible('.sb-nav a[data-nav="draw"] .sb-label')) && (await fits()), `平板宽度下侧边栏收成图标栏（${rail}px），栏目名仍然可见`);
  // 常见的笔记本高度：完整侧边栏里的栏目不用滚动就能看全
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.waitForTimeout(400);
  const side = await page.$eval('.sb-nav', (el) => ({ need: el.scrollHeight, have: el.clientHeight }));
  must(side.need <= side.have, `1280×640 的窗口里侧边栏不用滚动（需要 ${side.need}px，有 ${side.have}px）`);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);

  if (demoOn) {
    // 收尾：删掉绘图对比的演示报告
    await page.goto(`${BASE}#/mine`);
    await page.click('#view a[href^="#/r/"]');
    await page.waitForSelector('article.report-draw');
    await removeReport();
    must((await page.$$('#view a[href^="#/r/"]')).length === 0, '检查用的演示报告已全部删除');
  } else {
    must(posted.length === 0, '整个检查没有向站点提交任何数据');
  }
  console.log(`请求过的路径：${[...seen].join(' ')}`);
} catch (e) {
  problems.push(`[异常] ${e.message.split('\n')[0]}`);
} finally {
  await browser.close();
}

if (problems.length) {
  console.log(`发现 ${problems.length} 个问题：\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('浏览器检查全部通过');
