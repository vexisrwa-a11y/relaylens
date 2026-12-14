// 流式质量维度：SSE 事件序列是否合规、是不是"攒完再吐"的假流式、流式与非流式是否一致。
import { clip, round } from '../lib/answers.mjs';
import { PROTOCOL_LABELS } from '../upstream/endpoints.mjs';
import { userText, quiet } from './common.mjs';
import { idChannel } from './identity.mjs';

const LINES = 120;
const PROMPT = `输出 1 到 ${LINES} 的全部整数，每行一个，不要任何其他文字。`;
const IDEAL = Array.from({ length: LINES }, (_, i) => i + 1).join('\n');
const numbersOf = (text) => (String(text).match(/\d+/g) ?? []).join(',');

export const probes = [
  {
    id: 'stream.sse',
    group: 'stream',
    title: 'SSE 事件序列合规',
    desc: '发起一次流式请求，逐个核对事件：是否按该协议规定的顺序出现、有没有缺少收尾事件、增量拼起来是否完整、流里是否带用量。事件序列不标准，客户端 SDK 就可能解析出错或丢内容。',
    level: 'quick',
    weight: 3,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 60, tout: 400 },
    async run(t) {
      const r = await t.call({ messages: userText(PROMPT), maxTokens: 1024, stream: true, ...quiet(t) }, { label: '流式请求', oracle: { kind: 'count', to: LINES, sep: '\n', text: IDEAL } });
      if (!r.ok) return t.upstreamError(r, '流式请求');
      const st = r.stream;
      const res = r.response;
      t.shared.data.streamSample = { stats: st?.stats ?? null, timeline: st?.deltaTimeline ?? [], sse: Boolean(st?.sse), text: res.text, usage: res.usage, model: res.model, id: res.id, stopReason: res.stopReason, totalMs: r.timing?.totalMs ?? null, ttfbMs: r.timing?.ttfbMs ?? null };
      if (!st?.sse)
        return t.fail('请求了流式输出，网关返回的却是一个普通的 JSON 响应：stream 参数被忽略，客户端只能等全部生成完才看到内容。', { metrics: { sse: false }, finding: { tone: 'bad', text: '不支持流式输出（stream 参数被忽略）' } });
      const issues = [...st.issues];
      if (st.malformedLines) issues.push(`有 ${st.malformedLines} 行不是合法的 SSE 字段`);
      if (st.interrupted) issues.push(`流被中途掐断：${st.interruptReason ?? '连接关闭'}`);
      if (!st.usageInStream) issues.push('流里没有用量信息（流式调用无法核对计费）');
      const types = [...new Set(st.eventTypes)];
      const kv = { 协议: PROTOCOL_LABELS[t.protocol], 事件总数: st.events, 内容增量数: st.stats?.chunks ?? 0, 事件类型: clip(types.join('、'), 200), 正常收尾: st.terminal ? '是' : '否', 注释行: st.comments ?? 0 };
      const complete = numbersOf(res.text).startsWith(numbersOf(IDEAL));
      if (!complete && res.stopReason !== 'max_tokens') issues.push('增量拼出来的内容不完整');
      const x = { kv, details: issues, metrics: { sse: true, sseIssues: issues.length, sseEvents: st.events }, evidence: { title: '原始事件样本', events: st.sample } };
      if (!issues.length) return t.pass(`${st.events} 个事件的顺序与结构完全符合 ${PROTOCOL_LABELS[t.protocol]} 的流式规范，正常收尾并带有用量。`, x);
      const severe = !st.terminal || st.interrupted || !complete;
      if (severe || issues.length > 3) return t.fail(`流式事件序列有 ${issues.length} 处问题：${issues.slice(0, 3).join('；')}。`, { ...x, score: severe ? 0.2 : 0.3, finding: { tone: 'warn', text: `流式事件序列不合规（${issues.length} 处）：${issues[0]}` } });
      return t.warn(`流式基本可用，但有 ${issues.length} 处不符合规范：${issues.join('；')}。`, { ...x, score: issues.length === 1 ? 0.7 : 0.5 });
    },
  },

  {
    id: 'stream.realtime',
    group: 'stream',
    title: '真假流式',
    desc: '看内容增量的到达时刻。真流式是模型边生成边吐，增量均匀地铺满整个响应时长；假流式是网关等全部生成完，再一次性（或用固定间隔人工切片）吐出来——首字要等很久，然后内容瞬间到齐。',
    level: 'quick',
    after: ['stream.sse'],
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const s = t.shared.data.streamSample;
      if (!s) return t.skip('没有可用的流式样本（见"SSE 事件序列合规"一项）。');
      if (!s.sse) return t.fail('网关没有返回流，谈不上真假流式。', { metrics: { realStream: false } });
      const st = s.stats;
      if (!st || !st.chunks) return t.warn('流里没有任何内容增量。', { score: 0.3 });
      const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
      const cps = st.spanMs > 0 ? Math.round((st.chars / st.spanMs) * 1000) : null;
      const kv = {
        首个内容增量: `${st.firstMs} ms（占总时长 ${pct(st.firstRatio)}）`,
        内容铺开的时长: `${st.spanMs} ms（占总时长 ${pct(st.spanRatio)}）`,
        总时长: `${st.totalMs} ms`,
        增量数: `${st.chunks} 个，共 ${st.chars} 字符`,
        增量间隔: `中位 ${st.gapP50Ms} ms，P95 ${st.gapP95Ms} ms，最大 ${st.gapMaxMs} ms`,
        同批到达的比例: pct(st.burstRatio),
        吞吐: cps != null ? `${cps} 字符/秒` : '—',
      };
      const chart = { type: 'stream-timeline', title: '内容到达时间线', points: s.timeline, totalMs: st.totalMs, firstMs: st.firstMs };
      const x = { kv, chart, metrics: { ttftMs: st.firstMs, streamChunks: st.chunks, spanRatio: round(st.spanRatio, 2), firstRatio: round(st.firstRatio, 2) } };
      const bad = (text, score = 0) => t.fail(text, { ...x, score, metrics: { ...x.metrics, realStream: false }, finding: { tone: 'bad', text: '假流式：内容是攒完后一次性吐出的，不是边生成边返回' } });
      if (st.chunks <= 2 && st.chars >= 150) return bad(`全部 ${st.chars} 个字符只分了 ${st.chunks} 个增量到达：这是把完整回答包装成流的样子，不是真正的流式。`);
      if (st.totalMs >= 800 && st.firstRatio >= 0.8 && st.spanRatio <= 0.12)
        return bad(`首个内容增量在第 ${st.firstMs} ms 才出现（总时长的 ${pct(st.firstRatio)}），之后全部内容在 ${st.spanMs} ms 内到齐：网关等模型全部生成完才开始往外吐。`);
      if (st.chunks >= 8 && st.burstRatio >= 0.9 && st.spanMs < Math.max(120, st.totalMs * 0.1)) return bad(`${st.chunks} 个增量里有 ${pct(st.burstRatio)} 是同一批到达的，内容在 ${st.spanMs} ms 内瞬间到齐。`);
      if (st.totalMs >= 1500 && st.firstRatio >= 0.55 && st.chunks >= 12 && st.gapCv != null && st.gapCv < 0.2 && st.sizeCv != null && st.sizeCv < 0.2)
        return t.fail(`首个增量等了 ${st.firstMs} ms（总时长的 ${pct(st.firstRatio)}），随后的增量大小和间隔几乎完全一致（间隔波动 ${st.gapCv.toFixed(2)}、大小波动 ${st.sizeCv.toFixed(2)}）：像是把完整回答缓存下来后按固定节奏人工切片重放。`, {
          ...x,
          score: 0.15,
          metrics: { ...x.metrics, realStream: false },
          finding: { tone: 'bad', text: '假流式：完整回答被缓存后按固定节奏切片重放' },
        });
      x.metrics.realStream = true;
      if (st.totalMs < 300) return t.info(`整个响应只用了 ${st.totalMs} ms，时间太短，无法区分真假流式。`, x);
      if (st.burstRatio >= 0.6 && st.chunks >= 10) return t.warn(`内容确实是分批到达的，但 ${pct(st.burstRatio)} 的增量与前一个同时到达：中间有一层在攒批转发，打字机效果会一顿一顿的。`, { ...x, score: 0.7 });
      return t.pass(`首字 ${st.firstMs} ms，${st.chunks} 个增量铺满了总时长的 ${pct(st.spanRatio)}：是边生成边返回的真流式。`, x);
    },
  },

  {
    id: 'stream.consistency',
    group: 'stream',
    title: '流式与非流式一致',
    desc: '把刚才那个流式请求再用非流式发一次，比较内容、返回的型号、ID 格式和输入 token。两种模式走的如果不是同一条上游，这里会不一致。',
    level: 'standard',
    after: ['stream.sse'],
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 60, tout: 400 },
    async run(t) {
      const s = t.shared.data.streamSample;
      if (!s?.sse) return t.skip('没有可用的流式样本。');
      const r = await t.call({ messages: userText(PROMPT), maxTokens: 1024, ...quiet(t) }, { label: '非流式请求', oracle: { kind: 'count', to: LINES, sep: '\n', text: IDEAL } });
      if (!r.ok) return t.upstreamError(r, '非流式请求');
      const res = r.response;
      const rows = [];
      const add = (name, a, b, same, soft = false) => rows.push({ name, a, b, same, soft });
      add('内容（数字序列）', `${(s.text.match(/\d+/g) ?? []).length} 个数`, `${(res.text.match(/\d+/g) ?? []).length} 个数`, numbersOf(s.text) === numbersOf(res.text));
      add('返回的型号', s.model ?? '—', res.model ?? '—', (s.model ?? null) === (res.model ?? null));
      add('ID 格式', idChannel(s.id).channel, idChannel(res.id).channel, idChannel(s.id).channel === idChannel(res.id).channel || t.protocol === 'gemini');
      add('停止原因', s.stopReason ?? '—', res.stopReason ?? '—', s.stopReason === res.stopReason);
      if (s.usage.promptTotal != null && res.usage.promptTotal != null) add('输入 token', String(s.usage.promptTotal), String(res.usage.promptTotal), s.usage.promptTotal === res.usage.promptTotal);
      if (s.usage.output != null && res.usage.output != null) add('输出 token', String(s.usage.output), String(res.usage.output), Math.abs(s.usage.output - res.usage.output) <= Math.max(8, res.usage.output * 0.15), true);
      const table = { head: ['对比项', '流式', '非流式', '一致'], rows: rows.map((x) => [x.name, x.a, x.b, x.same ? '✓' : '✗']) };
      const diff = rows.filter((x) => !x.same);
      const x = { table, metrics: { streamDiffs: diff.length } };
      if (!diff.length) return t.pass('流式与非流式的内容、型号、ID 格式和 token 计数完全一致。', x);
      const hard = diff.filter((d) => !d.soft);
      if (!hard.length) return t.pass(`基本一致（${diff.map((d) => d.name).join('、')}略有出入）。`, { ...x, score: 0.9 });
      if (hard.some((d) => d.name === '返回的型号'))
        return t.fail(`流式和非流式返回的型号不同（${s.model} / ${res.model}）：两种模式走的不是同一个模型。`, { ...x, score: 0.1, finding: { tone: 'bad', text: `流式与非流式返回的型号不同：${s.model} / ${res.model}` } });
      return t.warn(`流式与非流式在这些方面不一致：${hard.map((d) => `${d.name}（${d.a} / ${d.b}）`).join('；')}。两种模式可能走了不同的上游渠道。`, { ...x, score: 0.5 });
    },
  },
];
