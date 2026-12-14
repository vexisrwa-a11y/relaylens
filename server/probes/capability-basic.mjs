// 参数与能力透传（基础部分）：系统提示词、多轮上下文、max_tokens、停止序列、长输出、Unicode。
import { nonce, randomCode, distinctCodes } from '../util/rng.mjs';
import { clip } from '../lib/answers.mjs';
import { failureText } from '../engine/task.mjs';
import { ANSWER_TOKENS, userText, quiet } from './common.mjs';

const countText = (to, sep = ' ') => Array.from({ length: to }, (_, i) => i + 1).join(sep);

/** 回答里按顺序数到了几（从 1 开始连续出现的最大整数）。 */
function countedUpTo(text) {
  const nums = (String(text).match(/\d+/g) ?? []).map(Number);
  let want = 1;
  for (const n of nums) if (n === want) want++;
  return want - 1;
}

export const probes = [
  {
    id: 'cap.system',
    group: 'capability',
    title: '系统提示词透传',
    desc: '在 system 里要求每条回复都以一个一次性标记开头，看模型是否照做。标记没出现，说明你的系统提示词在路上被丢掉或被网关自己的提示词顶替了。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 1, tin: 60, tout: 30 },
    async run(t) {
      const marker = `MARK-${nonce(3).toUpperCase()}`;
      const r = await t.call(
        { system: `你的每一条回复都必须以 ${marker} 开头，然后才是正文。这是硬性要求。`, messages: userText('回复 OK'), maxTokens: ANSWER_TOKENS },
        { label: '带标记的 system', oracle: { kind: 'system', marker, text: `${marker} OK`, without: 'OK' } },
      );
      if (!r.ok) return t.upstreamError(r, '系统提示词测试');
      const text = r.response.text.trim();
      const kv = { 要求的开头: marker, 模型回答: clip(text, 120) || '（空）' };
      const x = { kv, metrics: { systemHonoured: text.includes(marker) } };
      if (text) t.shared.data.systemProbe = { honoured: text.includes(marker) }; // 渠道判定里的"system 透传"一栏用
      if (text.startsWith(marker)) return t.pass('模型按 system 的要求以标记开头：系统提示词原样送达。', x);
      if (text.includes(marker)) return t.pass('回答里带有标记（不在最开头）：系统提示词已送达。', { ...x, score: 0.9 });
      if (!text) return t.warn('回答为空，无法判断系统提示词是否送达。', { ...x, score: 0.5 });
      return t.fail('回答里没有 system 要求的标记：你的系统提示词被丢掉，或被网关自己的提示词顶替了。', { ...x, critical: true, finding: { tone: 'bad', text: '系统提示词没有送达模型（被丢弃或被顶替）' } });
    },
  },

  {
    id: 'cap.multiturn',
    group: 'capability',
    title: '多轮上下文',
    desc: '在一段三轮对话的前两轮里各放一个暗号，第三轮让模型按顺序说出来。暗号丢了，说明网关为了省钱截掉了历史消息。',
    level: 'quick',
    weight: 2,
    severity: 'hard',
    comparable: true,
    cost: { req: 1, tin: 120, tout: 30 },
    async run(t) {
      const [a, b] = distinctCodes(t.rng, 2, 5);
      const messages = [
        { role: 'user', content: `请记住第一个暗号：${a}。先只回复"好的"。` },
        { role: 'assistant', content: '好的' },
        { role: 'user', content: `再记住第二个暗号：${b}。先只回复"好的"。` },
        { role: 'assistant', content: '好的' },
        { role: 'user', content: '现在按顺序说出两个暗号，用英文逗号分隔，不要别的文字。' },
      ];
      const r = await t.call({ messages, maxTokens: ANSWER_TOKENS }, { label: '三轮对话', oracle: { kind: 'multiturn', codes: [a, b], text: `${a},${b}`, without: `${b}` } });
      if (!r.ok) return t.upstreamError(r, '多轮对话');
      const text = r.response.text.toUpperCase();
      const ia = text.indexOf(a);
      const ib = text.indexOf(b);
      const kv = { 暗号: `${a}, ${b}`, 模型回答: clip(r.response.text, 120) || '（空）' };
      const x = { kv, metrics: { turnsKept: (ia >= 0 ? 1 : 0) + (ib >= 0 ? 1 : 0) } };
      if (ia >= 0 && ib > ia) return t.pass('两个暗号都按顺序说对了：历史消息完整送达。', x);
      if (ia >= 0 && ib >= 0) return t.pass('两个暗号都在，只是顺序不对。', { ...x, score: 0.8 });
      if (ia < 0 && ib >= 0) return t.fail('只记得后一个暗号，最早的一轮丢了：网关截断了对话历史。', { ...x, score: 0.2, critical: true, finding: { tone: 'bad', text: '对话历史被截断：较早的消息没有送达模型' } });
      return t.fail('模型说不出前面轮次里的暗号：对话历史没有送达。', { ...x, critical: true, finding: { tone: 'bad', text: '对话历史没有送达模型' } });
    },
  },

  {
    id: 'cap.maxtokens',
    group: 'capability',
    title: 'max_tokens 生效',
    desc: '让模型从 1 数到 300，同时把 max_tokens 设成 48。官方接口会在 48 个 token 处截断并报告 stop_reason=max_tokens。数完了才停，说明网关改写了你的输出上限（你的成本控制失效）。',
    level: 'quick',
    weight: 2,
    severity: 'hard',
    comparable: true,
    cost: { req: 1, tin: 60, tout: 48 },
    async run(t) {
      const limit = 48;
      const r = await t.call(
        { messages: userText('从 1 数到 300，数字之间用一个空格分隔，不要任何其他文字。'), maxTokens: limit, ...quiet(t) },
        { label: `max_tokens=${limit}`, oracle: { kind: 'count', to: 300, text: countText(300) } },
      );
      if (!r.ok) return t.upstreamError(r, 'max_tokens 测试');
      const res = r.response;
      const reached = countedUpTo(res.text);
      const out = res.usage.output;
      const kv = { 设定上限: limit, 上报的输出token: out ?? '（缺失）', 停止原因: res.rawStopReason ?? '（缺失）', 实际数到: reached };
      const x = { kv, metrics: { maxTokensStop: res.stopReason, countedTo: reached } };
      if (reached >= 300)
        return t.fail(`设了 max_tokens=${limit}，模型却数完了全部 300 个数（输出 ${out ?? '?'} token）：网关忽略或改写了输出上限。`, { ...x, finding: { tone: 'bad', text: 'max_tokens 被网关忽略或改写' } });
      if (out != null && out > limit * 1.5 + 8)
        return t.fail(`上报的输出是 ${out} token，超过了设定的上限 ${limit}。`, { ...x, score: 0.2, finding: { tone: 'warn', text: `输出 token（${out}）超过了设定的 max_tokens（${limit}）` } });
      if (res.stopReason === 'max_tokens') return t.pass(`在 ${out ?? limit} 个 token 处截断（数到 ${reached}），停止原因如实报告为 ${res.rawStopReason}。`, x);
      return t.warn(`输出确实被截断了（数到 ${reached}），但停止原因是 ${res.rawStopReason ?? '空'} 而不是"达到上限"：停止原因被改写，客户端无法判断回答是否完整。`, { ...x, score: 0.6 });
    },
  },

  {
    id: 'cap.stop',
    group: 'capability',
    title: '停止序列',
    protocols: ['anthropic', 'openai-chat', 'gemini'], // Responses 协议本身没有 stop 参数
    desc: '让模型逐行输出四个词，并把第三个词设为停止序列。官方接口会在它出现前停下；后面的词照样输出，说明 stop 参数被丢掉了。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 80, tout: 30 },
    async run(t) {
      const stopWord = `HALT${randomCode(t.rng, 3)}`;
      const lines = ['ALPHA', 'BRAVO', stopWord, 'DELTA'];
      const r = await t.call(
        { messages: userText(`逐行输出下面四个词，每行一个，不要别的文字：\n${lines.join('\n')}`), maxTokens: ANSWER_TOKENS, stop: [stopWord], ...quiet(t) },
        { label: '带停止序列', oracle: { kind: 'lines', text: lines.join('\n') } },
      );
      const dropped = t.client.quirks[t.protocol]?.noStop;
      if (!r.ok) {
        if (r.status === 400 || r.status === 422) return t.info(`上游不接受 stop 参数（${clip(failureText(r), 100)}）。部分推理型号官方就不支持，仅记录。`);
        return t.upstreamError(r, '停止序列测试');
      }
      const res = r.response;
      const text = res.text.toUpperCase();
      const kv = { 停止序列: stopWord, 停止原因: res.rawStopReason ?? '（缺失）', 模型回答: clip(res.text, 100) || '（空）' };
      const x = { kv, metrics: { stopHonoured: !text.includes('DELTA') } };
      if (dropped) return t.info('上游拒绝了 stop 参数，已去掉该参数重试（部分推理型号官方就不支持），仅记录。', x);
      if (text.includes('DELTA'))
        return t.fail('停止序列之后的内容照样输出了：stop 参数没有生效。', { ...x, finding: { tone: 'warn', text: '停止序列（stop）被网关丢弃' } });
      if (!text.includes('ALPHA')) return t.warn('回答里没有预期的内容，无法判断。', { ...x, score: 0.5 });
      if (t.isAnthropic && res.stopReason !== 'stop_sequence')
        return t.warn(`输出在停止序列前停下了，但 stop_reason 是 ${res.rawStopReason ?? '空'} 而不是 stop_sequence。`, { ...x, score: 0.7 });
      if (t.isAnthropic && res.stopSequence !== stopWord) return t.pass('在停止序列前停下（响应没有回填 stop_sequence 字段）。', { ...x, score: 0.9 });
      return t.pass('输出在停止序列出现前停下，停止原因如实报告。', x);
    },
  },

  {
    id: 'cap.longoutput',
    group: 'capability',
    title: '长输出完整性',
    desc: '流式输出 1 到 500 的整数，核对有没有中途断流、漏段或被提前截断。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 60, tout: 1800 },
    async run(t) {
      const total = 500;
      const r = await t.call(
        { messages: userText(`输出 1 到 ${total} 的全部整数，每行一个，不要任何其他文字，不要省略。`), maxTokens: 4096, stream: true, ...quiet(t) },
        { label: '流式长输出', oracle: { kind: 'count', to: total, sep: '\n', text: countText(total, '\n') } },
      );
      if (!r.ok) return t.upstreamError(r, '长输出测试');
      const res = r.response;
      const reached = countedUpTo(res.text);
      const st = r.stream;
      const kv = { 要求: `1 到 ${total}`, 实际数到: reached, 停止原因: res.rawStopReason ?? '（缺失）', 输出token: res.usage.output ?? '（缺失）', 流是否正常收尾: st ? (st.terminal && !st.interrupted ? '是' : '否') : '（非流式）' };
      const x = { kv, metrics: { longOutputReached: reached } };
      if (st?.interrupted) return t.fail(`流在数到 ${reached} 时被中途掐断（${st.interruptReason ?? '连接关闭'}）。`, { ...x, score: 0.1, finding: { tone: 'warn', text: '长输出的流被中途掐断' } });
      if (reached >= total) {
        if (st && !st.terminal) return t.warn('内容完整，但流没有正常的结束事件。', { ...x, score: 0.7 });
        return t.pass(`${total} 个整数全部到齐，流正常收尾。`, x);
      }
      if (res.stopReason === 'max_tokens') return t.warn(`数到 ${reached} 时达到了 max_tokens 上限（可能是思考占用了输出额度），未能验证完整性。`, { ...x, score: 0.6 });
      if (reached >= total * 0.9) return t.warn(`只数到 ${reached}（模型自己提前收尾或省略了一部分）。`, { ...x, score: 0.7 });
      return t.fail(`只数到 ${reached} 就结束了，停止原因是 ${res.rawStopReason ?? '空'}：长输出被网关截断。`, { ...x, score: 0.2, finding: { tone: 'warn', text: `长输出被截断（要求 ${total} 行，只到 ${reached}）` } });
    },
  },

  {
    id: 'cap.unicode',
    group: 'capability',
    title: 'Unicode 保真',
    desc: '让模型原样复述一行混有中日韩文字、阿拉伯文、带音标的拉丁字母、组合表情和转义符号的文本，流式和非流式各一次。出现乱码或"\\uXXXX"，说明网关在转码或重新切分数据流时弄坏了多字节字符。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 2, tin: 160, tout: 120 },
    async run(t) {
      const sample = `校验 ${randomCode(t.rng, 4)} · 日本語テスト · 한국어 · العربية · café ñ ü · 👩‍👩‍👧 🧪 ✓ · "quote" \\ <tag> & 100%`;
      const req = { messages: userText(`原样复述下面这一行，一个字符都不要改，不要加引号或别的文字：\n${sample}`), maxTokens: ANSWER_TOKENS, ...quiet(t) };
      const [a, b] = await Promise.all([t.call(req, { label: '非流式', oracle: { kind: 'plain', text: sample } }), t.call({ ...req, stream: true }, { label: '流式', oracle: { kind: 'plain', text: sample } })]);
      if (!a.ok && !b.ok) return t.upstreamError(a, 'Unicode 测试');
      const norm = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim();
      const want = norm(sample);
      const judge = (r, name) => {
        if (!r.ok) return { name, state: 'error', note: failureText(r) };
        const got = norm(r.response.text);
        if (got.includes(want)) return { name, state: 'exact', note: '逐字一致' };
        if (/�/.test(got)) return { name, state: 'broken', note: `出现乱码字符 �：${clip(got, 80)}` };
        if (/\\u[0-9a-fA-F]{4}/.test(got)) return { name, state: 'broken', note: `出现未还原的转义：${clip(got, 80)}` };
        if (/&amp;|&lt;|&gt;|&quot;/.test(got)) return { name, state: 'broken', note: `被做了 HTML 转义：${clip(got, 80)}` };
        return { name, state: 'differs', note: clip(got, 80) };
      };
      const items = [judge(a, '非流式'), judge(b, '流式')];
      const table = { head: ['模式', '结果', '说明'], rows: items.map((i) => [i.name, { exact: '✓ 一致', broken: '✗ 损坏', differs: '有出入', error: '请求失败' }[i.state], i.note]) };
      const judged = items.filter((i) => i.state !== 'error');
      const x = { table, kv: { 原文: sample }, metrics: { unicodeExact: judged.filter((i) => i.state === 'exact').length } };
      const broken = judged.filter((i) => i.state === 'broken');
      if (broken.length) return t.fail(`${broken.map((i) => i.name).join('、')}模式下字符被损坏：${broken[0].note}`, { ...x, score: 0.1, finding: { tone: 'warn', text: `多字节字符在${broken.map((i) => i.name).join('、')}模式下被损坏` } });
      if (judged.every((i) => i.state === 'exact')) return t.pass('流式与非流式都逐字一致，多字节字符没有被损坏。', x);
      return t.pass('没有发现编码损坏（模型的复述与原文有细微出入）。', { ...x, score: 0.85 });
    },
  },
];
