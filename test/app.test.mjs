// 网站服务的端到端测试：静态文件、参数校验、演示任务、导出、验真、权限、限流、密钥不落盘、全站报告、给别人看的报告隐藏接口地址、检测次数、管理员撤下。
//   node --test test/app.test.mjs
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { ReportStore, dayOf } from '../server/store.mjs';
import { config as base } from '../server/config.mjs';
import { assetFingerprint } from '../server/web/http.mjs';

/** 假的官方状态页：测试不访问外网。pages = {openai, claude, gemini} 各自的响应体（或 Error）。 */
function fakeStatus(pages, calls = []) {
  return async (url) => {
    calls.push(String(url));
    const key = /openai/.test(url) ? 'openai' : /claude/.test(url) ? 'claude' : 'gemini';
    const body = pages[key];
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: body === undefined ? 503 : 200, headers: { 'content-type': 'application/json' } });
  };
}
const ALL_GOOD = { openai: { status: { indicator: 'none' } }, claude: { status: { indicator: 'none' } }, gemini: [] };

function boot(overrides = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rl-app-'));
  const app = createApp({ ...base, dataDir: dir, trustProxy: false, allowPrivate: false, demo: true, publicFeed: true, jobsPerHour: 50, perIpActive: 4, maxRunning: 4, statusFetch: fakeStatus(ALL_GOOD), ...overrides });
  return new Promise((resolve) => {
    app.server.listen(0, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${app.server.address().port}`;
      const call = async (p, { method = 'GET', body, headers = {}, rawBody } = {}) => {
        const res = await fetch(origin + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined) });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* 不是 JSON */
        }
        return { status: res.status, headers: res.headers, text, json };
      };
      const finish = async (id) => {
        for (let i = 0; i < 600; i++) {
          const j = (await call(`/api/jobs/${id}`)).json;
          if (j.status !== 'queued' && j.status !== 'running') return j;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('任务超时');
      };
      const stop = async () => {
        await app.close();
        rmSync(dir, { recursive: true, force: true });
      };
      resolve({ app, dir, origin, call, finish, stop });
    });
  });
}

/** 不经过 URL 规范化的原始请求（测路径穿越用）。 */
const rawGet = (origin, rawPath) =>
  new Promise((resolve, reject) => {
    const u = new URL(origin);
    http.get({ host: u.hostname, port: u.port, path: rawPath }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });

describe('网站服务', () => {
  let s;
  before(async () => {
    s = await boot();
  });
  after(() => s.stop());

  it('首页与静态文件带安全响应头', async () => {
    const r = await s.call('/');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    // 页面里不能有内联脚本、内联样式或内联事件（否则会被 CSP 拦掉）
    // （结构化数据 application/ld+json 是数据块，浏览器不会执行，不受 CSP 限制）
    assert.ok(!/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>/.test(r.text));
    assert.ok(!/<style|\sstyle=|\son[a-z]+=/.test(r.text));
    const js = await s.call('/assets/app.mjs');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);
    const again = await s.call('/assets/app.mjs', { headers: { 'if-none-match': js.headers.get('etag') } });
    assert.equal(again.status, 304);
  });

  it('前端的每个模块都能被访问到，且只用相对地址', async () => {
    for (const f of readdirSync(path.join(base.webDir, 'assets'))) {
      const r = await s.call(`/assets/${f}`);
      assert.equal(r.status, 200, f);
      if (/\.(mjs|js|css|html)$/.test(f)) assert.ok(!/(src|href)=["']\/(?!\/)|fetch\(\s*["'`]\//.test(r.text), `${f} 里有以 / 开头的绝对地址，子路径部署会失效`);
    }
    assert.ok(!/(src|href)="\//.test((await s.call('/')).text));
  });

  it('页面引用的样式和脚本带内容指纹：可以长期缓存；旧指纹照样取得到文件但不缓存；不带指纹的老地址照常可用', async () => {
    const home = (await s.call('/')).text;
    const refs = [...home.matchAll(/(?:href|src)="(assets\/v([0-9a-f]{12})\/([\w.-]+))"/g)];
    assert.ok(refs.length >= 11, '首页的样式、脚本、图标都从带指纹的目录引用');
    assert.equal(new Set(refs.map((m) => m[2])).size, 1, '同一个页面只有一个指纹');
    assert.ok(!/(?:href|src)="assets\/(?!v[0-9a-f]{12}\/)/.test(home), '页面里没有不带指纹的资源地址');
    const ver = refs[0][2];
    for (const m of refs) {
      const r = await s.call(`/${m[1]}`);
      assert.equal(r.status, 200, m[1]);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable, no-transform', m[1]);
    }
    // 模块之间用相对地址互相引用，落在同一个指纹目录下，同样可以长期缓存
    const util = await s.call(`/assets/v${ver}/util.mjs`);
    assert.equal(util.status, 200);
    assert.match(util.headers.get('cache-control'), /immutable/);
    // 指纹对不上（部署前打开的旧页面）：给当前的文件，但每次都要向服务器确认
    const stale = await s.call('/assets/v000000000000/tokens.css');
    assert.equal(stale.status, 200);
    assert.equal(stale.headers.get('cache-control'), 'no-cache, no-transform');
    assert.equal(stale.text, (await s.call(`/assets/v${ver}/tokens.css`)).text);
    assert.equal((await s.call('/assets/tokens.css')).headers.get('cache-control'), 'no-cache, no-transform');
    // 指纹目录下同样只取得到前端文件
    for (const p of [`/assets/v${ver}/nope.css`, `/assets/v${ver}/`, `/assets/v${ver}/..%2f..%2fserver%2fconfig.mjs`, `/assets/v${ver}/%2e%2e/%2e%2e/server/config.mjs`, `/assets/v${ver}/../../data/seal.key`]) {
      assert.equal(await rawGet(s.origin, p), 404, p);
    }
  });

  it('内容指纹：任何一个前端文件改了（或多了、少了），指纹就变', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rl-assets-'));
    try {
      writeFileSync(path.join(dir, 'a.css'), 'a{}');
      writeFileSync(path.join(dir, 'b.mjs'), 'export {};');
      const v1 = assetFingerprint(dir);
      assert.match(v1, /^[0-9a-f]{12}$/);
      assert.equal(assetFingerprint(dir), v1, '内容不变，指纹不变');
      writeFileSync(path.join(dir, 'b.mjs'), 'export const x = 1;');
      const v2 = assetFingerprint(dir);
      assert.notEqual(v2, v1);
      writeFileSync(path.join(dir, 'c.css'), '');
      const v3 = assetFingerprint(dir);
      assert.notEqual(v3, v2);
      rmSync(path.join(dir, 'c.css'));
      assert.equal(assetFingerprint(dir), v2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('首页与专题页由服务端直出：标题、关键词、正文、结构化数据都在 HTML 里', async () => {
    const home = (await s.call('/')).text;
    assert.match(home, /<title>星辰模型检测 - 中转站检测｜GPT\/Claude\/DeepSeek\/Kimi 渠道鉴定与官 Key 审计<\/title>/);
    assert.match(home, /<meta name="keywords" content="星辰模型检测,中转站检测,模型检测,中转站掺水检测,/);
    assert.match(home, /<meta name="description" content="[^"]{60,200}">/);
    assert.equal((home.match(/<h1[\s>]/g) ?? []).length, 1, '每个页面只有一个 h1');
    assert.match(home.replace(/<[^>]+>/g, ''), /你的模型，\s*掺水了吗？/);
    for (const text of ['id="audit-form"', '中转站掺水的 8 类常见手法', '9 大维度、63 项检测', '数字指纹归因', '什么是中转站掺水？', '全站报告会公开我检测的中转站地址吗？', '检测报告可以分享和下载吗？', 'GPT 渠道鉴定是怎么判断官方 Key 的？', '单问单答', '本地零信任运行', '更新日志', '开源地址', 'https://github.com/vexisrwa-a11y/relaylens']) assert.ok(home.includes(text), text);
    // 中转站排行和申请收录已经取消：页面上不再有它们的入口
    for (const gone of ['zhongzhuanzhan-paihang', '中转站排行', '申请收录', '#/apply', '#/station']) assert.ok(!home.includes(gone), `首页不应该再出现：${gone}`);
    // 演示体验已经下线：页面上不再有它的任何入口
    for (const gone of ['demo-form', '演示体验', '先看演示', 'data-draw-demo', '最新动态']) assert.ok(!home.includes(gone), `首页不应该再出现：${gone}`);
    // "公开本次结果"在表单正面、默认勾选，写明公开的是什么
    assert.match(home, /<label class="check publish"><input type="checkbox" name="publish" checked>/);
    assert.ok(home.includes('不想公开就取消勾选'));
    const blocks = [...home.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]));
    assert.deepEqual(blocks.map((b) => b['@type']), ['WebSite', 'WebApplication', 'FAQPage']);
    assert.equal(blocks[2].mainEntity.length, 10);
    // 外壳：侧边栏栏目名互不重复、没有底部标签栏；顶栏提供新建检测 / 全站报告 / 接口文档快捷入口
    const nav = home.slice(home.indexOf('<nav class="sb-nav"'), home.indexOf('</nav>', home.indexOf('<nav class="sb-nav"')));
    const labels = [...nav.matchAll(/<span class="sb-label">([^<]+)<\/span>/g)].map((m) => m[1]);
    assert.deepEqual(labels, ['工作台', '全站报告', '我的报告', '绘图对比', '验真中心', '检测指南', '模型鉴真', '掺水手法', '评分标准']);
    assert.equal(new Set(labels).size, labels.length);
    assert.deepEqual([...nav.matchAll(/<p class="sb-h">([^<]+)<\/p>/g)].map((m) => m[1]), ['检测', '知识库']);
    assert.ok(nav.includes('href="./#/reports" data-nav="reports"'));
    // 侧边栏：检测次数和最近公开的检测（由 theme.js 填数据）；顶栏："外观"弹层，配色四选一、明暗三选一
    for (const text of ['data-stats', 'data-stat="today"', 'data-stat="total"', 'data-recent', 'data-look', 'id="look-pop"']) assert.ok(home.includes(text), text);
    assert.deepEqual([...home.matchAll(/data-accent-set="([a-z]+)"/g)].map((m) => m[1]), ['orange', 'mono', 'mint', 'claude']);
    assert.deepEqual([...home.matchAll(/data-mode-set="([a-z]+)"/g)].map((m) => m[1]), ['light', 'dark', 'auto']);
    assert.ok(!home.includes('data-theme-toggle'), '旧的明暗切换按钮已经并进"外观"弹层');
    assert.equal((home.match(/role="tab"/g) ?? []).length, 0, '首页不再用选项卡承载绘图对比；绘图对比只在侧边栏栏目里');
    assert.ok(!home.includes('data-draw-form'), '首页不再嵌入绘图对比表单');
    for (const text of ['data-menu-open', 'data-sb-fold', 'data-os', 'id="ask-panel"', 'id="local-run"', 'data-copy', 'data-top="new"', 'data-top="api"', '绘图对比是怎么回事？']) assert.ok(home.includes(text), text);
    assert.ok(!home.includes('tabbar'), '页面里不应该再有底部标签栏');
    assert.equal((home.match(/<nav /g) ?? []).length, 5, '侧边栏 + 顶栏快捷入口 + 页脚三组链接');
    assert.equal((await s.call('/index.html')).text, home);
    const titles = new Set([home.match(/<title>(.*?)<\/title>/)[1]]);
    for (const slug of ['zhongzhuanzhan-jiance', 'moxing-jiance', 'zhongzhuanzhan-chanshui']) {
      const r = await s.call(`/${slug}`);
      assert.equal(r.status, 200, slug);
      assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
      assert.equal((r.text.match(/<h1[\s>]/g) ?? []).length, 1, slug);
      assert.ok(!/(src|href)="\//.test(r.text), `${slug} 里有以 / 开头的绝对地址`);
      assert.ok(!/<style|\sstyle=|\son[a-z]+=/.test(r.text), `${slug} 里有内联样式或事件`);
      assert.ok(!r.text.includes('app.mjs'), '专题页是纯静态页面，不加载应用脚本');
      titles.add(r.text.match(/<title>(.*?)<\/title>/)[1]);
      for (const b of r.text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)) JSON.parse(b[1]);
    }
    const cl = await s.call('/changelog');
    assert.equal(cl.status, 200, '更新日志页');
    assert.match(cl.text, /<title>更新日志与版本记录 - 星辰模型检测<\/title>/);
    assert.ok(cl.text.includes('v0.4.0') && cl.text.includes('GPT 渠道鉴定') && cl.text.includes('https://github.com/vexisrwa-a11y/relaylens'));
    assert.ok(!cl.text.includes('<script>'), '更新日志页不内联脚本');
    titles.add(cl.text.match(/<title>(.*?)<\/title>/)[1]);
    assert.equal(titles.size, 5, '每个页面的标题各不相同');
    assert.ok((await s.call('/zhongzhuanzhan-chanshui')).text.includes('伪造签名'), '掺水手法清单来自模拟中转站的角色');
    const slash = await fetch(`${s.origin}/moxing-jiance/`, { redirect: 'manual' });
    assert.deepEqual([slash.status, slash.headers.get('location')], [301, '../moxing-jiance']);
    const robots = await s.call('/robots.txt');
    assert.match(robots.headers.get('content-type'), /text\/plain/);
    assert.match(robots.text, /User-agent: \*\nAllow: \/\nDisallow: \/api\//);
    assert.equal((await s.call('/sitemap.xml')).status, 404, '不知道自己的公开地址时不输出 sitemap');
    const etag = (await s.call('/')).headers.get('etag');
    assert.equal((await s.call('/', { headers: { 'if-none-match': etag } })).status, 304);
  });

  it('路径穿越和未知路径一律 404', async () => {
    for (const p of ['/..%2fserver%2fconfig.mjs', '/assets/..%2f..%2fserver/config.mjs', '/%2e%2e/%2e%2e/etc/passwd', '/assets/%00', '/server/config.mjs', '/data/seal.key', '/assets/nope.mjs', '/.env']) {
      assert.equal(await rawGet(s.origin, p), 404, p);
    }
    assert.equal((await s.call('/api/nope')).status, 404);
    assert.equal((await s.call('/', { method: 'POST', body: {} })).status, 405);
  });

  it('路径开头多写了斜杠（GET //、///x）：按普通路径处理，不报内部错误', async () => {
    assert.equal(await rawGet(s.origin, '//'), 200);
    assert.equal(await rawGet(s.origin, '///assets/tokens.css'), 200);
    assert.equal(await rawGet(s.origin, '//healthz'), 200);
    for (const p of ['//..%2fserver%2fconfig.mjs', '//%2e%2e/%2e%2e/etc/passwd', '//data/seal.key']) {
      assert.equal(await rawGet(s.origin, p), 404, p);
    }
  });

  it('浏览器打开不存在的地址：得到带导航的 404 页；脚本和接口调用方仍是 JSON', async () => {
    const asBrowser = { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } };
    const flat = await s.call('/no-such-page', asBrowser);
    assert.equal(flat.status, 404);
    assert.match(flat.headers.get('content-type'), /text\/html/);
    assert.match(flat.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(flat.headers.get('cache-control'), 'no-store, no-transform');
    assert.match(flat.text, /<title>页面不存在 - 星辰模型检测<\/title>/);
    assert.match(flat.text, /<meta name="robots" content="noindex,follow">/);
    assert.ok(!flat.text.includes('rel="canonical"') && !flat.text.includes('app.mjs'));
    assert.match(flat.text, /href="assets\/v[0-9a-f]{12}\/site\.css"/);
    assert.ok(flat.text.includes('href="./#start"') && flat.text.includes('href="moxing-jiance"'));
    // 更深的地址：所有资源和链接都要带上回到根目录的前缀，否则样式和导航全部失效
    const deep = await s.call('/a/b/<img src=x onerror=alert(1)>', asBrowser);
    assert.equal(deep.status, 404);
    assert.match(deep.text, /href="\.\.\/\.\.\/assets\/v[0-9a-f]{12}\/site\.css"/);
    assert.match(deep.text, /src="\.\.\/\.\.\/assets\/v[0-9a-f]{12}\/theme\.js"/);
    assert.ok(deep.text.includes('href="../../#start"') && deep.text.includes('href="../../#/docs"') && deep.text.includes('href="../../moxing-jiance"'));
    assert.ok(!/(src|href)="(?!(?:\.\.\/\.\.\/|#main|https:\/\/))/.test(deep.text), '404 页里有没带前缀的地址');
    assert.ok(!/alert|onerror|%3Cimg/i.test(deep.text), '页面不回显访客请求的路径');
    assert.ok(!/<style|\sstyle=|\son[a-z]+=/.test(deep.text));
    // 不是浏览器导航（没有声明接受 HTML）：保持原来的 JSON
    const plain = await s.call('/no-such-page');
    assert.equal(plain.status, 404);
    assert.match(plain.headers.get('content-type'), /application\/json/);
    assert.equal((await s.call('/assets/nope.css', { headers: { accept: 'text/css,*/*;q=0.1' } })).headers.get('content-type').includes('json'), true);
    // 接口永远是 JSON，哪怕调用方声明接受 HTML
    assert.match((await s.call('/api/nope', asBrowser)).headers.get('content-type'), /application\/json/);
    // 已有页面不受影响
    assert.equal((await s.call('/moxing-jiance', asBrowser)).status, 200);
  });

  it('元信息：63 项检测、3 个套餐、9 个维度', async () => {
    const m = (await s.call('/api/meta')).json;
    assert.deepEqual([m.probes.length, m.suites.length, m.dimensions.length], [63, 3, 9]);
    assert.ok(!('board' in m), '中转站排行已经取消，元信息里不再有它的参数');
    // 绘图对比是实验项：单独列出，不混进 63 项里
    assert.deepEqual(m.labs.map((l) => [l.id, l.probes.map((p) => p.id), l.estimate.probes]), [['draw', ['draw.static', 'draw.motion'], 2]]);
    assert.ok(!m.probes.some((p) => p.group === 'draw'));
    assert.deepEqual(m.draw.metrics.map((x) => x[0]), ['detail', 'shapes', 'pathCommands', 'colors', 'gradients', 'animations']);
    assert.equal(m.draw.sample.pairs.length, 2);
    assert.ok(m.models.length >= 4 && m.models.every((x) => x.id && x.name));
    assert.ok(m.suites.every((x) => x.estimate.requests > 0));
    assert.ok(m.demo.length > 10);
  });

  it('提交参数校验', async () => {
    const post = (body, opt) => s.call('/api/jobs', { method: 'POST', body, ...opt });
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ baseUrl: 'https://api.example.com', apiKey: 'k' })).status, 400);
    const ssrf = await post({ baseUrl: 'http://127.0.0.1:22/v1', apiKey: 'k', model: 'm' });
    assert.equal(ssrf.status, 400);
    assert.match(ssrf.json.error, /已拦截/);
    assert.equal((await post({ baseUrl: 'http://169.254.169.254/v1', apiKey: 'k', model: 'm' })).status, 400);
    assert.equal((await s.call('/api/jobs', { method: 'POST', rawBody: 'baseUrl=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    assert.equal((await s.call('/api/jobs', { method: 'POST', rawBody: '{oops', headers: { 'content-type': 'application/json' } })).status, 400);
    assert.equal((await s.call('/api/jobs', { method: 'POST', rawBody: JSON.stringify({ pad: 'x'.repeat(200_000) }), headers: { 'content-type': 'application/json' } })).status, 413);
    assert.equal((await s.call('/api/jobs/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);
    assert.equal((await s.call('/api/reports/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);
    assert.equal((await s.call('/api/reports/..%2f..%2fseal')).status, 404);
    // 绘图对比：画法只能是 static / motion
    assert.equal((await post({ demo: 'honest', suite: 'draw', draw: ['oil'] })).status, 400);
    assert.equal((await post({ demo: 'honest', suite: 'nope' })).status, 400);
  });

  it('绘图对比（演示）：两边的画作都进报告，以图片形式输出，可导出', async () => {
    const created = await s.call('/api/jobs', { method: 'POST', body: { demo: 'downgrade', suite: 'draw' } });
    assert.equal(created.status, 201);
    const { id } = created.json;
    const job = await s.finish(id);
    assert.deepEqual([job.status, job.total, job.suite], ['done', 2, 'draw']);
    const r = (await s.call(`/api/reports/${id}`)).json.report;
    assert.deepEqual([r.suite, r.verdict.level, r.probes.map((p) => p.status).join()], ['draw', 'caution', 'warn,warn']);
    assert.ok(r.probes.every((p) => p.ratio < 0.4 && p.art && p.control.art));
    assert.deepEqual(Object.keys(r.media).sort(), ['c:draw.motion#art', 'c:draw.static#art', 'draw.motion#art', 'draw.static#art']);
    // 画作接口：SVG 图片，自带沙箱 CSP；没有的画一律 404
    for (const q of ['', '?side=control']) {
      const art = await s.call(`/api/reports/${id}/art/draw.motion${q}`);
      assert.equal(art.status, 200);
      assert.match(art.headers.get('content-type'), /^image\/svg\+xml/);
      assert.match(art.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
      assert.equal(art.headers.get('x-content-type-options'), 'nosniff');
      assert.match(art.text, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      assert.ok(!/<script|\son[a-z]+=|javascript:/i.test(art.text));
    }
    assert.ok((await s.call(`/api/reports/${id}/art/draw.motion?side=control`)).text.length > (await s.call(`/api/reports/${id}/art/draw.motion`)).text.length * 3, '官方的画比降级站的细致得多');
    for (const bad of ['draw.nope', 'vision.ocr', '..%2fseal']) assert.equal((await s.call(`/api/reports/${id}/art/${bad}`)).status, 404, bad);
    // 导出：HTML 里两边的画都以 data: 图片内嵌，没有脚本；Markdown 里有比例表
    const page = (await s.call(`/api/reports/${id}/export?format=html`)).text;
    assert.equal((page.match(/<img src="data:image\/svg\+xml;base64,/g) ?? []).length, 4);
    assert.ok(!/<script/i.test(page) && page.includes('绘图对比报告') && page.includes('相对官方的比例'));
    const md = (await s.call(`/api/reports/${id}/export?format=md`)).text;
    assert.match(md, /^# 绘图对比报告：/);
    assert.match(md, /\| 静态插画 \| ⚠️ 存疑 \| \d+% \|/);
    // 封印照常有效；列表摘要里带着"相对官方的比例"
    assert.equal((await s.call('/api/verify', { method: 'POST', body: r })).json.valid, true);
    const [sum] = (await s.call('/api/reports/lookup', { method: 'POST', body: { ids: [id] } })).json.reports;
    assert.ok(sum.suite === 'draw' && sum.ratio > 0 && sum.ratio < 0.4, `摘要里的比例：${sum.ratio}`);
  });

  it('绘图对比的示例画作：四张 SVG，可缓存', async () => {
    for (const name of ['official-motion', 'official-static', 'relay-motion', 'relay-static']) {
      const r = await s.call(`/api/samples/draw/${name}.svg`);
      assert.equal(r.status, 200, name);
      assert.match(r.headers.get('content-type'), /^image\/svg\+xml/);
      assert.match(r.text, /^<svg /);
      assert.equal((await s.call(`/api/samples/draw/${name}.svg`, { headers: { 'if-none-match': r.headers.get('etag') } })).status, 304);
    }
    assert.equal((await s.call('/api/samples/draw/nope.svg')).status, 404);
  });

  it('演示任务：进度 → 报告 → 导出 → 验真 → 删除', async () => {
    const created = await s.call('/api/jobs', { method: 'POST', body: { demo: 'injector', suite: 'quick' } });
    assert.equal(created.status, 201);
    const { id, token } = created.json;
    assert.match(id, /^[a-f0-9]{24}$/);
    const job = await s.finish(id);
    assert.deepEqual([job.status, job.reportId, job.done, job.total], ['done', id, 25, 25]);
    assert.ok(job.probes.every((p) => p.state === 'done' && p.summary));

    const got = (await s.call(`/api/reports/${id}`)).json;
    const r = got.report;
    assert.equal(got.public, false);
    assert.equal(r.demo.persona, 'injector');
    assert.match(r.target.host, /演示/);
    assert.ok(!JSON.stringify(r).includes('127.0.0.1'), '演示报告里不应出现本机地址');
    assert.equal(r.verdict.level, 'risky');
    assert.equal(r.control.ok, true);
    assert.ok(r.seal.mac);

    assert.equal((await s.call('/api/verify', { method: 'POST', body: r })).json.valid, true);
    assert.equal((await s.call('/api/verify', { method: 'POST', body: { ...r, score: { ...r.score, total: 100 } } })).json.valid, false);

    const htmlExport = await s.call(`/api/reports/${id}/export?format=html`);
    assert.match(htmlExport.headers.get('content-disposition'), /attachment; filename="xingchen-.*\.html"/);
    assert.match(htmlExport.text, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
    assert.ok(!/<script/i.test(htmlExport.text), '导出的 HTML 里不能有脚本');
    // 导出的报告是离线看的证据：必须告诉 CDN 不许改写（否则正文里形似邮箱的文字会被换掉，还会被塞进脚本）
    for (const format of ['html', 'md', 'json']) {
      assert.match((await s.call(`/api/reports/${id}/export?format=${format}`)).headers.get('cache-control'), /no-transform/, `导出 ${format} 缺少 no-transform`);
    }
    assert.match((await s.call(`/api/reports/${id}`)).headers.get('cache-control'), /no-store.*no-transform/);
    assert.ok(htmlExport.text.includes('data:image/gif;base64,'), '导出的 HTML 里应当内嵌动图');
    const md = await s.call(`/api/reports/${id}/export?format=md`);
    assert.ok(md.text.startsWith('# 中转站检测报告'));
    assert.ok(md.text.includes('演示数据'));
    assert.equal(JSON.parse((await s.call(`/api/reports/${id}/export?format=json`)).text).id, id);
    assert.equal((await s.call(`/api/reports/${id}/export?format=exe`)).status, 400);

    const looked = (await s.call('/api/reports/lookup', { method: 'POST', body: { ids: [id, 'b'.repeat(24), '../x'] } })).json.reports;
    assert.equal(looked.length, 1);
    assert.ok(!('ownerHash' in looked[0]));

    const pub = await s.call(`/api/reports/${id}/publish`, { method: 'POST', body: { public: true }, headers: { 'x-owner-token': token } });
    assert.deepEqual([pub.status, pub.json.error], [400, '演示报告不能公开。']);
    assert.equal((await s.call('/api/public/reports')).json.total, 0, '演示报告不进公开列表');
    assert.equal((await s.call(`/api/reports/${id}`, { method: 'DELETE' })).status, 403);
    assert.equal((await s.call(`/api/reports/${id}`, { method: 'DELETE', headers: { 'x-owner-token': 'wrong' } })).status, 403);
    assert.equal((await s.call(`/api/reports/${id}`, { method: 'DELETE', headers: { 'x-owner-token': token } })).status, 200);
    assert.equal((await s.call(`/api/reports/${id}`)).status, 404);
  });

  it('取消：只有发起者能取消，取消后不留报告', async () => {
    const { id, token } = (await s.call('/api/jobs', { method: 'POST', body: { demo: 'honest', suite: 'deep' } })).json;
    assert.equal((await s.call(`/api/jobs/${id}/cancel`, { method: 'POST', headers: { 'x-owner-token': 'nope' } })).status, 403);
    assert.equal((await s.call(`/api/jobs/${id}/cancel`, { method: 'POST', headers: { 'x-owner-token': token } })).status, 200);
    const job = await s.finish(id);
    assert.equal(job.status, 'cancelled');
    assert.equal((await s.call('/api/reports/lookup', { method: 'POST', body: { ids: [id] } })).json.reports.length, 0);
  });
});

describe('官方 API 状态', () => {
  it('汇总三家官方状态页；结果有缓存；某一家查不到时显示未知', async () => {
    const calls = [];
    const s = await boot({ statusFetch: fakeStatus({ openai: { status: { indicator: 'minor' } }, claude: new Error('offline'), gemini: [{ service_name: 'Vertex Gemini API', status_impact: 'SERVICE_OUTAGE' }, { service_name: 'Cloud SQL' }, { service_name: 'Vertex AI', end: '2026-01-01T00:00:00Z' }] }, calls) });
    try {
      const r = await s.call('/api/official-status');
      assert.equal(r.status, 200);
      assert.equal(r.json.enabled, true);
      assert.deepEqual(r.json.items.map((x) => [x.id, x.state, x.text]), [['openai', 'warn', '轻微异常'], ['claude', 'unknown', '未知'], ['gemini', 'bad', '服务中断']]);
      assert.ok(r.json.items.every((x) => x.url.startsWith('https://')));
      assert.ok(Date.parse(r.json.updatedAt) > 0);
      await s.call('/api/official-status');
      assert.equal(calls.length, 3, '五分钟内不重复查询');
      assert.ok(calls.every((u) => /^https:\/\/status\.(openai|claude)\.com\/|^https:\/\/status\.cloud\.google\.com\//.test(u)));
    } finally {
      await s.stop();
    }
  });

  it('可以整个关掉：不发任何请求，页面上的状态条保持隐藏', async () => {
    const calls = [];
    const s = await boot({ officialStatus: false, statusFetch: fakeStatus(ALL_GOOD, calls) });
    try {
      assert.deepEqual((await s.call('/api/official-status')).json, { enabled: false, updatedAt: null, items: [] });
      assert.equal((await s.call('/api/meta')).json.officialStatus, false);
      assert.equal(calls.length, 0);
    } finally {
      await s.stop();
    }
  });
});

describe('密钥与公开列表', () => {
  let s;
  // 第一个测试留下的那份公开的报告（编号、所有者令牌和被测的地址），后面的测试接着用
  let kept = null;
  before(async () => {
    s = await boot({ allowPrivate: true });
  });
  after(() => s.stop());

  it('密钥不落盘、不进报告；公开的结果进全站报告（不带接口地址），撤回后消失', async () => {
    const KEY = 'sk-test-SECRET-9f8e7d6c5b4a3210';
    const mock = await s.app.mock();
    const host = new URL(mock.url('honest')).host;
    const submit = (persona, extra = {}) => s.call('/api/jobs', { method: 'POST', body: { baseUrl: mock.url(persona), apiKey: KEY, model: 'claude-opus-5-5', suite: 'quick', publish: true, ...extra } });
    const created = await submit('honest');
    assert.equal(created.status, 201);
    assert.ok(!created.text.includes(KEY));
    const { id, token } = created.json;
    const job = await s.finish(id);
    assert.equal(job.status, 'done');
    assert.ok(!JSON.stringify(job).includes(KEY));
    // 任务对象里的密钥已清除
    assert.equal(s.app.jobs.get(id).input.apiKey, undefined);
    await s.app.store.flush();
    for (const f of ['index.json', path.join('reports', `${id}.json`)]) assert.ok(!readFileSync(path.join(s.dir, f), 'utf8').includes(KEY), `${f} 里出现了密钥`);
    const doc = await s.call(`/api/reports/${id}`);
    assert.ok(!doc.text.includes(KEY));
    assert.equal(doc.json.public, true);

    // 再测一个掺水的、一个不公开的：同一个地址
    const bad = await submit('injector');
    const hidden = await submit('honest', { publish: false });
    assert.deepEqual([(await s.finish(bad.json.id)).status, (await s.finish(hidden.json.id)).status], ['done', 'done']);
    assert.equal((await s.call(`/api/reports/${hidden.json.id}`)).json.public, false);

    // 全站报告：带报告编号、模型、得分和实测消耗，不带任何地址，也不带所有者信息
    const all = (await s.call('/api/public/reports')).json;
    assert.deepEqual([all.enabled, all.total, all.page, all.pages], [true, 2, 1, 1]);
    assert.deepEqual(all.reports.map((r) => r.id), [bad.json.id, id], '新的在前');
    assert.ok(!JSON.stringify(all).includes(host) && !JSON.stringify(all).includes('127.0.0.1'), '全站报告里出现了被测的地址');
    assert.ok(all.reports.every((r) => !('host' in r) && !('baseUrl' in r) && !('ownerHash' in r) && !('bytes' in r) && !('official' in r)));
    assert.ok(all.reports.every((r) => r.model === 'claude-opus-5-5' && typeof r.total === 'number' && r.tokens > 0));
    // 渠道判定的结论跟着摘要走（这里的模拟站没有开"标准答案"通道，结论本身不在这个测试的范围内）
    assert.ok(all.reports.every((r) => r.channel?.kind === 'claude' && r.channel.label && r.channel.short));
    const TONES = ['ok', 'warn', 'bad', 'muted'];
    const idsOf = (tone) => all.reports.filter((r) => r.tone === tone).map((r) => r.id);
    assert.deepEqual([all.stats.reports, TONES.map((t) => all.stats.tones[t])], [2, TONES.map((t) => idsOf(t).length)]);
    // 检测次数（侧边栏的"今日检测 / 累计检测"）：没公开的也算
    assert.deepEqual([all.stats.today, all.stats.total], [3, 3]);
    assert.ok(!JSON.stringify(all).includes(KEY));
    for (const tone of TONES) assert.deepEqual((await s.call(`/api/public/reports?tone=${tone}`)).json.reports.map((r) => r.id), idsOf(tone), tone);
    assert.equal((await s.call('/api/public/reports?q=claude-opus&size=5')).json.total, 2);
    assert.equal((await s.call('/api/public/reports?q=no-such-model')).json.total, 0);
    // 只能按模型名搜：拿地址搜不出东西（否则就能一个个试出某个地址有没有被测过）
    assert.equal((await s.call(`/api/public/reports?q=${encodeURIComponent('127.0.0.1')}`)).json.total, 0);
    const clamped = (await s.call('/api/public/reports?page=99&size=1')).json;
    assert.deepEqual([clamped.page, clamped.pages, clamped.size, clamped.reports.length], [1, 1, 5, 2], '页码和每页条数越界时收回到合法范围');

    // 中转站排行已经取消：接口不存在；旧的排行页地址转到全站报告
    assert.equal((await s.call('/api/stations')).status, 404);
    assert.equal((await s.call(`/api/stations/${encodeURIComponent(host)}`)).status, 404);
    assert.equal((await s.call('/api/stations/apply', { method: 'POST', body: {} })).status, 404);
    for (const [from, to] of [['/zhongzhuanzhan-paihang', './#/reports'], ['/zhongzhuanzhan-paihang/', '../#/reports']]) {
      const r = await fetch(`${s.origin}${from}`, { redirect: 'manual', headers: { accept: 'text/html' } });
      assert.deepEqual([r.status, r.headers.get('location')], [301, to], from);
    }

    // 只选了一部分维度的检测：总分没法和别的比，勾了公开也不公开，事后也公开不了
    const part = await submit('honest', { groups: ['connect', 'security'] });
    assert.equal((await s.finish(part.json.id)).status, 'done');
    assert.equal((await s.call(`/api/reports/${part.json.id}`)).json.public, false);
    const partPub = await s.call(`/api/reports/${part.json.id}/publish`, { method: 'POST', body: { public: true }, headers: { 'x-owner-token': part.json.token } });
    assert.deepEqual([partPub.status, /只选了一部分维度/.test(partPub.json.error)], [400, true]);
    assert.equal((await s.call('/api/public/reports')).json.total, 2);

    // 撤回公开：从全站报告里消失
    const publish = (rid, tok, on) => s.call(`/api/reports/${rid}/publish`, { method: 'POST', body: { public: on }, headers: tok ? { 'x-owner-token': tok } : {} });
    assert.equal((await publish(bad.json.id, null, false)).status, 403);
    assert.equal((await publish(bad.json.id, 'wrong', false)).status, 403);
    assert.equal((await publish(bad.json.id, bad.json.token, false)).json.public, false);
    assert.deepEqual((await s.call('/api/public/reports')).json.reports.map((r) => r.id), [id]);
    // 状态没变的请求不重写报告文件
    const file = path.join(s.dir, 'reports', `${id}.json`);
    const stamp = `${statSync(file).mtimeMs}:${s.app.store.rev}`;
    for (let i = 0; i < 3; i++) assert.deepEqual([(await publish(id, token, true)).status, `${statSync(file).mtimeMs}:${s.app.store.rev}`], [200, stamp]);
    kept = { id, token, host };
    assert.equal((await s.call('/api/feed')).status, 404, '旧的"最新动态"接口已经下线');
  });

  it('别人打开的报告、进度、导出、查询都不带被测的地址；本人看得到；隐藏了地址的副本照样能验真', async () => {
    const mock = await s.app.mock();
    const host = new URL(mock.url('injector')).host;
    const bare = host.replace(/:\d+$/, '');
    const leaks = (text) => text.includes(host) || text.includes(bare);
    // 对照组填的也是这台模拟站（不是官方接口）：它的地址同样要藏起来
    const created = await s.call('/api/jobs', { method: 'POST', body: { baseUrl: mock.url('injector'), apiKey: 'k1', model: 'claude-opus-5-5', suite: 'quick', publish: true, control: { baseUrl: mock.url('honest'), apiKey: 'k2' } } });
    assert.equal(created.status, 201);
    const { id, token } = created.json;
    const own = { headers: { 'x-owner-token': token } };
    // 进度：别人看不到地址（检测过程中的文字里也可能带着它）
    const progress = await s.call(`/api/jobs/${id}`);
    assert.equal(progress.status, 200);
    assert.ok(!leaks(progress.text), '别人看到的进度里出现了被测的地址');
    assert.equal((await s.finish(id)).status, 'done');
    assert.ok(!leaks((await s.call(`/api/jobs/${id}`)).text));

    // 报告：本人（带所有者令牌）看到完整的；别人（不带或带错令牌）看到的是隐藏了地址、重新封印过的副本
    const mine = (await s.call(`/api/reports/${id}`, own)).json;
    assert.deepEqual([mine.owner, mine.report.target.host, Boolean(mine.report.redacted), mine.report.control.host], [true, host, false, host]);
    for (const headers of [{}, { 'x-owner-token': 'wrong' }]) {
      const theirs = await s.call(`/api/reports/${id}`, { headers });
      assert.equal(theirs.status, 200);
      assert.ok(!leaks(theirs.text), '别人看到的报告里出现了被测的地址');
      const r = theirs.json.report;
      assert.deepEqual([theirs.json.owner, r.redacted, r.target.host, r.target.baseUrl, r.control.host, r.gateway?.remote ?? null], [false, true, '', '', '', null]);
      assert.equal(r.target.model, 'claude-opus-5-5');
      assert.deepEqual([r.score.total, r.verdict.level, r.probes.length], [mine.report.score.total, mine.report.verdict.level, mine.report.probes.length], '结论和分数不变');
      assert.notEqual(r.seal.mac, mine.report.seal.mac, '副本是重新封印的');
      assert.equal((await s.call('/api/verify', { method: 'POST', body: r })).json.valid, true, '隐藏了地址的副本照样能验真');
      assert.equal((await s.call('/api/verify', { method: 'POST', body: { ...r, target: { ...r.target, host: 'other.example' } } })).json.valid, false);
    }

    // 导出：别人下载的三种格式里都没有地址；本人下载的是完整版，也可以要一份隐藏了地址的（redact=1）
    for (const format of ['html', 'md', 'json']) {
      const theirs = await s.call(`/api/reports/${id}/export?format=${format}`);
      assert.equal(theirs.status, 200, format);
      assert.ok(!leaks(theirs.text), `别人下载的 ${format} 里出现了被测的地址`);
      assert.ok(!leaks(theirs.headers.get('content-disposition')), '文件名里出现了被测的地址');
      assert.ok(theirs.text.includes('仅检测者可见') || format === 'json', format);
      assert.ok(leaks((await s.call(`/api/reports/${id}/export?format=${format}`, own)).text), `本人下载的 ${format} 应当是完整版`);
      assert.ok(!leaks((await s.call(`/api/reports/${id}/export?format=${format}&redact=1`, own)).text), `本人要的隐藏版 ${format} 里出现了地址`);
    }
    const exported = JSON.parse((await s.call(`/api/reports/${id}/export?format=json`)).text);
    assert.equal((await s.call('/api/verify', { method: 'POST', body: exported })).json.valid, true);
    assert.ok((await s.call(`/api/reports/${id}/export?format=md`)).text.startsWith('# 中转站检测报告：claude-opus-5-5'), 'Markdown 的标题用模型名');

    // "我的报告"的查询：令牌对得上才返回地址
    const look = (tokens) => s.call('/api/reports/lookup', { method: 'POST', body: { ids: [id], tokens } });
    const theirs = (await look({})).json.reports[0];
    assert.deepEqual([theirs.id, theirs.host, theirs.owner, 'ownerHash' in theirs], [id, null, false, false]);
    assert.deepEqual((await look({ [id]: 'wrong' })).json.reports.map((r) => [r.host, r.owner]), [[null, false]]);
    assert.deepEqual((await look({ [id]: token })).json.reports.map((r) => [r.host, r.owner]), [[host, true]]);
  });

  it('检测次数：累计和今天的（北京时间）；演示不算；删掉报告不减；重启后接着数', async () => {
    const before = s.app.store.countStats();
    const mock = await s.app.mock();
    const { id, token } = (await s.call('/api/jobs', { method: 'POST', body: { baseUrl: mock.url('honest'), apiKey: 'k', model: 'claude-opus-5-5', suite: 'quick' } })).json;
    assert.equal((await s.finish(id)).status, 'done');
    const demo = (await s.call('/api/jobs', { method: 'POST', body: { demo: 'honest', suite: 'quick' } })).json;
    assert.equal((await s.finish(demo.id)).status, 'done');
    const after = s.app.store.countStats();
    assert.deepEqual([after.total - before.total, after.today - before.today], [1, 1], '演示不计数');
    assert.equal((await s.call(`/api/reports/${id}`, { method: 'DELETE', headers: { 'x-owner-token': token } })).status, 200);
    assert.deepEqual(s.app.store.countStats(), after, '删掉报告不减');
    const shown = (await s.call('/api/public/reports')).json.stats;
    assert.deepEqual([shown.today, shown.total], [after.today, after.total]);
    // 写盘之后，重启（新的实例读同一份 counts.json）数字接着用；报告文件在不在都不影响
    await s.app.store.flush();
    const saved = JSON.parse(readFileSync(path.join(s.dir, 'counts.json'), 'utf8'));
    assert.deepEqual([saved.total, saved.today, saved.day], [after.total, after.today, dayOf(Date.now())]);
    assert.equal(statSync(path.join(s.dir, 'counts.json')).mode & 0o077, 0);
    const copy = mkdtempSync(path.join(tmpdir(), 'rl-counts-'));
    try {
      writeFileSync(path.join(copy, 'counts.json'), JSON.stringify(saved));
      const again = new ReportStore({ dir: copy, ttlDays: 30, maxReports: 100 }).init();
      assert.deepEqual(again.countStats(), after);
      // 过了零点（北京时间）：今天的从零开始，累计的不变
      assert.deepEqual(again.countStats(Date.now() + 86400000), { today: 0, total: after.total });
      await again.close();
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it('管理：查看公开中的报告（管理员看得到地址），撤下、解除撤下', async () => {
    const adminKey = readFileSync(path.join(s.dir, 'admin.key'), 'utf8').trim();
    assert.ok(adminKey.length >= 40);
    assert.equal(statSync(path.join(s.dir, 'admin.key')).mode & 0o077, 0);
    const admin = { headers: { 'x-admin-token': adminKey } };
    let wrong = 0;
    assert.equal((await s.call('/api/admin/overview')).status, 403);
    assert.equal((await s.call('/api/admin/overview', { headers: { 'x-admin-token': `${adminKey}x` } })).status, 403);
    wrong += 2;
    const over = (await s.call('/api/admin/overview', admin)).json;
    const row = over.reports.find((r) => r.id === kept.id);
    assert.deepEqual([row.host, row.public, row.locked, row.model], [kept.host, true, false, 'claude-opus-5-5']);
    assert.ok(over.reports.every((r) => r.public || r.locked), '只列公开中和被撤下的');
    assert.ok(typeof over.stats.total === 'number' && typeof over.stats.today === 'number');
    // 旧的收录、下架接口都没有了
    assert.equal((await s.call('/api/admin/hide', { method: 'POST', body: { host: kept.host, hidden: true }, ...admin })).status, 404);
    assert.equal((await s.call('/api/admin/applications/x', { method: 'POST', body: { action: 'approve' }, ...admin })).status, 404);

    // 撤下：从全站报告里拿掉，链接仍然能打开
    const reportId = kept.id;
    assert.equal((await s.call('/api/admin/unpublish', { method: 'POST', body: { id: 'nope' }, ...admin })).status, 404);
    assert.equal((await s.call('/api/admin/unpublish', { method: 'POST', body: { id: reportId } })).status, 403);
    wrong += 1;
    assert.deepEqual((await s.call('/api/admin/unpublish', { method: 'POST', body: { id: reportId }, ...admin })).json, { id: reportId, public: false, locked: true });
    assert.ok(!(await s.call('/api/public/reports')).json.reports.some((r) => r.id === reportId));
    const taken = (await s.call(`/api/reports/${reportId}`)).json;
    assert.deepEqual([taken.public, taken.locked], [false, true]);
    assert.ok((await s.call('/api/admin/overview', admin)).json.reports.some((r) => r.id === reportId && r.locked && !r.public));
    // 管理员撤下的报告，所有者不能自己再公开回去；取消公开（本来就没公开）照常返回
    const owner = (isPublic) => s.call(`/api/reports/${reportId}/publish`, { method: 'POST', body: { public: isPublic }, headers: { 'x-owner-token': kept.token } });
    const again = await owner(true);
    assert.deepEqual([again.status, /已被管理员从公开列表里撤下/.test(again.json.error)], [403, true]);
    assert.equal((await owner(false)).json.public, false);
    // 撤错了可以解除：不会自动重新公开，只是允许所有者再公开
    assert.equal((await s.call('/api/admin/unpublish', { method: 'POST', body: { id: reportId, unlock: true } })).status, 403);
    wrong += 1;
    assert.deepEqual((await s.call('/api/admin/unpublish', { method: 'POST', body: { id: reportId, unlock: true }, ...admin })).json, { id: reportId, public: false, locked: false });
    assert.ok(!(await s.call('/api/public/reports')).json.reports.some((r) => r.id === reportId));
    assert.equal((await owner(true)).json.public, true);
    assert.ok((await s.call('/api/public/reports')).json.reports.some((r) => r.id === reportId));
    // 来回切换公开状态有次数限制（每次都要重写整份报告）；到了上限，状态没变的请求照常返回
    const flips = [];
    for (let i = 0; i < 40 && flips[flips.length - 1] !== 429; i++) flips.push((await owner(i % 2 === 1)).status);
    assert.ok(flips.length > 10 && flips.length <= 31 && flips[flips.length - 1] === 429 && flips.slice(0, -1).every((x) => x === 200), flips.join());
    const now = (await s.call(`/api/reports/${reportId}`)).json.public;
    assert.deepEqual([(await owner(now)).status, (await owner(!now)).status], [200, 429]);
    // 口令连续输错：先是 403，超过次数后是 429；这之后同一个地址连对的口令也不收，一直猜下去没有用
    const tries = [];
    for (let i = 0; i < 12; i++) tries.push((await s.call('/api/admin/overview', { headers: { 'x-admin-token': 'guess' } })).status);
    assert.ok(tries[0] === 403 && tries[11] === 429, tries.join());
    assert.equal(tries.filter((x) => x === 403).length, 10 - wrong, `一小时内一共只有 10 次输错的机会（前面已经用掉 ${wrong} 次）`);
    const locked = await s.call('/api/admin/overview', admin);
    assert.deepEqual([locked.status, /请求太频繁/.test(locked.json.error), Number(locked.headers.get('retry-after')) > 0], [429, true, true]);
  });

  it('模型列表接口', async () => {
    const mock = await s.app.mock();
    const r = (await s.call('/api/models', { method: 'POST', body: { baseUrl: mock.url('honest'), apiKey: 'k' } })).json;
    assert.equal(r.ok, true);
    assert.ok(r.models.includes('claude-opus-5-5'));
  });
});

describe('关闭公开列表（PUBLIC_FEED=0）', () => {
  it('全站报告不存在；勾了公开的检测也只对拿到链接的人可见；侧边栏的检测次数照常有', async () => {
    const s = await boot({ allowPrivate: true, publicFeed: false });
    try {
      const mock = await s.app.mock();
      const { id, token } = (await s.call('/api/jobs', { method: 'POST', body: { baseUrl: mock.url('honest'), apiKey: 'k', model: 'claude-opus-5-5', suite: 'quick', publish: true } })).json;
      assert.equal((await s.finish(id)).status, 'done');
      assert.equal((await s.call(`/api/reports/${id}`)).json.public, false);
      const pub = await s.call(`/api/reports/${id}/publish`, { method: 'POST', body: { public: true }, headers: { 'x-owner-token': token } });
      assert.deepEqual([pub.status, pub.json.error], [403, '这个检测站没有开启公开列表。']);
      const list = (await s.call('/api/public/reports')).json;
      assert.deepEqual([list.enabled, list.reports, list.total], [false, [], 0]);
      assert.deepEqual([list.stats.today, list.stats.total], [1, 1], '检测次数和全站报告开没开无关');
      assert.equal((await s.call('/api/stations')).status, 404);
      const old = await fetch(`${s.origin}/zhongzhuanzhan-paihang`, { redirect: 'manual' });
      assert.deepEqual([old.status, old.headers.get('location')], [301, './#/reports']);
      const home = (await s.call('/')).text;
      for (const gone of ['中转站排行', '全站报告', '申请收录', 'name="publish"', 'zhongzhuanzhan-paihang', 'data-recent']) assert.ok(!home.includes(gone), gone);
      assert.ok(home.includes('data-stats'));
      assert.equal((await s.call('/api/meta')).json.publicFeed, false);
    } finally {
      await s.stop();
    }
  });
});

/** 自带请求头的原始 GET（fetch 不让改 Host）。 */
const rawText = (origin, rawPath, headers) =>
  new Promise((resolve, reject) => {
    const u = new URL(origin);
    http.get({ host: u.hostname, port: u.port, path: rawPath, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    }).on('error', reject);
  });

describe('反向代理之后', () => {
  let s;
  before(async () => {
    s = await boot({ trustProxy: 'proxy', publicUrl: '', perIpActive: 2 });
  });
  after(() => s.stop());

  it('导出报告里指回检测站的地址按访问时的域名和子路径推断，且只接受白名单内的写法', async () => {
    const { id } = (await s.call('/api/jobs', { method: 'POST', body: { demo: 'honest', suite: 'quick' } })).json;
    assert.equal((await s.finish(id)).status, 'done');
    const footer = async (headers) => (await rawText(s.origin, `/api/reports/${id}/export?format=md`, headers)).text.trimEnd().split('\n').pop();
    const via = { host: 'www.example.com', 'x-forwarded-proto': 'https' };
    assert.equal(await footer(via), '—— 星辰模型检测 · https://www.example.com');
    assert.equal(await footer({ ...via, 'x-forwarded-prefix': '/check' }), '—— 星辰模型检测 · https://www.example.com/check');
    assert.equal(await footer({ ...via, host: 'WWW.Example.com:8443', 'x-forwarded-proto': 'http' }), '—— 星辰模型检测 · http://www.example.com:8443');
    for (const bad of [{ 'x-forwarded-prefix': '//evil.example' }, { 'x-forwarded-prefix': '/a"><script>' }, { 'x-forwarded-prefix': '/../x' }, { 'x-forwarded-proto': 'javascript' }, { host: 'evil.example/x?' }, { host: 'a b' }]) {
      assert.equal(await footer({ ...via, ...bad }), '—— 星辰模型检测', JSON.stringify(bad));
    }
    const page = (await rawText(s.origin, `/api/reports/${id}/export?format=html`, { ...via, 'x-forwarded-prefix': '/check' })).text;
    assert.ok(page.includes('<a href="https://www.example.com/check" rel="noopener">'));
    // canonical、sitemap、robots 用的也是同一个地址
    const home = (await rawText(s.origin, '/', { ...via, 'x-forwarded-prefix': '/check' })).text;
    assert.ok(home.includes('<link rel="canonical" href="https://www.example.com/check/">'));
    assert.ok(home.includes('"url":"https://www.example.com/check/"'));
    const topicPage = (await rawText(s.origin, '/moxing-jiance', via)).text;
    assert.ok(topicPage.includes('<link rel="canonical" href="https://www.example.com/moxing-jiance">'));
    const map = (await rawText(s.origin, '/sitemap.xml', via)).text;
    assert.deepEqual([...map.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]), ['https://www.example.com/', 'https://www.example.com/zhongzhuanzhan-jiance', 'https://www.example.com/moxing-jiance', 'https://www.example.com/zhongzhuanzhan-chanshui', 'https://www.example.com/changelog']);
    // 以前的排行页：相对地址转到全站报告，子路径部署也对
    const old = await new Promise((resolve, reject) => {
      const u = new URL(s.origin);
      http.get({ host: u.hostname, port: u.port, path: '/zhongzhuanzhan-paihang', headers: { ...via, 'x-forwarded-prefix': '/check' } }, (res) => {
        res.resume();
        resolve([res.statusCode, res.headers.location]);
      }).on('error', reject);
    });
    assert.deepEqual(old, [301, './#/reports']);
    assert.ok((await rawText(s.origin, '/robots.txt', via)).text.includes('Sitemap: https://www.example.com/sitemap.xml'));
    assert.ok(!(await rawText(s.origin, '/', { ...via, host: 'evil.example/"><x' })).text.includes('evil.example'));
  });

  it('限流按代理写入的真实 IP 计；同一个 /64 里的 IPv6 地址算同一个访客', async () => {
    const submit = (ip) =>
      new Promise((resolve, reject) => {
        const u = new URL(s.origin);
        const body = JSON.stringify({ demo: 'honest', suite: 'deep' });
        const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-real-ip': ip };
        const req = http.request({ host: u.hostname, port: u.port, path: '/api/jobs', method: 'POST', headers }, (res) => {
          let text = '';
          res.on('data', (c) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
        });
        req.on('error', reject);
        req.end(body);
      });
    // 每个访客最多同时 2 个检测：同一个 /64 换后缀不算新访客，另一个 /64、另一个 IPv4 才算
    const jobs = [];
    for (const ip of ['2001:db8:1:2::a', '2001:db8:1:2::b', '2001:db8:1:2:ffff::c', '2001:db8:1:3::a', '203.0.113.7', '203.0.113.7', '203.0.113.7', '203.0.113.8']) jobs.push(await submit(ip));
    assert.deepEqual(jobs.map((j) => j.status), [201, 201, 429, 201, 201, 201, 429, 201]);
    assert.equal(s.app.jobs.activeFor('2001:db8:1:2::/64'), 2);
    for (const j of jobs) if (j.status === 201) await s.call(`/api/jobs/${j.json.id}/cancel`, { method: 'POST', headers: { 'x-owner-token': j.json.token } });
  });
});

describe('限流', () => {
  let s;
  before(async () => {
    s = await boot({ jobsPerHour: 1, perIpActive: 1 });
  });
  after(() => s.stop());

  it('同时进行的检测数和每小时次数都有上限', async () => {
    const demo = () => s.call('/api/jobs', { method: 'POST', body: { demo: 'honest', suite: 'quick' } });
    const a = await demo();
    assert.equal(a.status, 201);
    const busy = await demo();
    assert.equal(busy.status, 429);
    assert.match(busy.json.error, /已经有/);
    await s.finish(a.json.id);
    const b = await demo();
    assert.equal(b.status, 201);
    await s.finish(b.json.id);
    const over = await demo();
    assert.equal(over.status, 429);
    assert.match(over.json.error, /太频繁/);
    assert.ok(Number(over.headers.get('retry-after')) > 0);
  });
});

describe('停机', () => {
  it('有请求挂着也能在几秒内停下来，索引照常写盘', async () => {
    const s = await boot({ allowPrivate: true });
    const { port } = s.app.server.address();
    // 一个只发了一半的请求：服务端一直在等剩下的请求体
    const sock = net.connect(port, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    sock.write('POST /api/verify HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 64\r\n\r\n{"id":');
    sock.on('error', () => {});
    await new Promise((r) => setTimeout(r, 150));
    const t0 = Date.now();
    await s.app.close();
    const took = Date.now() - t0;
    assert.ok(took >= 1500 && took < 5000, `停机用了 ${took}ms：挂着的请求给两秒收尾，然后断开`);
    assert.ok(sock.destroyed || !sock.writable || (await new Promise((r) => (sock.once('close', () => r(true)), setTimeout(() => r(false), 1000)))), '挂着的连接被断开了');
    assert.ok(Array.isArray(JSON.parse(readFileSync(path.join(s.dir, 'index.json'), 'utf8'))), '索引写盘了');
    sock.destroy();
    rmSync(s.dir, { recursive: true, force: true });
  });
});
