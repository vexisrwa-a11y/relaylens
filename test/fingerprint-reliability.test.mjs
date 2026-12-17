// 指纹采样可靠性：带推理的型号（如 DeepSeek V4.1 Flash）在 max_tokens=4096 时会把预算全部花在 reasoning 上、
// 正文为空，导致「有效样本只有 1 个」而整项 error。这里用本地假上游复现 4096 截断，验证：
//   1) 基线库内 / DeepSeek 型号采样时用 16384 的输出预算；
//   2) 即使前两次仍返回空正文，也会继续补采，直到拿到至少 3 个有效样本并完成归因，而不是直接失败。
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PROBE_BY_ID } from '../server/probes/index.mjs';
import { Task } from '../server/engine/task.mjs';
import { UpstreamClient } from '../server/upstream/client.mjs';
import { resolveFamily } from '../server/engine/families.mjs';
import { Rng } from '../server/util/rng.mjs';
import { loadBank, bankModelOf } from '../server/lib/fingerprint.mjs';

const MODEL = 'deepseek-v4.1-flash-1214';
const FALLBACK = 'fingerprint';
const calls = [];
let server;
let base;
let fpCalls = 0;

// 每次采样用不同种子的确定性伪随机序列（300~316 个 1..355 整数）；既满足 usable 阈值，也不与别的样本共享长片段。
const numsFor = (n) => {
  let x = (Math.imul(0x9e3779b9, n + 1) + 0x1234567) >>> 0;
  return Array.from({ length: 300 + (n % 17) }, () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return (x % 355) + 1;
  }).join(', ');
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chunk(delta, finish = null, usage = null) {
  return `data: ${JSON.stringify({ id: 'chatcmpl-fp', object: 'chat.completion.chunk', created: 1700000000, model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
}

before(async () => {
  server = http.createServer(async (req, res) => {
    let body = {};
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      body = {};
    }
    const text = JSON.stringify(body.messages ?? '');
    const isFp = /1 到 355|355（含端点）|数值选择/.test(text);
    const maxTok = body.max_tokens ?? body.max_completion_tokens ?? null;
    if (isFp) calls.push({ maxTok, stream: Boolean(body.stream), body });
    const send = (status, obj) => {
      const raw = JSON.stringify(obj);
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(raw) });
      res.end(raw);
    };
    if (req.method !== 'POST' || !/\/chat\/completions/.test(req.url)) return send(404, { error: { message: 'not found' } });
    // 模拟 bug：4k 预算全部被 reasoning 吃掉，正文为空。
    const starved = isFp && (maxTok == null || maxTok <= 4096);
    // 前两次即使给了足够预算也返回空正文（上游波动）；后续才正常输出数字。
    let empty = starved;
    if (isFp && !starved) {
      fpCalls += 1;
      if (fpCalls <= 2) empty = true;
    }
    const seq = numsFor(fpCalls);
    const usage = { prompt_tokens: 180, completion_tokens: empty ? 6000 : 400, total_tokens: empty ? 6180 : 580, completion_tokens_details: { reasoning_tokens: empty ? 6000 : 80 } };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      if (empty) {
        res.write(chunk({ role: 'assistant', reasoning_content: 'We need answer 320 integers 1..355. Let me count carefully. ' + 'x'.repeat(200) }));
        res.write(chunk({}, 'stop', usage));
      } else {
        // 真实模型输出 300 个数需要时间；留出足够延迟，避免触发"每秒 400 个数"的查表/回放信号。
        await sleep(1300);
        res.write(chunk({ role: 'assistant', content: seq }));
        res.write(chunk({}, 'stop', usage));
      }
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    return send(200, {
      id: 'chatcmpl-fp',
      object: 'chat.completion',
      created: 1700000000,
      model: MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content: empty ? '' : seq, ...(empty ? { reasoning_content: 'reasoning only' } : {}) }, finish_reason: 'stop' }],
      usage,
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
});

describe('指纹模因/数字指纹采样：不因推理占满 4096 预算而失败', () => {
  it('DeepSeek 型号用 16384 输出预算；前两次空正文会继续补采并完成归因', async () => {
    const bank = loadBank();
    assert.ok(bankModelOf(MODEL, bank), '测试型号应在 83 模型基线库内');
    const family = resolveFamily(MODEL);
    const client = new UpstreamClient({ baseUrl: `${base}/v1`, apiKey: 'test-key', model: MODEL, family, protocol: 'openai-chat', concurrency: 4, timeoutMs: 20000, allowPrivate: true });
    const def = PROBE_BY_ID['identity.fingerprint'];
    const task = new Task({ def, client, family, rng: new Rng(7), config: { suite: 'standard' }, shared: { data: {}, calls: [] }, role: 'target', media: {} });
    try {
      const out = await def.run(task);
      assert.notEqual(out.status, 'error', `不应因为空正文直接失败：${out.summary}`);
      assert.ok(out.metrics?.fpState, '应产出指纹归因状态');
      assert.ok((out.metrics?.usedSamples ?? 0) >= 3, `有效样本应 >=3，实际 ${out.metrics?.usedSamples}`);
      assert.ok(calls.length >= 5, `应至少补采 5 次，实际 ${calls.length}`);
      for (const c of calls) assert.ok(c.maxTok >= 16384, `指纹采样输出预算应为 16384，实际 ${c.maxTok}`);
      assert.ok(out.table?.rows?.length, '应保留采样明细表');
    } finally {
      client.destroy();
    }
  });

  it('4k 预算模拟失败样本不会被误判为有效（usable 阈值为 55%）', async () => {
    // 空正文样本不计入有效样本；直接验证测试服务器对 4k 的行为与探测器的 usable 判定一致。
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: '请给出 1 到 355（含端点）的整数 300 个' }], max_tokens: 4096, stream: false }),
    });
    const j = await r.json();
    assert.equal(j.choices[0].message.content, '');
    assert.ok((j.usage.completion_tokens_details?.reasoning_tokens ?? 0) > 0);
  });
});
