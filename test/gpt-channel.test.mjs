// GPT 渠道判定：官方 1P API Key / Codex OAuth / Azure / 第三方中转 / 200 软着陆 / 协议转换。
// 全部用本地假上游，不访问公网。
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { judgeGPT, judgeKimi, judgeDeepSeek, judgeGeneric, detectThirdPartyHeaders } from '../server/lib/channel.mjs';
import { runAudit, selectProbes, channelOf, fallbackChannel } from '../server/engine/runner.mjs';
import { startMockRelay } from '../mock/mock-relay.mjs';
import { Task } from '../server/engine/task.mjs';
import { UpstreamClient } from '../server/upstream/client.mjs';
import { resolveFamily } from '../server/engine/families.mjs';
import { Rng } from '../server/util/rng.mjs';
import { PROBE_BY_ID } from '../server/probes/index.mjs';
import { channelView, channelOfficial, checkSummary } from '../web/assets/report-extra.mjs';

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const rid = (n = 24) => Array.from(randomBytes(n), (b) => B62[b % 62]).join('');
const row = (v, key) => v.rows.find((r) => r.key === key)?.value;
const check = (v, name) => v.checks.find((c) => c.name === name);

// ── 本地假 GPT 上游 ─────────────────────────────────────────────────────────────
// mode:
//   official       严格拒绝非法结构/越界参数，回显 service_tier=default，无第三方头 → 1P API Key
//   codex          严格拒绝非法结构，但剥离越界参数；带 x-codex-turn-state、input_tokens>1000、service_tier=priority
//   softland       非法结构与越界参数一律 200 放行（假流式成功响应）
//   azure          官方协议行为 + apim-request-id / x-ms-region 头
//   openrouter     官方协议行为 + x-openrouter-request-id 头
//   chat-only      不开放 /v1/responses（404），只支持 chat
//   responses-only 不开放 chat，只支持 /v1/responses（检测需自动探测到 Responses 协议）
function startFakeGpt(mode = 'official') {
  const base = (extra = {}) => ({ 'x-request-id': `req_${rid(12)}`, 'openai-version': '2020-10-01', 'openai-processing-ms': '37', ...extra });
  const headers = () => {
    const h = base();
    if (mode === 'codex') h['x-codex-turn-state'] = 'turn_fake_0001';
    if (mode === 'azure') {
      h['apim-request-id'] = '00000000-0000-0000-0000-azure';
      h['x-ms-region'] = 'eastus';
    }
    if (mode === 'openrouter') h['x-openrouter-request-id'] = 'or-req-0001';
    return h;
  };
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
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...h });
      res.end(text);
    };
    const err = (msg, status = 400) => send(status, { error: { message: msg, type: 'invalid_request_error', param: null } }, headers());

    if (req.method === 'GET' && /\/v1\/models$/.test(url.pathname)) return send(200, { object: 'list', data: [{ id: 'gpt-5.5', object: 'model', created: 1700000000, owned_by: 'openai' }] });

    if (url.pathname === '/v1/chat/completions') {
      if (mode === 'responses-only') return send(404, { error: { message: 'Invalid URL (POST /v1/chat/completions)', type: 'invalid_request_error' } });
      if (!body?.model) return send(400, { error: { message: 'you must provide a model parameter', type: 'invalid_request_error' } });
      if (!Array.isArray(body.messages) || !body.messages.length) return send(400, { error: { message: "Invalid 'messages': empty array.", type: 'invalid_request_error' } });
      if (!/^(gpt-|chatgpt-|o\d|codex)/.test(String(body.model))) return send(404, { error: { message: `The model \`${body.model}\` does not exist`, type: 'invalid_request_error', code: 'model_not_found' } });
      return send(
        200,
        { id: `chatcmpl-${rid(24)}`, object: 'chat.completion', created: 1700000000, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 } },
        headers(),
      );
    }

    if (url.pathname === '/v1/responses') {
      if (mode === 'chat-only') return send(404, { error: { message: 'Invalid URL (POST /v1/responses)', type: 'invalid_request_error' } });
      const lax = mode === 'softland';
      const badPart = Array.isArray(body?.input) && body.input.some((it) => Array.isArray(it?.content) && it.content.some((c) => c && typeof c === 'object' && typeof c.type === 'string' && !['input_text', 'input_image', 'input_file', 'output_text', 'refusal', 'text'].includes(c.type)));
      const badFormat = body?.text?.format && !['text', 'json_object', 'json_schema'].includes(body.text.format.type);
      const badInclude = Array.isArray(body?.include) && body.include.some((v) => !['reasoning.encrypted_content', 'message.output_text.logprobs'].includes(v));
      const badParam = (typeof body?.temperature === 'number' && (body.temperature < 0 || body.temperature > 2)) || (typeof body?.top_p === 'number' && (body.top_p <= 0 || body.top_p > 1));
      if (!lax && (badPart || badFormat || badInclude || badParam)) return err('Invalid request: structural or parameter validation failed.');
      const inputTokens = mode === 'codex' ? 1300 : 18;
      const id = `resp_${rid(30)}`;
      const model = body?.model ?? 'gpt-5.5';
      const serviceTier = mode === 'codex' ? 'priority' : 'default';
      const finalResponse = {
        id,
        object: 'response',
        created_at: 1700000000,
        status: 'completed',
        model,
        output: [{ id: `msg_${rid(12)}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'OK', annotations: [] }] }],
        usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: 0 }, output_tokens: 3, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: inputTokens + 3 },
        service_tier: serviceTier,
      };
      if (body?.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...headers() });
        const events = [
          { event: 'response.created', data: { type: 'response.created', sequence_number: 0, response: { ...finalResponse, status: 'in_progress', output: [], usage: null } } },
          { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', sequence_number: 1, item_id: finalResponse.output[0].id, output_index: 0, content_index: 0, delta: 'OK' } },
          { event: 'response.completed', data: { type: 'response.completed', sequence_number: 2, response: finalResponse } },
        ];
        for (const ev of events) res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
        res.end();
        return undefined;
      }
      return send(200, finalResponse, headers());
    }
    return send(404, { error: { message: `Not found: ${url.pathname}`, type: 'invalid_request_error' } });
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

/** 直接跑 channel.gpt 探针（不跑整套检测），返回探针结论。 */
async function runGptProbe(origin, { model = 'gpt-5.5' } = {}) {
  const family = resolveFamily(model);
  const client = new UpstreamClient({ baseUrl: `${origin}/v1`, apiKey: 'test-key', model, family, protocol: 'openai-chat', concurrency: 4, timeoutMs: 20000, allowPrivate: true, oracle: true });
  const def = PROBE_BY_ID['channel.gpt'];
  const task = new Task({ def, client, family, rng: new Rng(1), config: { oracle: true, suite: 'quick' }, shared: { data: {}, calls: [] }, role: 'target', media: {} });
  try {
    return await def.run(task);
  } finally {
    client.destroy();
  }
}

// ── judgeGPT 单元测试 ───────────────────────────────────────────────────────────

const passWire = { state: 'pass', status: 200, detail: 'SSE 协议完整（response.completed，id=resp_abc，in=18，out=3）', id: 'resp_abc', inputTokens: 18, outputTokens: 3 };
const officialFacts = (o = {}) => ({
  wire: passWire,
  input: { state: 'pass', status: 400, detail: 'HTTP 400 严格拒绝非法 input content part' },
  protocol: { state: 'pass', status: 400, detail: 'HTTP 400 严格拒绝非法协议枚举' },
  param: { state: 'rejected', status: 400, detail: 'HTTP 400 原样透传并拒收越界采样参数' },
  headers: ['x-request-id', 'openai-version', 'openai-processing-ms'],
  serviceTier: 'default',
  ...o,
});

describe('judgeGPT：从事实到结论', () => {
  it('三项 Hard 全过 + 参数被拒收 + 无第三方特征 → OpenAI 官方 API Key（1P 直连）', () => {
    const v = judgeGPT(officialFacts());
    assert.deepEqual([v.key, v.short, v.tone, v.confidence, v.status, v.channelMode], ['official', '官方 Key', 'ok', 'high', 'official', 'official_api']);
    assert.equal(v.label, 'OpenAI 官方 API Key');
    assert.equal(v.hardPassed, 3);
    assert.equal(v.hardTotal, 3);
    assert.equal(v.softland, false);
    assert.equal(row(v, 'official'), '是');
    assert.equal(row(v, 'wire'), '是');
    assert.equal(row(v, 'strict'), '3/3');
    assert.equal(row(v, 'param'), '拒收（1P）');
    assert.equal(row(v, 'tier'), 'default');
    assert.equal(row(v, 'third'), '未发现');
    assert.equal(check(v, 'responses_wire').pass, true);
    assert.equal(check(v, 'input_strictness').pass, true);
    assert.equal(check(v, 'protocol_strictness').pass, true);
    assert.equal(check(v, 'param_passthrough').soft, true);
    assert.equal(check(v, 'service_tier').pass, true);
    assert.ok(v.evidence.some((e) => /OpenAI 1P API Key/.test(e.text)));
  });

  it('Codex OAuth：带 x-codex-turn-state（或 input_tokens>1000 / 参数被剥离）→ 官方通道，mode=official_codex', () => {
    const byHeader = judgeGPT(officialFacts({ headers: ['x-codex-turn-state', 'x-request-id'], param: { state: 'rejected', status: 400 } }));
    assert.deepEqual([byHeader.key, byHeader.channelMode, byHeader.label, byHeader.short], ['official', 'official_codex', 'Codex OAuth 官方通道', '官方通道']);
    assert.equal(row(byHeader, 'official'), '是（Codex OAuth 官方通道）');
    const byTokens = judgeGPT(officialFacts({ wire: { ...passWire, inputTokens: 1500 }, param: { state: 'rejected', status: 400 } }));
    assert.deepEqual([byTokens.key, byTokens.channelMode], ['official', 'official_codex']);
    const byParam = judgeGPT(officialFacts({ param: { state: 'stripped', status: 200, detail: '被剥离' } }));
    assert.deepEqual([byParam.key, byParam.channelMode, byParam.label], ['official', 'official_codex', 'Codex OAuth 官方通道']);
    assert.equal(row(byParam, 'param'), '被剥离（Codex/网关）');
  });

  it('非法结构 200 软着陆 → unofficial，不得标官方 Key', () => {
    const v = judgeGPT(officialFacts({ input: { state: 'softland', status: 200, detail: '返回 HTTP 200 静默放行' }, protocol: { state: 'softland', status: 200, detail: '返回 HTTP 200 静默放行' }, param: { state: 'stripped', status: 200 } }));
    assert.deepEqual([v.key, v.status, v.tone, v.confidence], ['unofficial', 'unofficial', 'warn', 'high']);
    assert.match(v.label, /软着陆/);
    assert.ok(!/官方 API Key/.test(v.label));
    assert.equal(v.softland, true);
    assert.equal(v.channelMode, 'unknown');
    assert.equal(row(v, 'official'), '否（200 软着陆）');
    assert.equal(row(v, 'strict'), '软着陆');
  });

  it('只把响应 ID 改成 resp_、但结构校验 200 放行 → 仍判非官方（防伪造 ID 混过）', () => {
    const v = judgeGPT(officialFacts({ input: { state: 'softland', status: 200 }, protocol: { state: 'softland', status: 200 }, param: { state: 'stripped', status: 200 } }));
    assert.equal(v.key, 'unofficial');
    assert.equal(v.softland, true);
    assert.equal(v.channelMode, 'unknown');
  });

  it('0/3 通过 → unofficial；部分通过 → suspicious', () => {
    const zero = judgeGPT({
      wire: { state: 'fail', status: 200, detail: '非 SSE 流式响应' },
      input: { state: 'fail', status: 200, detail: '异常' },
      protocol: { state: 'fail', status: 200, detail: '异常' },
      param: { state: 'stripped', status: 200 },
      headers: [],
    });
    assert.deepEqual([zero.key, zero.status, zero.confidence, zero.hardPassed, zero.hardTotal], ['unofficial', 'unofficial', 'medium', 0, 3]);
    assert.equal(row(zero, 'official'), '否（非官方协议）');
    const partial = judgeGPT(officialFacts({ protocol: { state: 'fail', status: 200, detail: '异常状态' } }));
    assert.deepEqual([partial.key, partial.status, partial.confidence, partial.hardPassed, partial.hardTotal], ['suspicious', 'suspicious', 'medium', 2, 3]);
    assert.match(partial.label, /部分协议特征偏离/);
    assert.equal(partial.channelMode, 'unknown');
  });

  it('Azure OpenAI：协议全过也绝不标官方 Key', () => {
    const v = judgeGPT(officialFacts({ headers: ['apim-request-id', 'x-ms-region', 'x-request-id'], serviceTier: null }));
    assert.deepEqual([v.key, v.label, v.short, v.tone, v.confidence], ['azure', 'Azure OpenAI', 'Azure', 'warn', 'high']);
    // 正规云渠道不是官 Key，但也不按 unofficial 重罚：status 留空，由 key='azure' 归类（报告 UI 会标“非官 Key”warn）
    assert.equal(v.status, undefined);
    assert.equal(v.thirdParty.name, 'Azure');
    assert.equal(row(v, 'official'), '否（Azure OpenAI）');
    assert.ok(v.evidence.some((e) => /Azure/.test(e.text)));
  });

  it('第三方平台特征头：OpenRouter / 硅基流动 / 网关 → 第三方中转，不标官方', () => {
    for (const [header, name] of [
      ['x-openrouter-request-id', 'OpenRouter'],
      ['x-siliconcloud-trace-id', '硅基流动'],
      ['x-oneapi-request-id', '网关 / 反向代理'],
    ]) {
      const v = judgeGPT(officialFacts({ headers: [header, 'x-request-id'], param: { state: 'rejected', status: 400 } }));
      assert.deepEqual([v.key, v.status, v.tone], ['thirdparty', undefined, 'warn'], header);
      assert.ok(v.label.startsWith('第三方中转'), v.label);
      assert.ok(v.label.includes(name), v.label);
      assert.equal(row(v, 'official'), '否（第三方中转）');
    }
    // 第三方头 + 软着陆：仍不标官方
    const soft = judgeGPT(officialFacts({ headers: ['x-openrouter-request-id'], input: { state: 'softland', status: 200 }, protocol: { state: 'softland', status: 200 } }));
    assert.equal(soft.key, 'unofficial');
    assert.match(soft.label, /软着陆/);
  });

  it('未开放 /v1/responses：只标协议转换，不声称官方 Key', () => {
    const v = judgeGPT({ wire: { state: 'unsupported', status: 404, detail: '上游未开放 /v1/responses 端点（HTTP 404）' }, input: { state: 'skip' }, protocol: { state: 'skip' }, param: { state: 'unknown' }, headers: ['x-request-id'] });
    assert.deepEqual([v.key, v.status, v.tone, v.confidence], ['convert', undefined, 'warn', 'medium']);
    assert.match(v.label, /协议转换/);
    assert.equal(row(v, 'official'), '否（协议转换）');
    assert.equal(v.channelMode, 'unknown');
  });

  it('未开放 /v1/responses 但响应头带 Azure / 第三方特征：第三方身份优先于协议转换', () => {
    const az = judgeGPT({ wire: { state: 'unsupported', status: 404 }, headers: ['apim-request-id', 'x-ms-region'] });
    assert.deepEqual([az.key, az.status, az.confidence], ['azure', undefined, 'high']);
    assert.match(az.label, /Azure OpenAI.*未开放 Responses 原生协议/);
    assert.equal(row(az, 'official'), '否（Azure OpenAI）');
    const tp = judgeGPT({ wire: { state: 'unsupported', status: 404 }, headers: ['x-openrouter-request-id'] });
    assert.deepEqual([tp.key, tp.status], ['thirdparty', undefined]);
    assert.match(tp.label, /第三方中转（OpenRouter）.*未开放 Responses 原生协议/);
    assert.ok(tp.evidence.some((e) => /未开放 \/v1\/responses/.test(e.text) && /第三方特征/.test(e.text)));
  });

  it('端点不可用/被限流：unknown，渠道仍然输出且不伪造官方结论', () => {
    const v = judgeGPT({ wire: { state: 'skip', status: 429, detail: 'HTTP 429，上游暂不可用或受限' }, input: { state: 'skip' }, protocol: { state: 'skip' }, param: { state: 'unknown' }, headers: [] });
    assert.deepEqual([v.key, v.status, v.tone, v.confidence], ['unknown', 'unknown', 'muted', 'none']);
    assert.equal(v.label, '无法判定');
    assert.equal(row(v, 'official'), '不定');
    assert.ok(Array.isArray(v.rows) && v.rows.length >= 5);
  });

  it('service_tier 回显标准档位时作为佐证；非标准值只记录不判官方', () => {
    const good = judgeGPT(officialFacts({ serviceTier: 'priority' }));
    assert.equal(check(good, 'service_tier').pass, true);
    assert.equal(row(good, 'tier'), 'priority');
    const bad = judgeGPT(officialFacts({ serviceTier: 'weird-tier' }));
    assert.equal(check(bad, 'service_tier').pass, false);
    assert.equal(bad.key, 'official');
    assert.equal(row(bad, 'tier'), 'weird-tier');
  });

  it('第三方头识别辅助函数', () => {
    assert.deepEqual(detectThirdPartyHeaders(['apim-request-id']), { name: 'Azure', header: 'apim-request-id', kind: 'azure' });
    assert.equal(detectThirdPartyHeaders(['x-request-id', 'openai-version']), null);
  });
});

// ── channel.gpt 探针端到端（假上游）─────────────────────────────────────────────

describe('channel.gpt 探针（本地假上游）', () => {
  for (const [mode, expected] of [
    ['official', { status: 'pass', key: 'official', label: 'OpenAI 官方 API Key', mode: 'official_api', tone: 'ok', channelStatus: 'official' }],
    ['codex', { status: 'pass', key: 'official', label: 'Codex OAuth 官方通道', mode: 'official_codex', tone: 'ok', channelStatus: 'official' }],
    ['softland', { status: 'warn', key: 'unofficial', label: /软着陆/, mode: 'unknown', tone: 'warn', channelStatus: 'unofficial' }],
    ['azure', { status: 'info', key: 'azure', label: 'Azure OpenAI', mode: 'unknown', tone: 'warn', channelStatus: undefined }],
    ['openrouter', { status: 'info', key: 'thirdparty', label: /OpenRouter/, mode: 'unknown', tone: 'warn', channelStatus: undefined }],
    ['chat-only', { status: 'info', key: 'convert', label: /协议转换/, mode: 'unknown', tone: 'warn', channelStatus: undefined }],
  ]) {
    it(`${mode} 假上游 → ${expected.key}`, async () => {
      const fake = await startFakeGpt(mode);
      try {
        const out = await runGptProbe(fake.origin);
        const ch = out.channel;
        assert.equal(out.status, expected.status, `${mode}: ${out.summary}`);
        assert.equal(ch.kind, 'gpt');
        assert.equal(ch.key, expected.key);
        assert.equal(ch.channelMode, expected.mode);
        assert.equal(ch.tone, expected.tone);
        assert.equal(ch.status, expected.channelStatus, `${mode}: channel.status`);
        if (expected.label instanceof RegExp) assert.match(ch.label, expected.label);
        else assert.equal(ch.label, expected.label);
        // 渠道对象兼容 report-extra.mjs 所需字段
        for (const k of ['kind', 'title', 'key', 'label', 'short', 'tone', 'confidence', 'confidenceLabel', 'summary', 'rows', 'evidence', 'scores', 'caveat', 'checks']) assert.ok(k in ch, `channel 缺少 ${k}`);
        if (expected.channelStatus !== undefined) assert.equal(ch.status, expected.channelStatus);
        assert.ok(Array.isArray(ch.rows) && ch.rows.length >= 5);
        assert.ok(Array.isArray(ch.evidence) && ch.evidence.length >= 3);
        assert.ok(Array.isArray(ch.checks) && ch.checks.length === 6);
        assert.ok(ch.rows.every((r) => r.label && r.value && r.tone && 'note' in r));
      } finally {
        await fake.close();
      }
    });
  }

  it('codex：回显 service_tier 与 channelMode 额外字段', async () => {
    const fake = await startFakeGpt('codex');
    try {
      const out = await runGptProbe(fake.origin);
      assert.equal(out.channel.serviceTier, 'priority');
      assert.equal(out.channel.channelMode, 'official_codex');
      assert.equal(out.channel.status, 'official');
      assert.match(out.summary, /Codex OAuth 官方通道/);
    } finally {
      await fake.close();
    }
  });

  it('softland：非法结构 200 放行，finding 提示非官方协议实现', async () => {
    const fake = await startFakeGpt('softland');
    try {
      const out = await runGptProbe(fake.origin);
      assert.deepEqual([out.status, out.channel.key, out.channel.softland], ['warn', 'unofficial', true]);
      assert.equal(out.finding?.tone, 'warn');
      assert.match(out.finding?.text ?? '', /软着陆/);
      assert.ok(out.score < 0.5);
    } finally {
      await fake.close();
    }
  });

  it('chat-only：/responses 404 只标协议转换，probe 为 info（不误杀兼容通道）', async () => {
    const fake = await startFakeGpt('chat-only');
    try {
      const out = await runGptProbe(fake.origin);
      assert.equal(out.status, 'info');
      assert.equal(out.finding, undefined);
      assert.equal(out.channel.key, 'convert');
      assert.equal(row(out.channel, 'official'), '否（协议转换）');
    } finally {
      await fake.close();
    }
  });
});

// ── 报告级集成：顶层 channel 必须非空且能一眼看出官 Key ───────────────────────────

describe('报告顶层 channel：GPT 官方 / 第三方 / 兼容通道', () => {
  for (const [mode, expected] of [
    ['official', { key: 'official', label: 'OpenAI 官方 API Key', short: '官方 Key', tone: 'ok', kind: 'gpt' }],
    ['responses-only', { key: 'official', label: 'OpenAI 官方 API Key', short: '官方 Key', tone: 'ok', kind: 'gpt' }],
    ['softland', { key: 'unofficial', short: '非官方', tone: 'warn', kind: 'gpt' }],
    ['chat-only', { key: 'convert', short: '协议转换', tone: 'warn', kind: 'gpt' }],
    ['azure', { key: 'azure', label: 'Azure OpenAI', short: 'Azure', tone: 'warn', kind: 'gpt' }],
  ]) {
    it(`${mode} → 顶层 channel=${expected.key}`, async () => {
      const fake = await startFakeGpt(mode);
      try {
        const r = await runAudit({ baseUrl: `${fake.origin}/v1`, apiKey: 'test-key', model: 'gpt-5.5', suite: 'quick', groups: ['connect'], allowPrivate: true, oracle: true, concurrency: 4 });
        assert.equal(r.status, 'done');
        assert.ok(r.channel, '报告顶层 channel 不能为空');
        assert.equal(r.channel.kind, expected.kind);
        assert.equal(r.channel.key, expected.key);
        assert.equal(r.channel.short, expected.short);
        assert.equal(r.channel.tone, expected.tone);
        if (expected.label) assert.equal(r.channel.label, expected.label);
        assert.ok(r.channel.confidence && r.channel.confidenceLabel);
        // 渠道探针与通用兜底都在报告里
        const gpt = r.probes.find((p) => p.id === 'channel.gpt');
        assert.ok(gpt?.channel, 'channel.gpt 必须带 channel 对象');
        assert.equal(gpt.channel.key, expected.key);
        const generic = r.probes.find((p) => p.id === 'channel.generic');
        assert.equal(generic.status, 'info');
        assert.ok(generic.channel);
        // 顶层 channel 优先专用探针，不被 generic 覆盖
        assert.notEqual(r.channel.kind, 'generic');
      } finally {
        await fake.close();
      }
    });
  }

  it('official + responses-only：检测自动探测到 Responses 协议，仍判官方 Key，诚实站满分', async () => {
    const fake = await startFakeGpt('responses-only');
    try {
      const r = await runAudit({ baseUrl: `${fake.origin}/v1`, apiKey: 'test-key', model: 'gpt-5.5', suite: 'quick', groups: ['connect'], allowPrivate: true, oracle: true, concurrency: 4 });
      assert.equal(r.target.protocol, 'openai-responses');
      assert.deepEqual([r.channel.kind, r.channel.key, r.channel.label], ['gpt', 'official', 'OpenAI 官方 API Key']);
      const gpt = r.probes.find((p) => p.id === 'channel.gpt');
      assert.deepEqual([gpt.status, gpt.channel.key, gpt.channel.channelMode], ['pass', 'official', 'official_api']);
      // connect 维度里没有失败项，诚实站不被误杀
      assert.ok(r.probes.filter((p) => p.group === 'connect').every((p) => ['pass', 'info', 'skip'].includes(p.status)));
    } finally {
      await fake.close();
    }
  });

  it('softland：顶层 channel 判非官方，报告降为存在疑点（不是 trusted）', async () => {
    const fake = await startFakeGpt('softland');
    try {
      const r = await runAudit({ baseUrl: `${fake.origin}/v1`, apiKey: 'test-key', model: 'gpt-5.5', suite: 'quick', groups: ['connect'], allowPrivate: true, oracle: true, concurrency: 4 });
      assert.equal(r.channel.key, 'unofficial');
      assert.ok(r.findings.some((f) => /软着陆/.test(f.text)));
      assert.notEqual(r.verdict.level, 'trusted');
      assert.ok(r.score.total < 100);
    } finally {
      await fake.close();
    }
  });
});

// ── 通用兜底 judgeGeneric / 渠道选择 ───────────────────────────────────────────

describe('judgeGeneric：没有专项鉴定的模型也能报告渠道，且不伪造官 Key', () => {
  it('Gemini 原生协议通道', () => {
    const v = judgeGeneric({ protocol: 'gemini', vendor: 'google', vendorLabel: 'Google Gemini', familyLabel: 'Gemini 3.5 Flash', id: 'abc123', headers: ['server-timing'], host: 'generativelanguage.googleapis.com' });
    assert.deepEqual([v.key, v.label, v.short, v.tone, v.confidence, v.status], ['generic', 'Gemini 原生协议通道', 'Gemini', 'muted', 'none', 'unknown']);
    assert.equal(row(v, 'official'), '未做原厂鉴定');
    assert.equal(row(v, 'protocol'), 'Gemini');
    assert.equal(row(v, 'host'), '官方域名');
  });

  it('OpenAI 兼容通道（未做原厂鉴定）：第三方特征头标 warn，但不判官方 Key', () => {
    const v = judgeGeneric({ protocol: 'openai-chat', vendor: 'openai', vendorLabel: 'OpenAI', requestedModel: 'gpt-5.5', id: 'chatcmpl-abc', headers: ['x-openrouter-request-id'], host: 'openrouter.ai' });
    assert.equal(v.key, 'generic');
    assert.match(v.label, /OpenAI 兼容通道（未做原厂鉴定/);
    assert.ok(v.label.includes('OpenRouter'));
    assert.equal(v.tone, 'warn');
    assert.equal(row(v, 'official'), '未做原厂鉴定');
    assert.equal(row(v, 'third'), 'OpenRouter');
    assert.equal(row(v, 'host'), '非官方域名');
    assert.equal(v.thirdParty.name, 'OpenRouter');
  });

  it('没有任何协议特征 → 无法判定', () => {
    const v = judgeGeneric({});
    assert.equal(v.key, 'generic');
    assert.equal(v.label, '无法判定（未取得协议与响应特征）');
    assert.equal(v.confidence, 'none');
  });

  it('channelOf 优先专用渠道，其次 generic；fallbackChannel 在无渠道探针时兜底', () => {
    const generic = { status: 'info', channel: { kind: 'generic', key: 'generic', label: 'OpenAI 兼容通道（未做原厂鉴定）', short: 'OpenAI 兼容', tone: 'muted', confidence: 'none', confidenceLabel: '—' } };
    const gpt = { status: 'info', channel: { kind: 'gpt', key: 'convert', label: '协议转换 / 兼容通道（未开放 Responses 原生协议）', short: '协议转换', tone: 'warn', confidence: 'medium', confidenceLabel: '中' } };
    assert.equal(channelOf([generic, gpt]).kind, 'gpt');
    assert.equal(channelOf([generic]).kind, 'generic');
    assert.equal(channelOf([{ status: 'skip', channel: gpt.channel }]), null);
    // 没有任何渠道探针（例如只选了别的维度）→ fallback 也要给出 channel
    const client = { model: 'claude-opus-5-5', protocol: 'anthropic', info: { host: 'api.anthropic.com' } };
    const fb = fallbackChannel(client, { vendor: 'anthropic', vendorLabel: 'Anthropic Claude', label: 'Claude Opus 5.5' }, null, 'anthropic');
    assert.deepEqual([fb.kind, fb.key, fb.label, fb.short], ['generic', 'generic', 'Anthropic Messages 原生协议通道', 'Anthropic']);
    assert.equal(fallbackChannel({ model: 'x', protocol: null, info: { host: null } }, { vendor: 'unknown' }, null, null).label, '无法判定（未取得协议与响应特征）');
  });

  it('任何厂商 / 任何套餐都会被选中一个渠道探针（generic 兜底覆盖全部）', () => {
    for (const suite of ['quick', 'standard', 'deep']) {
      for (const model of ['claude-opus-5-5', 'gpt-5.5', 'deepseek-v4-flash', 'kimi-k2.5', 'gemini-3.5-flash', 'glm-4.5', 'qwen-max']) {
        const ids = selectProbes(suite).map((p) => p.id);
        assert.ok(ids.includes('channel.generic'), `${suite}/${model} 缺少 channel.generic`);
      }
    }
    const quick = selectProbes('quick').map((p) => p.id);
    assert.ok(quick.includes('channel.gpt'));
    assert.ok(!quick.includes('channel.kimi'), 'Kimi KVV 较重，不进 quick，由 generic 兜底');
    for (const suite of ['standard', 'deep']) {
      const ids = selectProbes(suite).map((p) => p.id);
      assert.ok(ids.includes('channel.gpt') && ids.includes('channel.kimi') && ids.includes('channel.deepseek') && ids.includes('channel.claude'));
      assert.ok(ids.indexOf('channel.generic') > ids.indexOf('channel.kimi'), 'generic 必须排在专用渠道之后');
    }
  });
});

// ── mock 诚实站：GPT 官方路径端到端 ────────────────────────────────────────────

describe('mock 诚实站上的 GPT', () => {
  let mock;
  before(async () => {
    mock = await startMockRelay();
  });
  after(async () => {
    await mock.close();
  });

  it('quick 全套：GPT 判为官方 API Key，报告 100 分 trusted，channel 非空', async () => {
    const r = await runAudit({ baseUrl: mock.url('honest'), apiKey: 'mock-key', model: 'gpt-5.5', suite: 'quick', allowPrivate: true, oracle: true, concurrency: 6 });
    assert.deepEqual([r.status, r.score.total, r.verdict.level], ['done', 100, 'trusted']);
    assert.deepEqual([r.channel.kind, r.channel.key, r.channel.label], ['gpt', 'official', 'OpenAI 官方 API Key']);
    const ch = r.probes.find((p) => p.id === 'channel.gpt').channel;
    assert.deepEqual([ch.key, ch.channelMode, ch.confidence], ['official', 'official_api', 'high']);
    assert.deepEqual(ch.rows.map((x) => [x.label, x.value]), [['官方 Key', '是'], ['Responses 原生协议', '是'], ['结构校验', '3/3'], ['参数透传', '拒收（1P）'], ['服务档位', '未回显'], ['第三方特征', '未发现']]);
    // 通用兜底也跑到了，但不抢顶层 channel
    assert.equal(r.probes.find((p) => p.id === 'channel.generic').status, 'info');
  });
});

// ── 与报告 UI（report-extra.mjs）的渠道字段兼容 ─────────────────────────────────
// 报告 UI 的 channelView / channelOfficial 会同时读报告顶层 report.channel 与 probe.channel；
// 这里锁定：渠道对象字段 + status 词表能让 UI 正确标出"官方 Key / 非官 Key / 无法判定"。

describe('与报告 UI 的渠道字段兼容', () => {
  const CONF = { high: '高', medium: '中', low: '低', none: '—' };
  const wrap = (kind, v) => ({ kind, title: '渠道', key: v.key, label: v.label, short: v.short, tone: v.tone, confidence: v.confidence, confidenceLabel: CONF[v.confidence] ?? '—', summary: v.summary, rows: v.rows, evidence: v.evidence, scores: v.scores, caveat: 'caveat', checks: v.checks, status: v.status, channelMode: v.channelMode, serviceTier: v.serviceTier });
  const reportOf = (ch) => ({
    status: 'done',
    probes: [{ id: `channel.${ch.kind}`, status: 'pass', channel: ch }],
    // 顶层 channel 实际只有摘要字段（runner.channelOf 的输出），没有 rows / checks
    channel: { kind: ch.kind, key: ch.key, label: ch.label, short: ch.short, tone: ch.tone, confidence: ch.confidence, confidenceLabel: ch.confidenceLabel, status: ch.status, channelMode: ch.channelMode, serviceTier: ch.serviceTier, thirdParty: ch.thirdParty },
  });
  const viewOf = (ch) => {
    const view = channelView(reportOf(ch));
    return { view, off: channelOfficial(view), sum: checkSummary(view.checks) };
  };
  const gptOfficialFacts = { wire: { state: 'pass', inputTokens: 18 }, input: { state: 'pass' }, protocol: { state: 'pass' }, param: { state: 'rejected' }, headers: [], serviceTier: 'default' };
  const kimiBase = { modelGeneration: 'k2.5+', paramBounds: { state: 'rejected', strict: 3, answered: 3, bad200: 0 }, immutable: { state: 'official_1p', rejected: 2, accepted: 0 }, toolName128: { state: 'pass' }, schemaPattern: { state: 'pass' }, responseFormat: { state: 'pass' } };
  const dsBase = { headers: [], id: '88beaa90-17fd-45fc-939c-2ef75e2d913c', requestedModel: 'deepseek-v4-flash', returnedModel: 'deepseek-v4-flash', usage: { prompt_tokens: 2000, completion_tokens: 20, total_tokens: 2020, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 2000 }, fingerprint: 'e72d3c7f663d3e1383b00b3884cb4501', jsonKeys: ['id', 'object'], cache: { state: 'hit', via: 'deepseek', tokens: 1984, note: '' }, reasoning: { state: 'field' }, errors: [] };

  it('GPT 官方：UI 标“官方 Key”，逐项校验 3 硬项全过 + 参考项 + 跳过项', () => {
    const ch = wrap('gpt', judgeGPT(gptOfficialFacts));
    const { view, off, sum } = viewOf(ch);
    assert.equal(view.missing, false);
    assert.equal(view.source, 'probe');
    assert.equal(off.official, true);
    assert.deepEqual([off.tag, off.tone], ['官方 Key', 'ok']);
    assert.deepEqual([sum.hard, sum.hardPass], [3, 3]);
    assert.equal(sum.soft, 3, 'param_passthrough / service_tier / 第三方特征头是参考项');
    assert.equal(sum.skipped, 0);
    assert.equal(view.channelMode, 'official_api');
    assert.equal(view.serviceTier, 'default');
    assert.equal(view.rows.length, 6);
    assert.ok(view.checks.every((c) => c.title && c.name));
    assert.equal(view.rows.find((r) => r.key === 'official').value, '是');
  });

  it('GPT Azure / 第三方 / 协议转换：UI 标“非官 Key”（warn），不是官方 Key；软着陆（bad）', () => {
    for (const [facts, key] of [
      [{ ...gptOfficialFacts, headers: ['apim-request-id'], serviceTier: null }, 'azure'],
      [{ ...gptOfficialFacts, headers: ['x-openrouter-request-id'], serviceTier: null }, 'thirdparty'],
      [{ wire: { state: 'unsupported' }, input: { state: 'skip' }, protocol: { state: 'skip' }, param: { state: 'unknown' }, headers: [] }, 'convert'],
    ]) {
      const { off } = viewOf(wrap('gpt', judgeGPT(facts)));
      assert.equal(off.official, false, key);
      assert.equal(off.tone, 'warn', key);
      assert.match(off.tag, /非官/, key);
    }
    const soft = viewOf(wrap('gpt', judgeGPT({ ...gptOfficialFacts, input: { state: 'softland' }, protocol: { state: 'softland' }, param: { state: 'stripped' }, serviceTier: null })));
    assert.equal(soft.off.official, false);
    assert.match(soft.off.tag, /非官/);
    assert.ok(['warn', 'bad'].includes(soft.off.tone));
    assert.deepEqual([soft.sum.hardPass, soft.sum.hard], [1, 3]);
  });

  it('Kimi：官方 1P → 官方 Key；开源 3P / 软着陆 → 非官方（warn，不按掺水重罚）', () => {
    const off = viewOf(wrap('kimi', judgeKimi(kimiBase))).off;
    assert.deepEqual([off.official, off.tag], [true, '官方 Key']);
    const p3 = viewOf(wrap('kimi', judgeKimi({ ...kimiBase, immutable: { state: 'opensource_3p', rejected: 0, accepted: 2 } })));
    assert.equal(p3.off.official, false);
    assert.equal(p3.off.tone, 'warn');
    assert.match(p3.off.tag, /非官/);
    assert.equal(p3.view.channelMode, '');
    const sl = viewOf(wrap('kimi', judgeKimi({ ...kimiBase, paramBounds: { state: 'softland', strict: 0, answered: 3, bad200: 3 } })));
    assert.equal(sl.off.official, false);
    assert.match(sl.off.tag, /非官/);
    assert.ok(['warn', 'bad'].includes(sl.off.tone));
    assert.equal(sl.view.statusLabel, '非官方');
  });

  it('DeepSeek 官方 → 官方 Key；第三方托管 → 非官方（warn）；generic → 未鉴定/无法判定', () => {
    assert.equal(viewOf(wrap('deepseek', judgeDeepSeek(dsBase))).off.official, true);
    const tp = viewOf(wrap('deepseek', judgeDeepSeek({ ...dsBase, id: 'chatcmpl-abc', usage: { prompt_tokens: 2000 }, fingerprint: '', cache: { state: 'miss', via: null, tokens: 0, note: '' }, reasoning: { state: 'inline' } })));
    assert.equal(tp.off.official, false);
    assert.equal(tp.off.tone, 'warn');
    assert.match(tp.off.tag, /非官/);
    const gen = viewOf(wrap('generic', judgeGeneric({ protocol: 'gemini', id: 'abc' })));
    assert.equal(gen.off.official, false);
    assert.equal(gen.off.tone, 'muted');
    assert.match(gen.off.tag, /未鉴|无法判定/);
  });
});
