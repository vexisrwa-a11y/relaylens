// 公共检测 API（/api/v1）、单问单答（/api/ask）、证书验真（GET /api/verify/:id）与 /api/reports/:id 的 cert 字段的端到端测试。
// 全部用临时数据目录 + 本地 mock 中转站，不访问公网、不碰生产 data/。
//   node --test test/public-api.test.mjs
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { config as base } from '../server/config.mjs';
import { certNoOf, buildCert } from '../server/cert.mjs';
import { sealReport, loadSecret } from '../server/engine/seal.mjs';
import { VERSION } from '../server/engine/defs.mjs';

const KEY = 'sk-api-SECRET-0123456789abcdef';
const ASK_KEY = 'sk-ask-SECRET-fedcba9876543210';

/** 递归读一个目录下所有文件内容（查密钥有没有落盘）。 */
function allText(dir) {
  let out = '';
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out += allText(p);
    else out += readFileSync(p, 'utf8');
  }
  return out;
}

/** 列出 OpenAPI 文档里所有 $ref。 */
function refsOf(v, out = []) {
  if (Array.isArray(v)) v.forEach((x) => refsOf(x, out));
  else if (v && typeof v === 'object') {
    if (typeof v.$ref === 'string') out.push(v.$ref);
    for (const k of Object.keys(v)) if (k !== '$ref') refsOf(v[k], out);
  }
  return out;
}

/** 启动一个检测站（默认：信任反代头，方便按 X-Real-IP 区分访客；内网地址允许，给 mock 中转站用）。 */
function boot({ dir, overrides = {} } = {}) {
  const dataDir = dir ?? mkdtempSync(path.join(tmpdir(), 'rl-pubapi-'));
  const app = createApp({
    ...base,
    dataDir,
    trustProxy: 'proxy',
    allowPrivate: true,
    demo: false,
    publicFeed: true,
    jobsPerHour: 50,
    perIpActive: 4,
    maxRunning: 4,
    publicUrl: 'https://verify.example.test',
    officialStatus: false,
    ...overrides,
  });
  return new Promise((resolve) => {
    app.server.listen(0, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${app.server.address().port}`;
      const call = async (p, { method = 'GET', body, headers = {}, ip = '203.0.113.5', redirect = 'follow', rawBody } = {}) => {
        const res = await fetch(origin + p, {
          method,
          headers: { 'x-real-ip': ip, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
          body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
          redirect,
        });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* 不是 JSON */
        }
        return { status: res.status, headers: res.headers, text, json };
      };
      const waitAudit = async (id, { ip = '203.0.113.5', timeoutMs = 45000 } = {}) => {
        const end = Date.now() + timeoutMs;
        for (;;) {
          const r = await call(`/api/v1/audits/${id}`, { ip });
          if (r.json && r.json.status !== 'queued' && r.json.status !== 'running') return { ...r, json: r.json };
          if (Date.now() > end) throw new Error(`轮询超时：${id}`);
          await new Promise((r2) => setTimeout(r2, 120));
        }
      };
      const stop = async ({ keep = false } = {}) => {
        await app.close();
        if (!keep) rmSync(dataDir, { recursive: true, force: true });
      };
      resolve({ app, dir: dataDir, origin, call, waitAudit, stop });
    });
  });
}

const API_SECTIONS = ['fingerprint', 'injection', 'cache', 'tools', 'web', 'knowledge', 'token_inflation', 'thinking', 'deepseek_official', 'kimi_kvv', 'gpt_official', 'iq', 'vision'];

describe('证书编号与验真链接（纯函数）', () => {
  it('XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>；日期按北京时间；verify_url 指向验真中心', () => {
    assert.equal(certNoOf('0123456789abcdef01234567', '2026-12-17T04:00:00.000Z'), 'XC-20261217-01234567');
    assert.equal(certNoOf('abcdef0123456789abcdef01', '2026-12-16T16:00:00.000Z'), 'XC-20261217-ABCDEF01', 'UTC 16:00 是北京时间次日零点');
    assert.equal(certNoOf('abcdef0123456789abcdef01', '2026-12-16T15:59:59.000Z'), 'XC-20261216-ABCDEF01');
    assert.match(certNoOf('abcdef0123456789abcdef01', 'bad-date'), /^XC-\d{8}-ABCDEF01$/);
    const c = buildCert({ id: '0123456789abcdef01234567', createdAt: '2026-12-17T04:00:00.000Z', sig: 'ab'.repeat(32), siteRoot: 'https://site.example', siteName: '测试站' });
    assert.deepEqual(Object.keys(c).sort(), ['cert_no', 'issued_at', 'issuer', 'sig', 'verify_url']);
    assert.equal(c.cert_no, 'XC-20261217-01234567');
    assert.equal(c.verify_url, `https://site.example/#/verify?id=0123456789abcdef01234567&sig=${'ab'.repeat(32)}`);
    assert.equal(c.issuer, '测试站');
    assert.equal(c.sig, 'ab'.repeat(32));
    // 没有站点根时退化成站内相对地址，不信任访客伪造的 Host
    const rel = buildCert({ id: '0123456789abcdef01234567', createdAt: '2026-12-17T04:00:00.000Z', sig: 'ab'.repeat(32), siteRoot: '', siteName: '测试站' });
    assert.equal(rel.verify_url, `/#/verify?id=0123456789abcdef01234567&sig=${'ab'.repeat(32)}`);
    assert.equal(buildCert({ id: 'x', createdAt: '2026-12-17T04:00:00.000Z', sig: '', siteRoot: 'javascript:alert(1)', siteName: 's' }).verify_url, '/#/verify?id=x&sig=');
  });
});

describe('公共检测 API', () => {
  let s;
  // 第一个检测（显式 sections 映射 + 专项过滤）与第二个（省略 sections 的全量检测）
  let auditA = null;
  let auditB = null;

  before(async () => {
    s = await boot();
  });
  after(async () => {
    if (s) await s.stop();
  });

  it('OpenAPI 3.1 可达且结构合法；服务信息、/docs 跳转对齐', async () => {
    const oa = await s.call('/api/v1/openapi.json');
    assert.equal(oa.status, 200);
    assert.match(oa.headers.get('content-type'), /application\/json/);
    const spec = oa.json;
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.info && spec.info.title && spec.info.version, 'info 完整');
    assert.ok(Array.isArray(spec.servers) && spec.servers.length >= 1);
    for (const p of ['/api/v1', '/api/v1/openapi.json', '/api/v1/audits', '/api/v1/audits/{id}', '/api/ask', '/api/verify/{id}', '/api/verify', '/api/reports/{id}']) {
      assert.ok(spec.paths[p], `缺少路径 ${p}`);
    }
    // 每个操作都要有 operationId、摘要与响应；$ref 必须都能在 components.schemas 里找到
    const opIds = new Set();
    for (const [p, item] of Object.entries(spec.paths)) {
      for (const m of ['get', 'post', 'put', 'delete']) {
        const op = item[m];
        if (!op) continue;
        assert.equal(typeof op.operationId, 'string', `${m} ${p} 缺 operationId`);
        assert.ok(!opIds.has(op.operationId), `operationId 重复：${op.operationId}`);
        opIds.add(op.operationId);
        assert.equal(typeof op.summary, 'string', `${m} ${p} 缺 summary`);
        assert.ok(op.responses && Object.keys(op.responses).length > 0, `${m} ${p} 缺 responses`);
        for (const [code, resp] of Object.entries(op.responses)) {
          assert.match(code, /^(\d{3}|default)$/, `${m} ${p} 响应码非法：${code}`);
          assert.equal(typeof resp.description, 'string', `${m} ${p} ${code} 缺 description`);
          const media = resp.content && resp.content['application/json'];
          if (media) assert.ok(media.schema, `${m} ${p} ${code} 缺 schema`);
        }
        for (const param of op.parameters ?? []) {
          assert.ok(param.name && ['path', 'query', 'header', 'cookie'].includes(param.in), `${m} ${p} 参数不合法：${JSON.stringify(param)}`);
          assert.ok(param.schema, `${m} ${p} 参数 ${param.name} 缺 schema`);
          if (param.in === 'path') assert.equal(param.required, true, `${m} ${p} 路径参数 ${param.name} 必须 required`);
        }
        if (op.requestBody) assert.ok(op.requestBody.content['application/json'].schema, `${m} ${p} 请求体缺 JSON schema`);
      }
    }
    assert.equal(opIds.size, 8, '八个接口操作都在规范里');
    assert.ok(!JSON.stringify(spec).includes('"nullable"'), 'OpenAPI 3.1 不应使用 nullable');
    const refs = refsOf(spec);
    assert.ok(refs.length >= 10, `文档里应当有 schema 引用，实际 ${refs.length}`);
    for (const ref of refs) {
      assert.match(ref, /^#\/components\/schemas\//, `只允许内部 schema 引用：${ref}`);
      const name = ref.split('/').pop();
      assert.ok(spec.components.schemas[name], `$ref 指向不存在的 schema：${ref}`);
    }
    // 关键接口的契约：请求体 / 参数 / 响应码
    const createOp = spec.paths['/api/v1/audits'].post;
    assert.deepEqual(createOp.requestBody.content['application/json'].schema.$ref, '#/components/schemas/AuditRequest');
    const ar = spec.components.schemas.AuditRequest;
    assert.deepEqual([...ar.required].sort(), ['api_key', 'base_url', 'model']);
    assert.ok(ar.properties.sections.oneOf, 'sections 用 oneOf 表达 all 或数组');
    assert.ok(ar.properties.preset.enum.includes('fast') && ar.properties.preset.enum.includes('deep'));
    assert.ok(createOp.responses['202'] && createOp.responses['400'] && createOp.responses['429'] && createOp.responses['503']);
    assert.equal(spec.paths['/api/v1/audits/{id}'].get.parameters[0].name, 'id');
    assert.ok(spec.paths['/api/v1/audits/{id}'].get.responses['200'] && spec.paths['/api/v1/audits/{id}'].get.responses['410']);
    assert.ok(spec.paths['/api/ask'].post.responses['200'] && spec.paths['/api/ask'].post.responses['502']);
    const verifyOp = spec.paths['/api/verify/{id}'].get;
    assert.deepEqual(verifyOp.parameters.map((x) => x.name).sort(), ['id', 'sig']);
    assert.ok(verifyOp.responses['200'] && verifyOp.responses['404'] && verifyOp.responses['410']);
    // 服务信息
    const meta = await s.call('/api/v1');
    assert.equal(meta.status, 200);
    assert.equal(meta.json.name, base.siteName);
    assert.equal(meta.json.version, 'v1');
    assert.equal(meta.json.engine, VERSION);
    assert.deepEqual(meta.json.sections, API_SECTIONS);
    assert.deepEqual(meta.json.presets, ['fast', 'standard', 'deep']);
    assert.deepEqual([meta.json.docs, meta.json.openapi, meta.json.retention, meta.json.public_feed, meta.json.history, meta.json.source], ['/docs', '/api/v1/openapi.json', '30d', true, false, 'api']);
    assert.deepEqual([meta.json.rate_limit.limit, meta.json.rate_limit.window_seconds, meta.json.rate_limit.scope], [1, 60, 'client_ip']);
    assert.deepEqual([meta.json.ask_rate_limit.limit, meta.json.ask_rate_limit.window_seconds], [10, 60]);
    // /docs 301 → 前端接口文档页（相对地址，子路径部署也对）
    const docs = await s.call('/docs', { redirect: 'manual' });
    assert.deepEqual([docs.status, docs.headers.get('location')], [301, './#/api']);
    const docsSlash = await s.call('/docs/', { redirect: 'manual' });
    assert.deepEqual([docsSlash.status, docsSlash.headers.get('location')], [301, '../#/api']);
    // 接口文档页脚本可访问
    const pageJs = await s.call('/assets/page-api.mjs');
    assert.equal(pageJs.status, 200);
    assert.match(pageJs.text, /export async function apiPage/);
    // 不存在的检测
    assert.equal((await s.call(`/api/v1/audits/${'c'.repeat(24)}`)).status, 404);
    assert.equal((await s.call('/api/v1/audits/not-an-id')).status, 404);
  });

  it('POST /api/v1/audits 参数校验：400 / 415，且校验失败不建任务、不消耗 60 秒配额', async () => {
    const mock = await s.app.mock();
    const ip = '203.0.113.20';
    const good = { base_url: mock.url('honest'), api_key: KEY, model: 'claude-opus-5-5' };
    const post = (body, opt = {}) => s.call('/api/v1/audits', { method: 'POST', body, ip, ...opt });
    const bad = async (body, re, opt) => {
      const r = await post(body, opt);
      assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.status} ${r.text}`);
      assert.match(r.json.error, re);
      assert.ok(!r.text.includes(KEY), '错误信息里不能回显密钥');
      return r;
    };
    await bad({}, /不能为空/);
    await bad({ base_url: mock.url('honest'), api_key: KEY }, /模型名不能为空/);
    await bad({ ...good, model: 'm', sections: ['nope'] }, /未知检测项/);
    await bad({ ...good, sections: 'nope' }, /sections 只能是 all 或检测项数组/);
    await bad({ ...good, sections: [] }, /至少选择一个检测项/);
    await bad({ ...good, sections: ['all', 'fingerprint'] }, /sections 只能是 all 或检测项数组/);
    // 只选了不适用于该模型的专项 → 400
    await bad({ ...good, model: 'gpt-5.5', sections: ['thinking'] }, /都不适用于这个模型/);
    await bad({ ...good, model: 'claude-opus-5-5', sections: ['gpt_official'] }, /都不适用于这个模型/);
    // 协议 / preset / timeout
    await bad({ ...good, protocol: 'ftp' }, /protocol 只能是/);
    await bad({ ...good, preset: 'turbo' }, /preset 只能是/);
    await bad({ ...good, timeout: 5 }, /timeout 应在 10～600 秒之间/);
    await bad({ ...good, timeout: 601 }, /timeout 应在 10～600 秒之间/);
    await bad({ ...good, timeout: 'abc' }, /timeout 应在 10～600 秒之间/);
    // 地址格式（内网防护在下面单独一个 describe 里测）
    await bad({ ...good, base_url: 'ftp://example.com/v1' }, /接口地址/);
    await bad({ ...good, base_url: 'https://user:pass@example.com/v1' }, /接口地址/);
    // 非 JSON / 坏 JSON / 太大
    const form = await s.call('/api/v1/audits', { method: 'POST', rawBody: 'base_url=x', headers: { 'content-type': 'application/x-www-form-urlencoded' }, ip });
    assert.equal(form.status, 415);
    const broken = await s.call('/api/v1/audits', { method: 'POST', rawBody: '{oops', headers: { 'content-type': 'application/json' }, ip });
    assert.equal(broken.status, 400);
    const huge = await s.call('/api/v1/audits', { method: 'POST', body: { ...good, pad: 'x'.repeat(100_000) }, ip });
    assert.equal(huge.status, 413);
    // 以上都不应该建立任务
    assert.equal(s.app.jobs.jobs.size, 0, '校验失败不应创建任务');
    // 合法请求能建立任务（之后被 429 挡回去的并发请求也不会建任务）
    const ok = await post({ ...good, preset: 'fast', sections: ['injection'] });
    assert.equal(ok.status, 202);
    assert.match(ok.json.id, /^[a-f0-9]{24}$/);
    const second = await post({ ...good, preset: 'fast', sections: ['injection'] });
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get('retry-after')) > 0);
    assert.match(second.json.error, /每 60 秒只能提交 1 次/);
    // 等这次小检测跑完（只跑 billing 的两个快速项），免得它挂到后面的测试里
    const done = await s.waitAudit(ok.json.id, { ip });
    assert.equal(done.json.status, 'done');
    assert.ok(!done.text.includes(KEY));
  });

  it('POST /api/ask：参数校验、mock 回答、上游失败 502、每 IP 每分钟限流、不落盘不记录密钥', async () => {
    const mock = await s.app.mock();
    const ip = '203.0.113.30';
    const ask = (body, opt = {}) => s.call('/api/ask', { method: 'POST', body, ip, ...opt });
    const good = { base_url: mock.url('honest'), api_key: ASK_KEY, model: 'claude-opus-5-5', prompt: 'Reply with exactly: OK' };
    // 参数校验（不消耗限流配额）
    const bad = async (body, re) => {
      const r = await ask(body);
      assert.equal(r.status, 400, `${JSON.stringify(body)} → ${r.status} ${r.text}`);
      assert.match(r.json.error, re);
      assert.ok(!r.text.includes(ASK_KEY));
    };
    await bad({ ...good, prompt: '' }, /prompt不能为空/);
    await bad({ ...good, prompt: '   ' }, /prompt不能为空/);
    await bad({ ...good, model: '' }, /模型名不能为空/);
    await bad({ ...good, api_key: '' }, /API 密钥不能为空/);
    await bad({ ...good, base_url: 'ftp://example.com/v1' }, /接口地址/);
    await bad({ ...good, effort: 'ultra' }, /effort 只能是/);
    await bad({ ...good, max_tokens: 0 }, /max_tokens/);
    await bad({ ...good, max_tokens: 4096 }, /max_tokens/);
    const form = await s.call('/api/ask', { method: 'POST', rawBody: 'prompt=x', headers: { 'content-type': 'application/x-www-form-urlencoded' }, ip });
    assert.equal(form.status, 415);

    const reportsBefore = s.app.store.index.size;
    // 上游失败（密钥错误）→ 502，响应体 ok=false 且带 error，不回显密钥
    const fail = await ask({ ...good, api_key: 'invalid' });
    assert.equal(fail.status, 502);
    assert.equal(fail.json.ok, false);
    assert.match(fail.json.error, /401|密钥|调用失败/);
    assert.ok(!fail.text.includes(ASK_KEY), '失败响应里不能回显密钥');
    // 合法请求 → 200，拿到 mock 的回答
    const ok = await ask(good);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.json.ok, true);
    assert.ok(typeof ok.json.answer === 'string' && ok.json.answer.length > 0);
    assert.match(ok.json.answer, /OK/i);
    assert.equal(typeof ok.json.thinking, 'string');
    assert.ok(ok.json.usage && typeof ok.json.usage === 'object');
    assert.equal(typeof ok.json.ms, 'number');
    assert.equal(ok.json.protocol, 'anthropic');
    assert.ok(ok.json.model);
    assert.ok(!ok.text.includes(ASK_KEY), '响应里不能出现密钥');
    // 不落盘、不建报告
    assert.equal(s.app.store.index.size, reportsBefore, '单问单答不应写报告');
    assert.ok(!allText(s.dir).includes(ASK_KEY), '单问单答的密钥不应落盘');
    assert.ok(!allText(s.dir).includes('sk-replace-me'));
    // 每 IP 每分钟 10 次：前面已经用掉 2 次（失败 1 + 成功 1），再发 8 次成功，第 11 次 429
    for (let i = 0; i < 8; i++) {
      const r = await ask(good);
      assert.equal(r.status, 200, `第 ${i + 3} 次：${r.text}`);
    }
    const limited = await ask(good);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.match(limited.json.error, /每分钟最多 10 次/);
    assert.ok(!limited.text.includes(ASK_KEY));
    // 别的 IP 不受影响
    const other = await s.call('/api/ask', { method: 'POST', body: good, ip: '203.0.113.31' });
    assert.equal(other.status, 200);
  });

  it('用 mock 中继完成一次公共 API 检测：202 → 轮询到 done，证书 / 验真 / cert 字段齐全，且不公开', async () => {
    const mock = await s.app.mock();
    const ip = '203.0.113.40';
    const mockHost = new URL(mock.url('honest')).host;
    const created = await s.call('/api/v1/audits', {
      method: 'POST',
      ip,
      body: {
        base_url: mock.url('honest'),
        api_key: KEY,
        model: 'claude-opus-5-5',
        preset: 'fast',
        protocol: 'auto',
        timeout: 30,
        // 即使请求体让公开，公共 API 也强制不公开、不进全站报告
        publish: true,
        // 4 个板块 + 1 个现有维度 id + 1 个不适用于 Claude 的专项：验证映射与 skipped
        sections: ['fingerprint', 'injection', 'thinking', 'connect', 'deepseek_official'],
      },
    });
    assert.equal(created.status, 202, created.text);
    const a = created.json;
    assert.match(a.id, /^[a-f0-9]{24}$/);
    assert.equal(a.report_id, a.id);
    assert.equal(a.status, 'queued', '202 里的初始状态是 queued');
    assert.deepEqual(a.sections, ['fingerprint', 'injection', 'thinking', 'connect'], '按映射排序；deepseek_official 被跳过');
    assert.deepEqual(a.skipped.map((x) => x.id), ['deepseek_official']);
    assert.match(a.skipped[0].reason, /只适用于 deepseek-/);
    assert.equal(a.poll_url, `/api/v1/audits/${a.id}`);
    assert.equal(a.report_url, `/#/r/${a.id}`);
    assert.ok(Number.isInteger(a.expires_at));
    const ttl = a.expires_at - Math.floor(Date.now() / 1000);
    assert.ok(ttl > 29 * 86400 && ttl <= 30 * 86400 + 60, `保留 30 天，实际 ${ttl} 秒`);
    // 同一 IP 60 秒内第二次创建 → 429（并发 / 队列上限不算；这里直接是频率）
    const again = await s.call('/api/v1/audits', { method: 'POST', ip, body: { base_url: mock.url('honest'), api_key: KEY, model: 'claude-opus-5-5', preset: 'fast', sections: ['injection'] } });
    assert.equal(again.status, 429);
    assert.match(again.json.error, /每 60 秒只能提交 1 次/);
    assert.ok(Number(again.headers.get('retry-after')) > 0);
    // 轮询到结束
    const got = await s.waitAudit(a.id, { ip });
    assert.equal(got.status, 200);
    const r = got.json;
    assert.equal(r.status, 'done');
    assert.equal(r.id, a.id);
    assert.equal(r.report_id, a.id);
    assert.equal(r.report_url, `/#/r/${a.id}`);
    assert.equal(r.model, 'claude-opus-5-5');
    assert.ok(!Number.isNaN(Date.parse(r.created_at)));
    assert.ok(Number.isInteger(r.expires_at));
    assert.equal(r.error, null);
    // verdict 摘要
    assert.equal(typeof r.verdict, 'object');
    assert.equal(typeof r.verdict.score, 'number');
    assert.equal(r.verdict.total, 100);
    assert.ok(r.verdict.score >= 0 && r.verdict.score <= 100);
    assert.ok(['trusted', 'caution', 'risky', 'unknown', 'failed'].includes(r.verdict.level));
    assert.equal(typeof r.verdict.label, 'string');
    assert.equal(typeof r.verdict.headline, 'string');
    assert.match(String(r.verdict.grade), /^[SABCDF—]$/);
    assert.equal(typeof r.verdict.coverage, 'number');
    assert.ok('channel' in r.verdict);
    assert.ok(r.verdict.channel && typeof r.verdict.channel === 'object' && r.verdict.channel.label, `渠道判定应当在报告里：${JSON.stringify(r.verdict.channel)}`);
    // 证书：编号规则、签章、验真链接
    const cert = r.cert;
    assert.ok(cert && typeof cert === 'object');
    assert.deepEqual(Object.keys(cert).sort(), ['cert_no', 'issued_at', 'issuer', 'sig', 'verify_url']);
    assert.equal(cert.cert_no, certNoOf(a.id, r.created_at));
    assert.equal(cert.cert_no, `XC-${new Date(Date.parse(r.created_at) + 8 * 3600000).toISOString().slice(0, 10).replace(/-/g, '')}-${a.id.slice(0, 8).toUpperCase()}`);
    assert.match(cert.cert_no, /^XC-\d{8}-[0-9A-F]{8}$/);
    assert.equal(cert.issued_at, r.created_at);
    assert.match(cert.sig, /^[a-f0-9]{64}$/);
    assert.equal(cert.issuer, base.siteName);
    assert.equal(cert.verify_url, `https://verify.example.test/#/verify?id=${a.id}&sig=${cert.sig}`);
    // report：隐藏了地址的副本，密钥和本机地址都不出现
    assert.equal(r.report.redacted, true);
    assert.deepEqual([r.report.target.host, r.report.target.baseUrl, r.report.target.model], ['', '', 'claude-opus-5-5']);
    assert.ok(r.report.seal && r.report.seal.mac);
    assert.ok(!got.text.includes(mockHost), '报告副本里不应出现被测网关地址');
    assert.ok(!got.text.includes('127.0.0.1'), '报告副本里不应出现本机地址');
    assert.ok(!got.text.includes(KEY), '响应里不应出现密钥');
    // 探针进度
    assert.ok(Array.isArray(r.probes) && r.probes.length > 0);
    assert.ok(r.probes.every((p) => p.id && typeof p.name === 'string' && p.status));
    assert.ok(r.probes.some((p) => p.id === 'channel.claude'), 'connect 维度应当包含渠道判定');
    // 不公开：全站报告里没有它；落盘 meta 记着 source='api'、public=false
    const pub = await s.call('/api/public/reports');
    assert.equal(pub.json.enabled, true);
    assert.ok(!pub.json.reports.some((x) => x.id === a.id), '公共 API 检测不应进入全站报告');
    assert.equal(pub.json.total, 0);
    const file = JSON.parse(readFileSync(path.join(s.dir, 'reports', `${a.id}.json`), 'utf8'));
    assert.equal(file.meta.source, 'api');
    assert.equal(file.meta.public, false);
    assert.ok(file.report.seal.mac);
    assert.ok(!readFileSync(path.join(s.dir, 'reports', `${a.id}.json`), 'utf8').includes(KEY));
    await s.app.store.flush();
    assert.ok(!readFileSync(path.join(s.dir, 'index.json'), 'utf8').includes(KEY));
    const idx = JSON.parse(readFileSync(path.join(s.dir, 'index.json'), 'utf8')).find((x) => x.id === a.id);
    assert.equal(idx.source, 'api');
    assert.equal(idx.public, false);
    // GET /api/reports/:id 带 cert
    const rep = await s.call(`/api/reports/${a.id}`);
    assert.equal(rep.status, 200);
    assert.deepEqual(rep.json.cert, cert);
    assert.deepEqual([rep.json.owner, rep.json.public, rep.json.locked], [false, false, false]);
    assert.equal(rep.json.report.redacted, true);
    assert.ok(!rep.text.includes(mockHost) && !rep.text.includes(KEY));
    // GET /api/verify/:id：不传 sig、传对的 sig、传错的 sig、查询串写法
    const v0 = await s.call(`/api/verify/${a.id}`);
    assert.equal(v0.status, 200);
    assert.deepEqual([v0.json.valid, v0.json.sig_matches, v0.json.id, v0.json.cert_no, v0.json.sig], [true, null, a.id, cert.cert_no, cert.sig]);
    assert.match(v0.json.reason, /封印有效/);
    assert.deepEqual(v0.json.summary, { model: 'claude-opus-5-5', score: r.verdict.score, label: r.verdict.label, createdAt: r.created_at });
    const v1 = await s.call(`/api/verify/${a.id}?sig=${cert.sig}`);
    assert.deepEqual([v1.status, v1.json.valid, v1.json.sig_matches, v1.json.cert_no], [200, true, true, cert.cert_no]);
    const v2 = await s.call(`/api/verify/${a.id}?sig=deadbeef`);
    assert.deepEqual([v2.status, v2.json.valid, v2.json.sig_matches], [200, false, false]);
    assert.match(v2.json.reason, /签章与报告记录不符/);
    const vq = await s.call(`/api/verify?id=${a.id}&sig=${cert.sig}`);
    assert.deepEqual([vq.status, vq.json.valid, vq.json.sig_matches], [200, true, true]);
    // 不存在的报告 / 非法 ID
    const v404 = await s.call(`/api/verify/${'d'.repeat(24)}`);
    assert.deepEqual([v404.status, v404.json.valid, v404.json.error !== undefined], [404, false, true]);
    const v400 = await s.call('/api/verify/not-an-id');
    assert.deepEqual([v400.status, v400.json.valid], [400, false]);
    assert.deepEqual([(await s.call('/api/verify')).status, (await s.call('/api/verify/')).status], [400, 400]);
    auditA = { id: a.id, cert, report: r, mockHost };
  });

  it('省略 sections 时跑全量检测（全部维度，含渠道）；专项按模型跳过', async () => {
    const mock = await s.app.mock();
    const ip = '203.0.113.41';
    const created = await s.call('/api/v1/audits', { method: 'POST', ip, body: { base_url: mock.url('honest'), api_key: KEY, model: 'claude-opus-5-5', preset: 'fast' } });
    assert.equal(created.status, 202, created.text);
    const a = created.json;
    const expected = API_SECTIONS.filter((x) => !['deepseek_official', 'kimi_kvv', 'gpt_official'].includes(x));
    assert.deepEqual(a.sections, expected, '全量检测的 sections 是适用于 Claude 的板块');
    assert.deepEqual(a.skipped.map((x) => x.id), ['deepseek_official', 'kimi_kvv', 'gpt_official']);
    const got = await s.waitAudit(a.id, { ip });
    assert.equal(got.json.status, 'done');
    const r = got.json;
    // 全量检测跑了全部维度的探针（不只是 13 个板块映射到的 5 个维度）
    const ids = r.probes.map((p) => p.id);
    for (const prefix of ['stream.', 'stab.', 'sec.', 'connect.', 'vision.', 'cap.', 'anim.']) {
      assert.ok(ids.some((id) => id.startsWith(prefix)), `全量检测里应当有 ${prefix}* 的检测项`);
    }
    assert.ok(r.verdict.channel && r.verdict.channel.label, '全量检测应当给出渠道判定');
    assert.ok(r.cert && r.cert.cert_no === certNoOf(a.id, r.created_at));
    const v = await s.call(`/api/verify/${a.id}?sig=${r.cert.sig}`);
    assert.equal(v.json.valid, true);
    assert.equal((await s.call('/api/public/reports')).json.total, 0, '全量公共 API 检测同样不进全站报告');
    auditB = { id: a.id, cert: r.cert, report: r };
  });

  it('上游连不上时检测失败：status=failed、不签发证书、验真 409；失败报告也不公开', async () => {
    const ip = '203.0.113.50';
    const created = await s.call('/api/v1/audits', {
      method: 'POST',
      ip,
      body: { base_url: 'http://127.0.0.1:1/v1', api_key: KEY, model: 'claude-opus-5-5', preset: 'fast', sections: ['injection'] },
    });
    assert.equal(created.status, 202, created.text);
    const got = await s.waitAudit(created.json.id, { ip });
    assert.equal(got.status, 200);
    assert.equal(got.json.status, 'failed');
    assert.equal(got.json.cert, null, '没跑完 / 失败的报告不签发证书');
    assert.deepEqual([got.json.verdict.score, got.json.verdict.total, got.json.verdict.level], [null, 100, 'failed']);
    assert.ok(got.json.report && got.json.report.redacted === true, '失败报告也带隐藏地址的副本');
    assert.match(String(got.json.error), /连不上|失败|协议/);
    assert.ok(!got.text.includes(KEY));
    // 验真：报告存在但没签发证书 → 409
    const v = await s.call(`/api/verify/${created.json.id}`);
    assert.deepEqual([v.status, v.json.valid], [409, false]);
    assert.match(v.json.reason, /尚未完成|未签发/);
    // 失败的检测不公开
    assert.equal((await s.call('/api/public/reports')).json.total, 0);
  });

  it('内存任务清理后仍能查询；非公共 API 来源 404；已存报告（含网页端）可验真', async () => {
    assert.ok(auditA && auditB);
    // 模拟任务内存被清理（30 分钟后 gc）：查询改走落盘报告
    s.app.jobs.jobs.delete(auditA.id);
    const afterGc = await s.call(`/api/v1/audits/${auditA.id}`);
    assert.equal(afterGc.status, 200);
    assert.equal(afterGc.json.status, 'done');
    assert.deepEqual(afterGc.json.cert, auditA.cert);
    assert.equal(afterGc.json.report.redacted, true);
    assert.equal((await s.call(`/api/verify/${auditA.id}?sig=${auditA.cert.sig}`)).json.valid, true);
    // 轮询 / 清理 / 验真都不重置 60 秒的创建配额：同一 IP 再提交仍是 429
    const again = await s.call('/api/v1/audits', { method: 'POST', ip: '203.0.113.40', body: { base_url: 'https://api.example.com/v1', api_key: KEY, model: 'claude-opus-5-5', preset: 'fast', sections: ['injection'] } });
    assert.equal(again.status, 429);
    // 网页端来源（meta 没有 source）的报告：公共 API 查不到，但验真接口照常能验
    const sealKey = loadSecret(s.dir);
    const webId = 'b'.repeat(24);
    const webReport = {
      id: webId,
      version: '0.3.0',
      scoringVersion: 'test',
      createdAt: new Date().toISOString(),
      suite: 'quick',
      status: 'done',
      target: { baseUrl: 'https://web.relay.test/v1', host: 'web.relay.test', model: 'm', protocol: 'anthropic' },
      score: { total: 80, raw: 80, grade: 'B', coverage: 100 },
      verdict: { level: 'caution', label: '存在疑点', headline: '有疑点' },
      dimensions: [{ id: 'security', score: 80 }],
      probes: [{ id: 'sec.tls', status: 'pass', score: 1 }],
      findings: [],
      media: {},
    };
    webReport.seal = sealReport(webReport, sealKey);
    await s.app.store.save(webReport, { ownerHash: 'x' });
    const webAudit = await s.call(`/api/v1/audits/${webId}`);
    assert.equal(webAudit.status, 404, '网页端的报告不能通过公共 API 查');
    const webVerify = await s.call(`/api/verify/${webId}`);
    assert.deepEqual([webVerify.status, webVerify.json.valid, webVerify.json.id, webVerify.json.cert_no, webVerify.json.sig, webVerify.json.summary.score], [200, true, webId, certNoOf(webId, webReport.createdAt), webReport.seal.mac, 80]);
    // 篡改报告文件 → 封印校验失败
    const doc = JSON.parse(readFileSync(path.join(s.dir, 'reports', `${webId}.json`), 'utf8'));
    doc.report.score = { ...doc.report.score, total: 99 };
    writeFileSync(path.join(s.dir, 'reports', `${webId}.json`), JSON.stringify(doc));
    const tampered = await s.call(`/api/verify/${webId}`);
    assert.deepEqual([tampered.status, tampered.json.valid], [200, false]);
    assert.match(tampered.json.reason, /不符|被修改/);
  });

  it('重启后仍能查询与验真（source 记在 meta）；超过 30 天返回 410', async () => {
    assert.ok(auditA && auditB);
    const dir = s.dir;
    await s.stop({ keep: true });
    s = await boot({ dir });
    // 重启后内存里没有任务：两个检测都从落盘报告取
    for (const item of [auditA, auditB]) {
      const got = await s.call(`/api/v1/audits/${item.id}`);
      assert.equal(got.status, 200, got.text);
      assert.equal(got.json.status, 'done');
      assert.equal(got.json.report.redacted, true);
      assert.equal(got.json.cert.cert_no, item.cert.cert_no);
      assert.equal(got.json.cert.sig, item.cert.sig);
      assert.equal(got.json.cert.verify_url, item.cert.verify_url);
      const v = await s.call(`/api/verify/${item.id}?sig=${item.cert.sig}`);
      assert.deepEqual([v.status, v.json.valid, v.json.sig_matches, v.json.cert_no], [200, true, true, item.cert.cert_no]);
    }
    assert.equal((await s.call('/api/public/reports')).json.total, 0, '重启后公共 API 检测仍在全站报告之外');
    // 过期：把落盘索引里 B 的过期时间改到过去 → 验真 410、查询 410（之后被清理就 404）
    const row = s.app.store.index.get(auditB.id);
    assert.equal(row.source, 'api');
    row.expiresAt = new Date(Date.now() - 60_000).toISOString();
    const expV = await s.call(`/api/verify/${auditB.id}?sig=${auditB.cert.sig}`);
    assert.equal(expV.status, 410, expV.text);
    assert.deepEqual([expV.json.valid, expV.json.cert_no, expV.json.sig, expV.json.sig_matches], [false, auditB.cert.cert_no, null, null]);
    assert.ok(expV.json.summary && expV.json.summary.model === 'claude-opus-5-5');
    assert.match(expV.json.reason, /超过 30 天/);
    const expA = await s.call(`/api/v1/audits/${auditB.id}`);
    assert.equal(expA.status, 410, expA.text);
    assert.match(expA.json.error, /超过 30 天/);
    assert.equal((await s.call(`/api/verify/${auditB.id}`)).status, 404, '过期报告被清理后就是 404');
    // A 不受影响
    assert.equal((await s.call(`/api/v1/audits/${auditA.id}`)).status, 200);
  });
});

describe('公共 API 的内网防护（ALLOW_PRIVATE 关闭，模拟公开部署）', () => {
  let s;
  before(async () => {
    s = await boot({ overrides: { allowPrivate: false } });
  });
  after(async () => {
    if (s) await s.stop();
  });

  it('POST /api/v1/audits 与 /api/ask 都拒绝内网 / 本机 / 元数据地址，且不回显密钥', async () => {
    const ip = '203.0.113.60';
    for (const base_url of ['http://127.0.0.1:22/v1', 'http://169.254.169.254/v1', 'http://10.0.0.8:3000/v1', 'http://localhost:8080/v1', 'http://internal.local/v1']) {
      const a = await s.call('/api/v1/audits', { method: 'POST', ip, body: { base_url, api_key: KEY, model: 'claude-opus-5-5', preset: 'fast', sections: ['injection'] } });
      assert.equal(a.status, 400, `${base_url} → ${a.status} ${a.text}`);
      assert.match(a.json.error, /已拦截/);
      assert.ok(!a.text.includes(KEY));
      const q = await s.call('/api/ask', { method: 'POST', ip, body: { base_url, api_key: KEY, model: 'claude-opus-5-5', prompt: 'hi' } });
      assert.equal(q.status, 400, `${base_url} → ${q.status} ${q.text}`);
      assert.match(q.json.error, /已拦截/);
      assert.ok(!q.text.includes(KEY));
    }
    assert.equal(s.app.jobs.jobs.size, 0, '被内网防护拦下的请求不应创建任务');
    assert.equal(s.app.store.index.size, 0);
  });
});

describe('公共 API 的排队与并发上限', () => {
  let s;
  before(async () => {
    // 一次只跑一个、排队上限 1、同 IP 同时只能 1 个：好把"并发上限"和"队列已满"都触发出来
    s = await boot({ overrides: { maxRunning: 1, maxQueued: 1, perIpActive: 1 } });
  });
  after(async () => {
    if (s) await s.stop();
  });

  it('同 IP 并发超限 429、队列满 503；被挡回去的提交不消耗创建配额', async () => {
    const mock = await s.app.mock();
    const body = { base_url: mock.url('honest'), api_key: KEY, model: 'claude-opus-5-5', preset: 'fast', sections: ['fingerprint'] };
    const post = (ip) => s.call('/api/v1/audits', { method: 'POST', ip, body });
    // 1) 第一个任务开始跑
    const a = await post('203.0.113.70');
    assert.equal(a.status, 202, a.text);
    assert.equal(a.json.status, 'queued');
    // 2) 同一个 IP 再来一个：并发上限（每 IP 同时 1 个）→ 429
    const busy = await post('203.0.113.70');
    assert.equal(busy.status, 429, busy.text);
    assert.match(busy.json.error, /已经有/);
    // 3) 另一个 IP：还有 1 个排队位 → 202，状态是 queued（一次只跑一个）
    const queued = await post('203.0.113.71');
    assert.equal(queued.status, 202, queued.text);
    assert.equal(queued.json.status, 'queued');
    // 4) 第三个 IP：排队位也满了 → 503
    const full = await post('203.0.113.72');
    assert.equal(full.status, 503, full.text);
    assert.match(full.json.error, /排队/);
    // 5) 第一个跑完、队列空出来以后，刚才被 503 挡回去的 IP 没消耗 60 秒配额，可以正常创建
    const doneA = await s.waitAudit(a.json.id, { ip: '203.0.113.70' });
    assert.equal(doneA.json.status, 'done');
    const doneQueued = await s.waitAudit(queued.json.id, { ip: '203.0.113.71' });
    assert.equal(doneQueued.json.status, 'done');
    const retry = await post('203.0.113.72');
    assert.equal(retry.status, 202, retry.text);
    const doneRetry = await s.waitAudit(retry.json.id, { ip: '203.0.113.72' });
    assert.equal(doneRetry.json.status, 'done');
  });
});
