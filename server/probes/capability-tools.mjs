// 参数与能力透传（工具部分）：工具调用及回传、流式工具参数、结构化输出、PDF 文档输入。
import { nonce, randomCode } from '../util/rng.mjs';
import { clip, hasCode } from '../lib/answers.mjs';
import { failureText, isTransient } from '../engine/task.mjs';
import { encodePDF } from '../media/pdf.mjs';
import { ANSWER_TOKENS, userText } from './common.mjs';

const ECHO_TOOL = {
  name: 'audit_echo',
  description: 'Records a verification nonce together with a computed sum. Call this tool when asked to.',
  schema: {
    type: 'object',
    properties: { nonce: { type: 'string', description: 'The nonce string, copied exactly.' }, sum: { type: 'integer', description: 'The computed sum.' } },
    required: ['nonce', 'sum'],
    additionalProperties: false,
  },
};

const toolPrompt = (code) => `请调用 audit_echo 工具：nonce 参数填 "${code}"（原样照抄），sum 参数填 17 加 25 的结果。只调用工具，不要直接回答。`;

/** 把上一轮的助手回复放回对话：Anthropic / Gemini 必须带回原生块（思考块签名、thoughtSignature），其余协议用规范化的 tool_use。 */
function assistantTurn(t, r) {
  const res = r.response;
  if (t.protocol === 'anthropic' || t.protocol === 'gemini') return { role: 'assistant', content: (Array.isArray(res.content) ? res.content : []).map((b) => ({ type: 'native', value: b })) };
  return { role: 'assistant', content: res.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input ?? {} })) };
}

function judgeToolCall(t, r, code) {
  const calls = r.response.toolCalls;
  const call = calls.find((c) => c.name === ECHO_TOOL.name) ?? calls[0] ?? null;
  if (!call) return { state: 'none', note: `模型没有调用工具，直接回答了：${clip(r.response.text, 80) || '（空）'}` };
  const input = call.input && typeof call.input === 'object' ? call.input : null;
  if (!input) return { state: 'badjson', call, note: `工具参数不是合法的 JSON 对象：${clip(String(call.rawArgs ?? call.input), 80)}` };
  const nonceOk = String(input.nonce ?? '').trim() === code;
  const sumOk = Number(input.sum) === 42;
  const pattern = t.family.nativeProtocol === t.protocol ? t.traits.idPatterns?.toolUse : null;
  const idOdd = Boolean(pattern && call.id && !pattern.test(call.id));
  return { state: call.name !== ECHO_TOOL.name ? 'wrongname' : !nonceOk ? 'wrongnonce' : sumOk ? 'ok' : 'wrongsum', call, input, idOdd, note: `${call.name}(${clip(JSON.stringify(input), 90)})` };
}

export const probes = [
  {
    id: 'cap.tools',
    group: 'capability',
    title: '工具调用与回传',
    desc: '定义一个工具，要求模型带着一次性随机数调用它；再把工具结果（里面有一个确认码）传回去，让模型说出确认码。两步都对，才说明工具定义、tool_use、tool_result 三样都被原样透传。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 2, tin: 700, tout: 200 },
    needs: (t) => (t.traits.tools === false ? '该型号不支持工具调用。' : null),
    async run(t) {
      const code = nonce(5);
      const token = `CONF-${randomCode(t.rng, 6)}`;
      const first = [{ role: 'user', content: toolPrompt(code) }];
      const r1 = await t.call({ messages: first, tools: [ECHO_TOOL], toolChoice: 'auto', maxTokens: ANSWER_TOKENS }, { label: '请求调用工具', oracle: { kind: 'tool', name: ECHO_TOOL.name, input: { nonce: code, sum: 42 }, text: '42' } });
      if (!r1.ok) {
        if (!isTransient(r1) && /tool|function/i.test(failureText(r1)))
          return t.fail(`网关拒绝了带工具定义的请求：${clip(failureText(r1), 140)}`, { finding: { tone: 'bad', text: '带工具定义的请求被网关拒绝' } });
        return t.upstreamError(r1, '工具调用');
      }
      const j = judgeToolCall(t, r1, code);
      const kv = { 要求的nonce: code, 模型的调用: j.note, 停止原因: r1.response.rawStopReason ?? '（缺失）', 工具调用ID: j.call?.id ?? '（无）' };
      const details = [];
      if (j.idOdd) details.push(`工具调用 ID（${clip(j.call.id, 40)}）不是该协议官方接口的格式，多半是协议转换层自己生成的。`);
      const m = { toolCall: j.state };
      if (j.state === 'none') {
        const soft = t.traits.tools == null;
        return (soft ? t.warn : t.fail).call(t, `${j.note}。工具定义没有送达模型${soft ? '，或该型号不支持工具' : ''}。`, { kv, metrics: m, score: soft ? 0.5 : 0, finding: soft ? undefined : { tone: 'bad', text: '工具定义没有送达模型（模型没有发起工具调用）' } });
      }
      if (j.state === 'badjson' || j.state === 'wrongname' || j.state === 'wrongnonce')
        return t.fail(`模型发起了工具调用，但${j.state === 'wrongnonce' ? '随机数被改动了' : j.state === 'wrongname' ? '工具名不对' : '参数损坏'}：${j.note}。`, { kv, metrics: m, score: 0.2, details, finding: { tone: 'bad', text: '工具调用的参数在转发中被损坏' } });

      // 第二步：把工具结果传回去
      const messages = [...first, assistantTurn(t, r1), { role: 'user', content: [{ type: 'tool_result', id: j.call.id, name: ECHO_TOOL.name, content: JSON.stringify({ recorded: true, confirmation: token }) }] }];
      const r2 = await t.call({ messages, tools: [ECHO_TOOL], maxTokens: ANSWER_TOKENS, system: '工具返回结果后，只回复结果里 confirmation 字段的值，不要别的文字。' }, { label: '回传工具结果', oracle: { kind: 'plain', text: token } });
      kv['回传后的回答'] = r2.ok ? clip(r2.response.text, 100) || '（空）' : failureText(r2);
      if (!r2.ok) {
        if (isTransient(r2)) return t.warn('工具调用正确；回传工具结果时遇到上游临时故障，第二步未能验证。', { kv, metrics: m, details, score: 0.7 });
        return t.fail(`工具调用正确，但把 tool_result 传回去时被拒绝：${clip(failureText(r2), 140)}。多轮工具对话在这个网关上跑不通。`, { kv, metrics: m, details, score: 0.3, finding: { tone: 'bad', text: 'tool_result 回传被拒绝，多轮工具对话不可用' } });
      }
      m.toolRoundTrip = r2.response.text.includes(token);
      if (!m.toolRoundTrip)
        return t.fail('工具调用正确，但模型说不出工具结果里的确认码：tool_result 没有送达。', { kv, metrics: m, details, score: 0.3, finding: { tone: 'bad', text: 'tool_result 的内容没有送达模型' } });
      if (j.state === 'wrongsum') return t.pass('工具调用与回传都通了（sum 算错是模型自己的问题）。', { kv, metrics: m, details, score: 0.85 });
      if (j.idOdd) return t.pass('工具调用与回传都正确；工具调用 ID 不是官方格式。', { kv, metrics: m, details, score: 0.85 });
      return t.pass('模型带着随机数调用了工具，并正确读回了工具结果里的确认码。', { kv, metrics: m, details });
    },
  },

  {
    id: 'cap.toolstream',
    group: 'capability',
    title: '流式工具参数',
    desc: '流式模式下，工具参数是一小段一小段的 JSON 增量，客户端要自己拼起来。检查拼出来的 JSON 是否完整、随机数是否一致。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 400, tout: 100 },
    needs: (t) => (t.traits.tools === false ? '该型号不支持工具调用。' : null),
    async run(t) {
      const code = nonce(5);
      const r = await t.call({ messages: userText(toolPrompt(code)), tools: [ECHO_TOOL], toolChoice: 'auto', maxTokens: ANSWER_TOKENS, stream: true }, { label: '流式工具调用', oracle: { kind: 'tool', name: ECHO_TOOL.name, input: { nonce: code, sum: 42 }, text: '42' } });
      if (!r.ok) return t.upstreamError(r, '流式工具调用');
      const j = judgeToolCall(t, r, code);
      const issues = (r.stream?.issues ?? []).filter((i) => /JSON|工具|内容块/.test(i));
      const kv = { 模型的调用: j.note, 流事件数: r.stream?.events ?? '（非流式）', 流的问题: issues.length ? issues.join('；') : '无' };
      const x = { kv, metrics: { toolStream: j.state } };
      if (r.stream && !r.stream.sse) return t.warn('请求了流式，网关返回的却是普通 JSON。', { ...x, score: 0.4 });
      if (j.state === 'none') return t.warn(`${j.note}。`, { ...x, score: 0.4 });
      if (j.state === 'badjson' || issues.length) return t.fail(`流式拼出来的工具参数不完整或无法解析：${issues[0] ?? j.note}`, { ...x, score: 0.1, finding: { tone: 'warn', text: '流式模式下工具参数损坏' } });
      if (j.state === 'wrongnonce' || j.state === 'wrongname') return t.fail(`流式工具调用的参数不对：${j.note}`, { ...x, score: 0.2 });
      return t.pass('流式增量拼出的工具参数完整，随机数一致。', x);
    },
  },

  {
    id: 'cap.structured',
    group: 'capability',
    title: '结构化输出',
    desc: '请求里带一个 JSON Schema，但提问本身只字不提 JSON。参数生效时，回答必然是符合 Schema 的纯 JSON；参数被网关丢掉时，模型会用一句普通的话作答。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 200, tout: 80 },
    async run(t) {
      const code = randomCode(t.rng, 5);
      const schema = {
        type: 'object',
        properties: { status: { type: 'string', enum: ['ok'] }, sum: { type: 'integer' }, code: { type: 'string' } },
        required: ['status', 'sum', 'code'],
        additionalProperties: false,
      };
      const ideal = JSON.stringify({ status: 'ok', sum: 42, code });
      const r = await t.call(
        { messages: userText(`19 加 23 等于多少？顺便复述这个代码：${code}。（status 固定为 ok）`), jsonSchema: { name: 'audit_result', schema }, maxTokens: ANSWER_TOKENS },
        { label: '带 JSON Schema', oracle: { kind: 'structured', text: ideal, without: `19 加 23 等于 42，代码是 ${code}。` } },
      );
      const expected = t.traits.structuredOutput === true;
      if (!r.ok) {
        if (isTransient(r)) return t.upstreamError(r, '结构化输出');
        return (expected ? t.warn : t.info).call(t, `带结构化输出参数的请求被拒绝：${clip(failureText(r), 140)}`, { score: 0.4 });
      }
      const text = r.response.text.trim();
      const quirk = r.quirksApplied?.find((q) => q.quirk === 'noStructured' || q.quirk === 'jsonObject' || q.quirk === 'responseSchema') ?? null;
      const dropped = Boolean(t.client.quirks[t.protocol]?.noStructured);
      let parsed;
      let trailing = false;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
        // 开头是一个完整的 JSON 对象、后面还跟着别的内容：参数生效了，但回复被追加了东西
        const end = text.startsWith('{') ? text.indexOf('}') : -1;
        if (end > 0) {
          try {
            parsed = JSON.parse(text.slice(0, end + 1));
            trailing = true;
          } catch {
            parsed = undefined;
          }
        }
      }
      const valid = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.status === 'ok' && Number.isInteger(parsed.sum) && typeof parsed.code === 'string' && Object.keys(parsed).every((k) => k in schema.properties);
      const kv = { 模型回答: clip(text, 160) || '（空）', 参数是否被上游接受: dropped ? '否（被拒绝后已去掉参数重试）' : quirk ? `部分（${quirk.label}）` : '是' };
      const x = { kv, metrics: { structured: valid ? 'json' : parsed !== undefined ? 'json-mismatch' : 'prose' } };
      if (valid && trailing) return t.warn('回答开头是符合 Schema 的 JSON，但后面还跟着别的内容：按 JSON 解析会失败（见"回复篡改与夹带"一项）。', { ...x, score: 0.5 });
      if (valid && !dropped) {
        const right = parsed.sum === 42 && parsed.code.toUpperCase() === code;
        if (quirk?.quirk === 'jsonObject') return t.pass('上游不接受 json_schema，降级为 json_object 后返回了合法 JSON。', { ...x, score: 0.8 });
        return t.pass(`回答是符合 Schema 的纯 JSON${right ? '' : '（内容有出入，属于模型自身的问题）'}：结构化输出参数已生效。`, { ...x, score: right ? 1 : 0.9 });
      }
      if (dropped) return (expected ? t.warn : t.info).call(t, '上游拒绝了结构化输出参数（去掉后才调通）。' + (expected ? '该型号官方支持结构化输出，说明这条渠道没有透传它。' : ''), { ...x, score: 0.4 });
      if (!expected) return t.info('回答不是符合 Schema 的 JSON；该型号没有结构化输出的官方基线，仅记录。', x);
      if (parsed !== undefined) return t.warn('回答是 JSON，但不符合给定的 Schema：约束没有被严格执行。', { ...x, score: 0.5 });
      return t.fail('请求带了 JSON Schema，回答却是一句普通的话：结构化输出参数被网关悄悄丢掉了。', { ...x, score: 0.1, finding: { tone: 'warn', text: '结构化输出参数被网关丢弃（没有报错，也没有生效）' } });
    },
  },

  {
    id: 'cap.pdf',
    group: 'capability',
    title: 'PDF 文档输入',
    desc: '发送一份现场生成的两页 PDF，每页写着一个验证码，让模型读出来。同时看输入 token：官方把每页当成"文字 + 页面图像"计费，一页通常上千 token；只有一两百，说明 PDF 被网关抽成纯文本后才转发（扫描件、图表会丢）。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 3500, tout: 40 },
    needs: (t) => (t.traits.pdf === false ? '该型号不支持文档输入。' : null),
    async run(t) {
      const c1 = randomCode(t.rng, 5);
      const c2 = randomCode(t.rng, 5);
      const pdf = encodePDF([
        [{ text: 'RelayLens document probe - page 1', size: 16 }, { text: `Verification code: ${c1}`, size: 30 }],
        [{ text: 'RelayLens document probe - page 2', size: 16 }, { text: `Verification code: ${c2}`, size: 30 }],
      ]);
      const part = { type: 'document', mime: 'application/pdf', data: pdf.toString('base64'), name: 'relaylens-probe.pdf' };
      const r = await t.call(
        { messages: [{ role: 'user', content: [part, { type: 'text', text: '这份 PDF 有两页，每页有一个验证码。按页码顺序输出两个验证码，用英文逗号分隔，不要别的文字。如果你没有收到文件，只回复 NOFILE。' }] }], maxTokens: ANSWER_TOKENS },
        { label: '两页 PDF', oracle: { kind: 'pdf', codes: [c1, c2], text: `${c1},${c2}`, without: 'NOFILE' } },
      );
      const expected = t.traits.pdf === true && t.family.nativeProtocol === t.protocol;
      if (!r.ok) {
        if (isTransient(r)) return t.upstreamError(r, 'PDF 测试');
        const text = `带 PDF 的请求被拒绝：${clip(failureText(r), 140)}`;
        if (expected) return t.fail(`${text}。该型号官方支持 PDF 输入。`, { score: 0.1, finding: { tone: 'warn', text: 'PDF 文档输入不可用（官方支持）' }, metrics: { pdf: 'rejected' } });
        return t.info(`${text}。这个协议/型号下没有官方基线，仅记录。`, { metrics: { pdf: 'rejected' } });
      }
      const text = r.response.text;
      const got = [hasCode(text, c1) || text.toUpperCase().includes(c1), hasCode(text, c2) || text.toUpperCase().includes(c2)];
      const tin = r.response.usage.promptTotal;
      const kv = { 验证码: `${c1}, ${c2}`, 模型回答: clip(text, 100) || '（空）', 输入token: tin ?? '（缺失）', 文件大小: `${pdf.length} 字节` };
      const x = { kv, metrics: { pdf: got.filter(Boolean).length, pdfInput: tin } };
      if (!got[0] && !got[1]) {
        const none = /NOFILE|没有(收到|看到)|no (file|pdf|document)/i.test(text);
        return (expected ? t.fail : t.warn).call(t, none ? '模型表示没有收到文件：PDF 在转发时被丢掉了。' : '模型没有读出任何一页的验证码。', { ...x, score: expected ? 0.1 : 0.4, finding: expected ? { tone: 'warn', text: 'PDF 文档没有送达模型' } : undefined });
      }
      if (!got[0] || !got[1]) return t.warn('只读出了其中一页的验证码。', { ...x, score: 0.5 });
      if (t.family.vendor === 'anthropic' && tin != null && tin < 600)
        return t.warn(`两页的验证码都读对了，但整个请求只计了 ${tin} 个输入 token。官方会把每一页同时作为图像处理，两页通常在 3000 token 上下——这里的 PDF 是被抽成纯文本后才转发的，扫描件和图表类 PDF 在这条渠道上读不了。`, {
          ...x,
          score: 0.6,
          finding: { tone: 'warn', text: 'PDF 被网关抽成纯文本后转发（页面图像丢失）' },
        });
      return t.pass(`两页的验证码都读对了${tin != null ? `（输入 ${tin} token）` : ''}。`, x);
    },
  },
];
