// Kimi KVV 渠道判定：Moonshot 官方 1P / 开源或第三方托管（3P）/ 软着陆 / 无法判定。
// 全部用本地假上游，不访问公网。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { judgeKimi } from '../server/lib/channel.mjs';
import { runAudit } from '../server/engine/runner.mjs';
import { Task } from '../server/engine/task.mjs';
import { UpstreamClient } from '../server/upstream/client.mjs';
import { resolveFamily } from '../server/engine/families.mjs';
import { Rng } from '../server/util/rng.mjs';
import { PROBE_BY_ID } from '../server/probes/index.mjs';

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const rid = (n = 24) => Array.from(randomBytes(n), (b) => B62[b % 62]).join('');
const row = (v, key) => v.rows.find((r) => r.key === key)?.value;
const check = (v, name) => v.checks.find((c) => c.name === name);
const LONG_TOOL = `tool${'a'.repeat(124)}`;
const OFFICIAL_TOOL_ID = 'call_00_AbCdEfGhIjKlMnOpQrStUv';
const SEMANTIC_ARGS = { keyword: '消耗', model_name: '客户视角全流量转化表' };
const WEATHER_JSON = '{"city":"Beijing","temperature":22}';

// ── 本地假 Kimi 上游 ───────────────────────────────────────────────────────────
// mode:
//   official   参数边界 400 / 非默认采样参数 400（1P 不可变锁）/ 工具与结构化输出全通过
//   opensource 参数边界 400 / 放行非默认采样参数（200，开源或第三方托管口径）/ 工具与结构化输出全通过
//   softland   越界参数返回 200（软着陆）/ 放行非默认采样参数 / 工具与结构化输出全通过
//   suspicious 参数边界 400 / 1P 参数锁 / 但 128 字符工具名被 400 拒绝（模拟 64 字符上限网关）
function startFakeKimi(mode = 'official') {
  const toolCall = (name, args) => [{ id: OFFICIAL_TOOL_ID, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
  const chatJson = (body, { content = 'OK', toolCalls = null } = {}) => {
    const message = { role: 'assistant', content: toolCalls ? null : content };
    if (toolCalls) message.tool_calls = toolCalls;
    return {
      id: `chatcmpl-${rid(24)}`,
      object: 'chat.completion',
      created: 1700000000,
      model: body.model,
      choices: [{ index: 0, message, finish_reason: toolCalls ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
    };
  };
  const baseHeaders = () => ({ 'x-request-id': `req_${rid(12)}`, 'x-ratelimit-limit-requests': '10000' });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://fake');
    let body = null;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = null;
      }
    }
    const send = (status, obj, h = {}) => {
      const text = JSON.stringify(obj);
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...baseHeaders(), ...h });
      res.end(text);
    };
    const fail = (msg, status = 400) => send(status, { error: { message: msg, type: 'invalid_request_error', param: null } });

    if (req.method === 'GET' && /\/v1\/models$/.test(url.pathname)) {
      return send(200, { object: 'list', data: [{ id: 'kimi-k2.5', object: 'model', created: 1700000000, owned_by: 'moonshot' }] });
    }
    if (url.pathname !== '/v1/chat/completions') return send(404, { error: { message: `Not found: ${url.pathname}`, type: 'invalid_request_error' } });
    if (!body?.model) return fail('you must provide a model parameter');
    if (body.model !== 'kimi-k2.5') return fail(`The model \`${body.model}\` does not exist`, 404);
    if (!Array.isArray(body.messages) || !body.messages.length) return fail("Invalid 'messages': empty array.");

    const toolNames = (body.tools ?? []).map((t) => t?.function?.name);
    // 1) 128 字符工具名
    if (toolNames.includes(LONG_TOOL)) {
      if (mode === 'suspicious') return fail('tool name exceeds 64 characters');
      return send(200, chatJson(body, { toolCalls: toolCall(LONG_TOOL, { city: 'Beijing' }) }));
    }
    // 2) 未锚定正则 \S 的工具 Schema：流式返回完整参数
    if (toolNames.includes('semantic_search_metrics')) {
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...baseHeaders() });
        const id = `chatcmpl-${rid(24)}`;
        const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1700000000, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        res.write(chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: OFFICIAL_TOOL_ID, type: 'function', function: { name: 'semantic_search_metrics', arguments: '' } }] }));
        res.write(chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(SEMANTIC_ARGS) } }] }));
        res.write(chunk({}, 'tool_calls'));
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1700000000, model: body.model, choices: [], usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return undefined;
      }
      return send(200, chatJson(body, { toolCalls: toolCall('semantic_search_metrics', SEMANTIC_ARGS) }));
    }
    // 3) 结构化输出
    if (body.response_format) {
      if (body.response_format.type === 'json_schema') return send(200, chatJson(body, { content: WEATHER_JSON }));
      return fail(`Invalid value for 'response_format.type': '${body.response_format.type}'`);
    }
    // 4) 参数边界
    const badBound = (typeof body.temperature === 'number' && (body.temperature < 0 || body.temperature > 2)) || (typeof body.top_p === 'number' && (body.top_p <= 0 || body.top_p >= 1.5)) || body.n === 0;
    if (badBound) {
      if (mode === 'softland') return send(200, chatJson(body, { content: 'OK' }));
      return fail('invalid sampling parameter');
    }
    // 5) 1P 不可变参数锁：非默认 top_p / presence_penalty
    if (body.top_p === 0.8 || body.presence_penalty === 0.5) {
      if (mode === 'opensource' || mode === 'softland') return send(200, chatJson(body, { content: 'OK' }));
      return fail('top_p / presence_penalty is not allowed for this model');
    }
    return send(200, chatJson(body, { content: 'OK' }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

async function runKimiProbe(origin, { model = 'kimi-k2.5' } = {}) {
  const family = resolveFamily(model);
  const client = new UpstreamClient({ baseUrl: `${origin}/v1`, apiKey: 'test-key', model, family, protocol: 'openai-chat', concurrency: 4, timeoutMs: 20000, allowPrivate: true, oracle: true });
  const def = PROBE_BY_ID['channel.kimi'];
  const task = new Task({ def, client, family, rng: new Rng(1), config: { oracle: true, suite: 'standard' }, shared: { data: {}, calls: [] }, role: 'target', media: {} });
  try {
    return await def.run(task);
  } finally {
    client.destroy();
  }
}

// ── judgeKimi 单元测试 ─────────────────────────────────────────────────────────

const officialFacts = (o = {}) => ({
  modelGeneration: 'k2.5+',
  paramBounds: { state: 'rejected', strict: 3, answered: 3, bad200: 0, detail: 'temperature=-0.1:400；top_p=1.5:400；n=0:400' },
  immutable: { state: 'official_1p', rejected: 2, accepted: 0, detail: 'top_p=0.8:400(锁定)；presence_penalty=0.5:400(锁定)' },
  toolName128: { state: 'pass', status: 200, detail: '接受并完整回调 128 字符工具名' },
  schemaPattern: { state: 'pass', status: 200, detail: 'pattern=\\S 未截断' },
  responseFormat: { state: 'pass', status: 200, detail: 'strict json_schema 合规且非法 type 400 拒收' },
  ...o,
});

describe('judgeKimi：从 KVV 事实到渠道结论', () => {
  it('核心校验全过 + 拒绝非默认采样参数（1P 参数锁）→ Moonshot 官方 1P API Key', () => {
    const v = judgeKimi(officialFacts());
    assert.deepEqual([v.key, v.short, v.tone, v.confidence, v.status, v.kvvStatus, v.vendorMode], ['official', '官方 Key', 'ok', 'high', 'official', 'verified', 'official_1p']);
    assert.equal(v.label, 'Moonshot Kimi 官方 1P API Key');
    assert.deepEqual([v.hardPassed, v.hardTotal, v.softland], [4, 4, false]);
    assert.equal(row(v, 'official'), '是');
    assert.equal(row(v, 'bounds'), '严格拒收');
    assert.equal(row(v, 'immutable'), '1P 锁');
    assert.equal(row(v, 'tool128'), '通过');
    assert.equal(row(v, 'pattern'), '保真');
    assert.equal(row(v, 'format'), '通过');
    assert.equal(check(v, 'param_bounds').pass, true);
    assert.equal(check(v, 'immutable_params').soft, true);
    assert.equal(check(v, 'immutable_params').pass, true);
    assert.ok(v.evidence.some((e) => /不可变参数锁/.test(e.text)));
  });

  it('核心校验全过但放行非默认采样参数 → 开源 / 第三方托管（3P），不重罚', () => {
    const v = judgeKimi(officialFacts({ immutable: { state: 'opensource_3p', rejected: 0, accepted: 2, detail: 'top_p=0.8:200(放行)；presence_penalty=0.5:200(放行)' } }));
    assert.deepEqual([v.key, v.tone, v.confidence, v.status, v.kvvStatus, v.vendorMode], ['thirdparty', 'warn', 'high', undefined, 'verified', 'opensource_3p']);
    assert.equal(v.label, '开源 / 第三方托管（Kimi 兼容实现）');
    assert.equal(row(v, 'official'), '否（开源 / 第三方托管）');
    assert.equal(row(v, 'immutable'), '开源 3P');
    assert.equal(check(v, 'immutable_params').pass, false);
    assert.equal(check(v, 'immutable_params').soft, true, '3P 只作参考项，不算硬失败');
    assert.equal(v.hardPassed, 4);
  });

  it('非法参数 200 软着陆 → 非官方 Kimi 兼容实现，不得标官方 1P', () => {
    const v = judgeKimi(officialFacts({ paramBounds: { state: 'softland', strict: 0, answered: 3, bad200: 3, detail: 'temperature=-0.1:HTTP 200 软着陆；top_p=1.5:HTTP 200 软着陆；n=0:HTTP 200 软着陆' } }));
    assert.deepEqual([v.key, v.status, v.kvvStatus, v.tone, v.confidence], ['unofficial', 'unofficial', 'failed', 'warn', 'high']);
    assert.match(v.label, /软着陆/);
    assert.equal(row(v, 'official'), '否');
    assert.equal(row(v, 'bounds'), '软着陆');
    assert.equal(v.softland, true);
    assert.equal(check(v, 'param_bounds').pass, false);
    assert.ok(v.scores.thirdparty > 0);
    assert.ok(v.evidence.some((e) => /软着陆/.test(e.text)));
  });

  it('单项硬失败 → suspicious；两项及以上硬失败 → 非官方', () => {
    const one = judgeKimi(officialFacts({ toolName128: { state: 'fail', status: 400, detail: 'HTTP 400 拒绝 128 字符工具名' } }));
    assert.deepEqual([one.key, one.status, one.kvvStatus, one.tone, one.confidence, one.hardPassed, one.hardTotal], ['suspicious', 'suspicious', 'suspicious', 'warn', 'medium', 3, 4]);
    assert.match(one.label, /部分 KVV 校验偏离/);
    assert.equal(row(one, 'tool128'), '未通过');
    const two = judgeKimi(
      officialFacts({
        toolName128: { state: 'fail', status: 400, detail: 'HTTP 400' },
        schemaPattern: { state: 'fail', status: 200, detail: '参数失真' },
      }),
    );
    assert.deepEqual([two.key, two.status, two.kvvStatus, two.tone, two.confidence, two.hardPassed], ['unofficial', 'unofficial', 'failed', 'warn', 'medium', 2]);
    assert.match(two.label, /未通过 KVV 核心校验/);
  });

  it('1P 参数锁未测出（immutable unknown）→ 无法判定，不冒充官方', () => {
    const v = judgeKimi(officialFacts({ immutable: { state: 'unknown', detail: 'top_p=0.8:不定(429)' } }));
    assert.deepEqual([v.key, v.tone, v.confidence, v.status, v.kvvStatus], ['unknown', 'muted', 'low', 'unknown', 'verified']);
    assert.match(v.label, /未能区分/);
    assert.equal(row(v, 'official'), '不定');
    assert.equal(row(v, 'immutable'), '不定');
  });

  it('有效样本不足/上游波动 → unknown，渠道仍输出', () => {
    const v = judgeKimi({ modelGeneration: 'k2.5+', paramBounds: { state: 'unknown', detail: '全部超时' }, immutable: { state: 'unknown' }, toolName128: { state: 'skip' }, schemaPattern: { state: 'skip' }, responseFormat: { state: 'skip' } });
    assert.deepEqual([v.key, v.status, v.kvvStatus, v.tone, v.confidence, v.hardPassed, v.hardTotal], ['unknown', 'unknown', 'unknown', 'muted', 'none', 0, 0]);
    assert.equal(v.label, '无法判定');
    assert.ok(Array.isArray(v.rows) && v.rows.length === 6);
    assert.equal(check(v, 'param_bounds').skipped, true);
  });

  it('旧版 moonshot-v1：工具名与结构化输出按软项处理，不因旧接口能力误杀', () => {
    const v = judgeKimi(
      officialFacts({
        modelGeneration: 'moonshot-v1',
        toolName128: { state: 'fail', status: 400, detail: 'HTTP 400' },
        responseFormat: { state: 'fail', status: 400, detail: 'HTTP 400' },
      }),
    );
    assert.equal(check(v, 'tool_name_128').soft, true);
    assert.equal(check(v, 'response_format').soft, true);
    assert.equal(v.hardTotal, 2, '旧版只把 param_bounds 与 schema_pattern 计为硬项');
    assert.equal(v.hardPassed, 2);
    assert.notEqual(v.key, 'unofficial');
  });
});

// ── channel.kimi 探针端到端 ─────────────────────────────────────────────────────

describe('channel.kimi 探针（本地假上游）', () => {
  for (const [mode, expected] of [
    ['official', { status: 'pass', key: 'official', label: 'Moonshot Kimi 官方 1P API Key', vendorMode: 'official_1p', tone: 'ok' }],
    ['opensource', { status: 'info', key: 'thirdparty', label: '开源 / 第三方托管（Kimi 兼容实现）', vendorMode: 'opensource_3p', tone: 'warn' }],
    ['softland', { status: 'warn', key: 'unofficial', label: /软着陆/, vendorMode: 'opensource_3p', tone: 'warn' }],
    ['suspicious', { status: 'warn', key: 'suspicious', label: /部分 KVV 校验偏离/, vendorMode: 'official_1p', tone: 'warn' }],
  ]) {
    it(`${mode} 假上游 → ${expected.key}`, async () => {
      const fake = await startFakeKimi(mode);
      try {
        const out = await runKimiProbe(fake.origin);
        const ch = out.channel;
        assert.equal(out.status, expected.status, `${mode}: ${out.summary}`);
        assert.equal(ch.kind, 'kimi');
        assert.equal(ch.key, expected.key);
        assert.equal(ch.vendorMode, expected.vendorMode);
        assert.equal(ch.tone, expected.tone);
        if (expected.label instanceof RegExp) assert.match(ch.label, expected.label);
        else assert.equal(ch.label, expected.label);
        // 渠道对象兼容 report-extra.mjs 所需字段
        for (const k of ['kind', 'title', 'key', 'label', 'short', 'tone', 'confidence', 'confidenceLabel', 'summary', 'rows', 'evidence', 'scores', 'caveat', 'checks']) assert.ok(k in ch, `channel 缺少 ${k}`);
        // 官方 1P / 软着陆 / 疑似：带判定状态；开源 3P 不填 status，由 key='thirdparty' 归为"非官方"（warn）
        if (mode === 'opensource') assert.equal(ch.status, undefined);
        else assert.ok(ch.status, `${mode}: 应带 status`);
        assert.equal(ch.checks.length, 5);
        assert.equal(ch.rows.length, 6);
        assert.ok(ch.rows.every((r) => r.label && r.value && r.tone && 'note' in r));
        assert.ok(Array.isArray(ch.evidence) && ch.evidence.length >= 3);
      } finally {
        await fake.close();
      }
    });
  }

  it('official：1P 参数锁与硬校验全部生效', async () => {
    const fake = await startFakeKimi('official');
    try {
      const out = await runKimiProbe(fake.origin);
      assert.deepEqual([out.channel.hardPassed, out.channel.hardTotal, out.channel.softland], [4, 4, false]);
      assert.deepEqual(out.channel.rows.map((x) => x.value), ['是', '严格拒收', '1P 锁', '通过', '保真', '通过']);
      assert.equal(out.channel.checks.find((c) => c.name === 'param_bounds').pass, true);
      assert.equal(out.channel.checks.find((c) => c.name === 'immutable_params').pass, true);
      assert.match(out.summary, /Moonshot Kimi 官方 1P API Key/);
    } finally {
      await fake.close();
    }
  });

  it('opensource：3P 合法托管只给 info，不扣分、不生成 finding', async () => {
    const fake = await startFakeKimi('opensource');
    try {
      const out = await runKimiProbe(fake.origin);
      assert.equal(out.status, 'info');
      assert.equal(out.finding, undefined);
      assert.equal(out.channel.key, 'thirdparty');
      assert.equal(out.channel.confidence, 'high');
      assert.equal(out.channel.rows.find((r) => r.key === 'immutable').value, '开源 3P');
    } finally {
      await fake.close();
    }
  });

  it('softland：非法参数 200 放行 → 非官方，finding 提示软着陆', async () => {
    const fake = await startFakeKimi('softland');
    try {
      const out = await runKimiProbe(fake.origin);
      assert.deepEqual([out.status, out.channel.key, out.channel.softland], ['warn', 'unofficial', true]);
      assert.equal(out.finding?.tone, 'warn');
      assert.match(out.finding?.text ?? '', /软着陆/);
      assert.ok(out.score < 0.5);
    } finally {
      await fake.close();
    }
  });

  it('suspicious：128 字符工具名被 64 字符网关拒绝 → 疑似非官方', async () => {
    const fake = await startFakeKimi('suspicious');
    try {
      const out = await runKimiProbe(fake.origin);
      assert.deepEqual([out.status, out.channel.key, out.channel.hardPassed, out.channel.hardTotal], ['warn', 'suspicious', 3, 4]);
      assert.equal(out.channel.rows.find((r) => r.key === 'tool128').value, '未通过');
      assert.equal(out.finding?.tone, 'warn');
    } finally {
      await fake.close();
    }
  });
});

// ── 报告级集成 ─────────────────────────────────────────────────────────────────

describe('报告顶层 channel：Kimi 官方 1P / 开源 3P / 软着陆 / quick 兜底', () => {
  for (const [mode, expected] of [
    ['official', { key: 'official', label: 'Moonshot Kimi 官方 1P API Key', short: '官方 Key', tone: 'ok', kind: 'kimi', trusted: true }],
    ['opensource', { key: 'thirdparty', label: '开源 / 第三方托管（Kimi 兼容实现）', short: '开源/3P', tone: 'warn', kind: 'kimi', trusted: true }],
    ['softland', { key: 'unofficial', short: '非官方', tone: 'warn', kind: 'kimi', trusted: false }],
  ]) {
    it(`standard：${mode} → 顶层 channel=${expected.key}`, async () => {
      const fake = await startFakeKimi(mode);
      try {
        const r = await runAudit({ baseUrl: `${fake.origin}/v1`, apiKey: 'test-key', model: 'kimi-k2.5', suite: 'standard', groups: ['connect'], allowPrivate: true, oracle: true, concurrency: 4 });
        assert.equal(r.status, 'done');
        assert.ok(r.channel, '报告顶层 channel 不能为空');
        assert.deepEqual([r.channel.kind, r.channel.key, r.channel.short, r.channel.tone], [expected.kind, expected.key, expected.short, expected.tone]);
        if (expected.label) assert.equal(r.channel.label, expected.label);
        assert.equal(r.verdict.level === 'trusted', expected.trusted, `${mode}: ${r.verdict.level}`);
        // 专用 probe 存在并带完整 channel；generic 不抢顶层
        const kimi = r.probes.find((p) => p.id === 'channel.kimi');
        assert.equal(kimi?.channel?.key, expected.key);
        assert.equal(r.probes.find((p) => p.id === 'channel.generic')?.status, 'info');
        assert.notEqual(r.channel.kind, 'generic');
      } finally {
        await fake.close();
      }
    });
  }

  it('quick：channel.kimi 不进 quick，由 generic 兜底报告渠道（顶层 channel 非空）', async () => {
    const fake = await startFakeKimi('official');
    try {
      const r = await runAudit({ baseUrl: `${fake.origin}/v1`, apiKey: 'test-key', model: 'kimi-k2.5', suite: 'quick', groups: ['connect'], allowPrivate: true, oracle: true, concurrency: 4 });
      assert.equal(r.status, 'done');
      assert.equal(r.probes.some((p) => p.id === 'channel.kimi'), false, 'quick 套餐不应跑 Kimi KVV');
      assert.ok(r.channel, 'quick 下顶层 channel 必须非空');
      assert.deepEqual([r.channel.kind, r.channel.key], ['generic', 'generic']);
      assert.match(r.channel.label, /OpenAI 兼容通道（未做原厂鉴定）/);
      const generic = r.probes.find((p) => p.id === 'channel.generic');
      assert.equal(generic.status, 'info');
      assert.equal(generic.channel.rows.find((x) => x.label === '官方 Key').value, '未做原厂鉴定');
    } finally {
      await fake.close();
    }
  });
});
