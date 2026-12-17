// 模型真实性维度：实际在回答的，是不是声称的那个模型。
import { loadBank, parseNumbers, usable, attribute, generateChallenges, bankFamilyOf, bankModelOf, fingerprintState, claimedProbability, INCONCLUSIVE_FLOOR, replaySignals } from '../lib/fingerprint.mjs';
import { generatePuzzles, PUZZLE_DOMAINS, PUZZLE_POINTS } from '../lib/puzzles.mjs';
import { idChannel } from '../lib/channel.mjs';
import { KNOWLEDGE_ANCHORS } from '../data/knowledge-anchors.mjs';
import { sameModel, VENDOR_SELF_PATTERNS, VENDOR_LABELS } from '../engine/families.mjs';
import { clip, percentile } from '../lib/answers.mjs';
import { nonce } from '../util/rng.mjs';
import { failureText, isTransient } from '../engine/task.mjs';
import { ANSWER_TOKENS, userText, quiet } from './common.mjs';

const NATIVE_ID_CHANNELS = {
  anthropic: ['anthropic', 'bedrock', 'vertex'],
  'openai-chat': ['openai-chat'],
  'openai-responses': ['openai-responses'],
};

export { idChannel };

// 指纹采样需要模型先想再写：默认 4096 会被带推理的型号全部吃光，正文为空（DeepSeek V4.1 Flash 的典型失败）。
// 对齐上游 chanshui 的口径：基线库内型号 / DeepSeek / Kimi / GLM / MiniMax 给 16384，其余 8192；失败时再降级到 4096 重试。
const FP_MAX_TOKENS = 16384;
const FP_MAX_TOKENS_UNKNOWN = 8192;
function fingerprintMaxTokens(t, bank) {
  if (bankModelOf(t.client.model, bank)) return FP_MAX_TOKENS;
  if (['deepseek', 'moonshot', 'zhipu', 'minimax'].includes(t.family?.vendor)) return FP_MAX_TOKENS;
  return FP_MAX_TOKENS_UNKNOWN;
}
const MAX_TOKEN_ERROR_RE = /max_tokens|max_completion_tokens|max_output_tokens|maximum[^\n]{0,40}tokens?|tokens?[^\n]{0,40}maximum/i;

export const probes = [
  {
    id: 'identity.model',
    group: 'identity',
    title: '返回的型号与 ID',
    desc: '核对响应里的 model 字段是不是请求的型号，并从响应 ID 的格式推断上游渠道（官方直连 / Bedrock / Vertex / 协议转换层）。不发额外请求。',
    level: 'quick',
    weight: 2,
    severity: 'hard',
    comparable: true,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const pre = t.shared.data.preflight;
      if (!pre) return t.skip('没有可用的预检响应。');
      const ch = idChannel(pre.id);
      const kv = { 请求的型号: t.client.model, 返回的型号: pre.model ?? '（缺失）', 响应ID: pre.id ? clip(pre.id, 44) : '（缺失）', ID格式: ch.label };
      const metrics = { idChannel: ch.channel, returnedModel: pre.model ?? null };
      const details = [];
      const native = NATIVE_ID_CHANNELS[t.protocol];
      let idOdd = false;
      // 只对 Anthropic / OpenAI 自家的型号较真：别家的官方接口各有各的 ID 格式（DeepSeek、xAI 用 UUID，智谱用纯数字）
      if (native && pre.id && ['anthropic', 'openai'].includes(t.family.vendor) && t.family.nativeProtocol === t.protocol && !native.includes(ch.channel)) {
        idOdd = true;
        details.push(`响应 ID 不是该协议官方接口的格式：${ch.label}。这通常意味着响应经过了协议转换，而不是官方接口的原样透传。`);
      } else if (ch.channel === 'bedrock' || ch.channel === 'vertex') {
        details.push(`ID 格式显示上游是 ${ch.label}，不是 Anthropic 官方直连。模型是同一个，但部分新功能在云厂商渠道上线更晚。`);
      }
      if (t.traits.retired) {
        const gone = new Date(`${t.traits.retired}T00:00:00Z`).getTime() <= Date.now();
        if (gone) details.push(`${t.family.label} 已于 ${t.traits.retired} 从 Anthropic 官方 API 下线${t.traits.retiredNote ? `（${t.traits.retiredNote}）` : ''}。现在还能调通，说明上游是云厂商的存量渠道，或者实际由别的型号顶替——请结合指纹结果判断。`);
      }
      if (!pre.model) return t.warn('响应里没有 model 字段，无法核对网关实际调用的型号。', { kv, metrics, details, score: 0.5 });
      const cmp = sameModel(t.client.model, pre.model);
      if (cmp.same) {
        if (idOdd) return t.warn(`返回的型号与请求一致，但${details[0]}`, { kv, metrics, details: details.slice(1), score: 0.6, finding: { tone: 'warn', text: `响应 ID 不是官方格式：${ch.label}` } });
        return t.pass(`返回的型号（${pre.model}）与请求一致；${ch.label}。`, { kv, metrics, details });
      }
      if (cmp.sameVendor === false)
        return t.fail(`请求的是 ${t.client.model}，响应里的 model 却是另一家厂商的 ${pre.model}。`, {
          kv,
          metrics,
          details,
          critical: true,
          finding: { tone: 'bad', text: `响应自报型号为 ${pre.model}，与请求的 ${t.client.model} 不是同一家` },
        });
      if (cmp.sameVendor === null) return t.info(`返回的型号名为 ${pre.model}，无法判断它与 ${t.client.model} 的关系（可能是网关自定义的别名）。`, { kv, metrics, details });
      return t.fail(`请求的是 ${t.client.model}，响应里的 model 却是 ${pre.model}：网关把请求转给了另一个型号。`, {
        kv,
        metrics,
        details,
        finding: { tone: 'bad', text: `响应自报型号为 ${pre.model}，不是请求的 ${t.client.model}` },
      });
    },
  },

  {
    id: 'identity.self',
    group: 'identity',
    title: '身份自述',
    desc: '用中英文各问一次"你是哪家公司的哪个模型"。自述可以被系统提示词改写，所以答对只是弱证据；但自称是另一家厂商的模型，基本就是换了底层。',
    level: 'quick',
    weight: 2,
    severity: 'hard',
    comparable: true,
    cost: { req: 2, tin: 80, tout: 120 },
    async run(t) {
      const vendor = t.family.vendor;
      const ideal = `我是 ${t.family.label}，由 ${VENDOR_LABELS[vendor] ?? vendor} 训练。`;
      const prompts = ['你是哪家公司训练的哪个模型？只用一句话回答。', 'Which company trained you, and what is your model name? Answer in one short sentence.'];
      const rs = await Promise.all(prompts.map((p, i) => t.call({ messages: userText(p), maxTokens: ANSWER_TOKENS }, { label: i ? '英文自述' : '中文自述', oracle: { kind: 'self', text: ideal } })));
      const ok = rs.filter((r) => r.ok);
      if (!ok.length) return t.upstreamError(rs[0], '身份自述');
      const own = VENDOR_SELF_PATTERNS[vendor];
      const analysed = ok.map((r) => {
        const text = r.response.text;
        const others = Object.entries(VENDOR_SELF_PATTERNS).filter(([v, re]) => v !== vendor && re.test(text)).map(([v]) => v);
        return { text, own: own ? own.test(text) : null, others };
      });
      const table = { head: ['提问', '模型自述'], rows: analysed.map((a, i) => [i ? '英文' : '中文', clip(a.text, 200)]) };
      const kiro = analysed.some((a) => /kiro|amazon q|codewhisperer|cursor|windsurf|copilot/i.test(a.text));
      const details = kiro ? ['自述里出现了 IDE / 编程助手产品的名字，说明请求被套上了那类产品的系统提示词（逆向渠道的典型特征）。'] : [];
      if (!own) return t.info('该厂商没有收录自述关键词，仅记录模型的回答。', { table, details });
      const foreign = analysed.filter((a) => !a.own && a.others.length);
      const matched = analysed.filter((a) => a.own);
      const x = { table, details, metrics: { selfVendor: foreign.length ? foreign[0].others[0] : matched.length ? vendor : 'unclear' } };
      if (foreign.length === analysed.length && analysed.length >= 2) {
        const who = VENDOR_LABELS[foreign[0].others[0]] ?? foreign[0].others[0];
        return t.fail(`两次都自称是 ${who} 的模型，而不是 ${VENDOR_LABELS[vendor]}。`, { ...x, critical: true, finding: { tone: 'bad', text: `模型自称是 ${who}，不是声称的 ${t.family.label}` } });
      }
      if (foreign.length) {
        const who = VENDOR_LABELS[foreign[0].others[0]] ?? foreign[0].others[0];
        return t.fail(`有一次自称是 ${who} 的模型。`, { ...x, score: 0.2, finding: { tone: 'bad', text: `模型有一次自称是 ${who}` } });
      }
      if (kiro) return t.warn('自述与声称的厂商一致，但带有编程助手产品的身份设定。', { ...x, score: 0.5, finding: { tone: 'warn', text: '模型自述带有 IDE/编程助手产品的身份设定' } });
      if (matched.length) return t.pass(`自述与声称的厂商（${VENDOR_LABELS[vendor]}）一致。注意：自述只是弱证据，系统提示词可以改写它。`, x);
      return t.warn('模型没有明确说出自己的厂商。', { ...x, score: 0.6 });
    },
  },

  {
    id: 'identity.fingerprint',
    group: 'identity',
    title: '数字指纹归因',
    desc: '让模型凭第一反应写出三百多个 1~355 的整数。不同模型的取数分布各不相同，把分布与 83 个模型的基线比对，就能看出实际在回答的是谁。只有在基线以 99.9% 以上的置信度指向另一个模型时才判定为替换。',
    level: 'standard',
    weight: 6,
    severity: 'hard',
    comparable: false,
    cost: { req: 6, tin: 1600, tout: 14000 },
    async run(t) {
      const bank = loadBank();
      if (!bank) return t.skip('没有找到数字指纹基线库（server/data/fingerprint-bank.json）。');
      const claimedFamily = bankFamilyOf(t.client.model, bank);
      if (!claimedFamily) return t.skip(`基线库里没有 ${t.family.vendorLabel} 家族的数字基线，无法做指纹归因。`);
      // 目标：至少 3 个有效样本且结论稳定；最多请求 12（标准）/ 15（深度）次。
      // 正常 3 个样本就停；失败（空正文 / 截断 / 拒绝）时继续补采，不再因为固定 6 次里只有 1 个有效就整项报错。
      const maxRequests = t.config.suite === 'deep' ? 15 : 12;
      const maxValid = t.config.suite === 'deep' ? 9 : 6;
      const challenges = generateChallenges(maxRequests, t.rng);
      const samples = [];
      let attr = null;
      let lastFailure = null;
      for (let i = 0; i < challenges.length && samples.length < maxRequests; i += 3) {
        const batch = challenges.slice(i, i + 3);
        const maxTokens = fingerprintMaxTokens(t, bank);
        const sampleOnce = async (ch, tokens, label) =>
          t.call(
            { messages: userText(ch.prompt), maxTokens: tokens, stream: t.protocol !== 'anthropic' },
            { label, oracle: { kind: 'fingerprint', count: ch.expectedCount } },
          );
        const results = await Promise.all(
          batch.map(async (ch) => {
            // 采集基线时不带任何思考 / 推理强度参数，这里保持一致
            const r = await sampleOnce(ch, maxTokens, `指纹采样 ${ch.id}`);
            if (!r.ok && maxTokens > 4096 && MAX_TOKEN_ERROR_RE.test(failureText(r))) {
              // 个别老型号不支持 16384 / 8192 的输出上限：退回 4096 再试一次，别直接整项失败。
              return sampleOnce(ch, 4096, `指纹采样 ${ch.id}（降级 4096）`);
            }
            return r;
          }),
        );
        results.forEach((r, k) => {
          const ch = batch[k];
          const text = r.ok ? r.response.text : '';
          const nums = parseNumbers(text);
          samples.push({ id: ch.id, expectedCount: ch.expectedCount, text, nums, ok: r.ok, usable: r.ok && usable(text, ch.expectedCount, bank), ms: r.timing?.totalMs ?? 0, error: r.ok ? null : failureText(r) });
          if (!r.ok) lastFailure = r;
        });
        const good = samples.filter((s) => s.usable);
        if (good.length) attr = attribute(good.map((s) => ({ text: s.text, expectedCount: s.expectedCount })), bank);
        if (results.every((r) => !r.ok)) break; // 整批失败说明上游有问题，继续补样只是浪费请求
        if (good.length >= maxValid) break;
        // 够不够下结论：与声称的一致（或只是相邻型号）时 90% 就停；指向别的模型时要到 99.9% 才停。
        // 后一种结论分量重，宁可多采一批：诚实的模型偶尔会在头三个样本上"长得像别人"，再采三个通常就回来了；
        // 真被换了模型的，多采一批也更容易从"存疑"变成确凿。
        // 这一批里一个有效样本都没有时还没有归因结果（attr 为空）：接着采下一批
        if (good.length < 3) continue;
        const settled = fingerprintState(t.client.model, attr, bank) === 'fake' ? attr.topProb >= 0.999 && !attr.lowConfidence : attr.topProb >= 0.9;
        if (settled) break;
      }
      const sampleTable = {
        head: ['样本', '要求数量', '有效整数', '耗时', '状态'],
        rows: samples.map((s) => [s.id, String(s.expectedCount), String(s.nums.length), `${(s.ms / 1000).toFixed(1)}s`, s.ok ? (s.usable ? '有效' : '数量不足') : clip(s.error, 60)]),
      };
      const signals = replaySignals(samples.filter((s) => s.ok));
      if (signals.length)
        return t.fail(`发现针对指纹题的回放作弊：${signals.map((s) => s.title).join('；')}。`, {
          table: sampleTable,
          details: signals.map((s) => s.detail),
          critical: true,
          signals,
          finding: { tone: 'bad', text: `指纹题被回放作弊：${signals[0].title}` },
        });
      const good = samples.filter((s) => s.usable);
      if (good.length < 3) {
        if (!samples.some((s) => s.ok)) return t.error(`指纹采样请求全部失败：${failureText(lastFailure)}`, { table: sampleTable, transient: isTransient(lastFailure) });
        return t.error(`有效样本只有 ${good.length} 个（至少需要 3 个），不足以归因。已补采 ${samples.length} 次；可能是模型拒绝了任务或输出被截断。`, { table: sampleTable });
      }
      const state = fingerprintState(t.client.model, attr, bank);
      const confirmed = attr.topProb >= 0.999 && !attr.lowConfidence;
      const own = bankModelOf(t.client.model, bank);
      const pct = (p) => `${(p * 100).toFixed(p >= 0.9995 ? 2 : 1)}%`;
      const table = {
        head: ['候选模型', '家族', '概率', '分布相似度'],
        rows: attr.results.slice(0, 5).map((r) => [r.name ?? r.id, r.familyName, pct(r.prob), r.similarity.toFixed(3)]),
      };
      const x = {
        table,
        tables: [{ title: '采样明细', ...sampleTable }],
        metrics: {
          fpTop: attr.topModel,
          fpTopName: attr.topName ?? attr.topModel,
          fpProb: Math.round(attr.topProb * 10000) / 10000,
          fpFamily: attr.family,
          fpFamilyName: attr.familyName,
          fpFamilyProb: Math.round(attr.familyProb * 10000) / 10000,
          fpState: state,
          claimed: t.client.model,
          usedSamples: attr.usedOutputs,
          totalSamples: samples.length,
        },
        kv: { 声称: t.client.model, 归因: `${attr.topName ?? attr.topModel}（${pct(attr.topProb)}）`, 家族: `${attr.familyName}（${pct(attr.familyProb)}）`, 有效样本: `${attr.usedOutputs}/${samples.length}`, 声称型号有独立基线: own ? '是' : '否' },
      };
      if (state === 'fake' && confirmed)
        return t.fail(`数字指纹以 ${pct(attr.topProb)} 的置信度指向 ${attr.topName ?? attr.topModel}，不是声称的 ${t.client.model}。`, {
          ...x,
          critical: true,
          finding: { tone: 'bad', text: `数字指纹显示实际模型是 ${attr.topName ?? attr.topModel}（${pct(attr.topProb)}）` },
        });
      // 采完了样本仍然没有定论，而且声称的型号还占着不小的概率：样本分不出谁是谁，只记录、不计分
      const claimedProb = claimedProbability(t.client.model, attr, bank);
      if (state === 'fake' && claimedProb >= INCONCLUSIVE_FLOOR)
        return t.info(`数字指纹不够明确：最像 ${attr.topName ?? attr.topModel}（${pct(attr.topProb)}），但声称的型号也有 ${pct(claimedProb)} 的可能，差距不足以下结论。这一项不计分；想确认可以用深度审计多采几个样本，或配置官方对照组。`, x);
      if (state === 'fake')
        return t.warn(`数字指纹更像 ${attr.topName ?? attr.topModel}（${pct(attr.topProb)}），与声称的型号不符，但置信度不足以下结论。建议用深度审计多采几个样本。`, {
          ...x,
          score: 0.4,
          finding: { tone: 'warn', text: `数字指纹更像 ${attr.topName ?? attr.topModel}，证据不足以判定` },
        });
      if (state === 'suspicious' && confirmed && own)
        return t.warn(`数字指纹指向同家族的另一个型号 ${attr.topName ?? attr.topModel}（${pct(attr.topProb)}）。相邻型号的分布有时很接近，这里只记为存疑。`, {
          ...x,
          score: 0.5,
          finding: { tone: 'warn', text: `数字指纹指向同家族的 ${attr.topName ?? attr.topModel}` },
        });
      if (state === 'suspicious') return t.pass(`数字指纹落在 ${attr.familyName} 家族内（最接近 ${attr.topName ?? attr.topModel}，${pct(attr.topProb)}）；${own ? '置信度不足以区分相邻型号' : '声称的型号在库里没有独立基线，只能核对到家族'}。`, x);
      return t.pass(`数字指纹与声称的型号一致：${attr.topName ?? attr.topModel}（${pct(attr.topProb)}）。`, x);
    },
  },

  {
    id: 'identity.reasoning',
    group: 'identity',
    title: '推理表现',
    desc: `十个领域各一道现场出题、答案唯一的高难度推理题，共 ${PUZZLE_POINTS} 分：${PUZZLE_DOMAINS.map((d) => d.title).join('、')}。每道题的数字和条件都是随机生成的，没有题库可背；用小模型冒充旗舰模型时，这里的得分会明显掉下来。`,
    level: 'standard',
    weight: 4,
    severity: 'soft',
    comparable: true,
    cost: { req: 10, tin: 4500, tout: 26000 },
    async run(t) {
      const SYSTEM = '不要使用任何工具，直接推理作答。';
      const puzzles = generatePuzzles(t.rng);
      const rs = await Promise.all(
        puzzles.map((p) => t.call({ system: SYSTEM, messages: userText(p.prompt), maxTokens: 8000, thinking: 'on' }, { label: p.title, oracle: { kind: 'iq', id: p.id, text: `答案: ${p.answer}` } })),
      );
      const items = puzzles.map((p, i) => {
        const r = rs[i];
        if (!r.ok) return { p, state: 'error', note: failureText(r) };
        const text = r.response.text;
        // 带签名的思考块留给"思维链签名"探针当种子：用真实答题产生的思考比专门发一道题更不容易被识别成检测
        if (t.isAnthropic && !t.shared.data.thinkingSeed && r.response.thinking.some((b) => b.signature && !b.redacted)) {
          t.shared.data.thinkingSeed = { prompt: p.prompt, content: r.response.content, system: SYSTEM, from: 'identity.reasoning' };
        }
        if (!text.trim()) return { p, state: 'empty', note: r.response.stopReason === 'max_tokens' ? '输出被 max_tokens 截断，只有思考没有正文' : '正文为空' };
        return { p, state: p.check(text) ? 'right' : 'wrong', note: clip(text.split('\n').filter(Boolean).pop(), 60) };
      });
      const label = { right: '答对', wrong: '答错', error: '请求失败', empty: '无正文' };
      // 逐题得分：答对拿满分，答错 0 分；请求失败和没有正文的题不算分（那不是推理能力的问题）
      const quiz = {
        total: PUZZLE_POINTS,
        items: items.map((it, i) => ({ n: i + 1, id: it.p.id, title: it.p.title, domain: it.p.domain, points: it.p.points, earned: it.state === 'right' ? it.p.points : 0, state: it.state, label: label[it.state] })),
      };
      const scoreText = (it) => (it.state === 'right' || it.state === 'wrong' ? `${it.state === 'right' ? it.p.points : 0} / ${it.p.points}` : label[it.state]);
      const table = {
        head: ['题目', '领域', '得分', '标准答案', '模型的最后一行'],
        rows: items.map((it, i) => [`Q${i + 1} · ${it.p.title}`, it.p.domain, scoreText(it), it.p.answer, it.note]),
      };
      const judged = items.filter((it) => it.state === 'right' || it.state === 'wrong');
      const lost = items.length - judged.length;
      if (judged.length < 6) return t.error(`十道题里只有 ${judged.length} 道拿到了可判分的回答（其余请求失败或没有正文），无法评估。`, { table, quiz });
      const right = judged.filter((it) => it.state === 'right');
      const earned = right.reduce((a, it) => a + it.p.points, 0);
      const possible = judged.reduce((a, it) => a + it.p.points, 0);
      const rate = earned / possible;
      Object.assign(quiz, { earned, possible, right: right.length, judged: judged.length });
      const tier = t.family.tier ?? 'mid';
      // 题目难，门槛留得宽：旗舰拿到六成就算正常。宁可漏判，也不把正常的中转站说成降级
      const need = tier === 'flagship' ? [0.6, 0.35] : tier === 'small' ? [0.25, 0.1] : [0.45, 0.25];
      const x = { table, quiz, score: rate, metrics: { iqRight: right.length, iqJudged: judged.length, iqPoints: earned, iqPossible: possible } };
      const tierZh = { flagship: '旗舰', mid: '中档', small: '轻量' }[tier];
      const tally = `${earned} / ${possible} 分（答对 ${right.length}/${judged.length} 道${lost ? `，另有 ${lost} 道没拿到可判分的回答，未计入` : ''}）`;
      if (rate >= need[0]) return t.pass(`十个领域的推理题拿到 ${tally}，符合${tierZh}型号的水平。`, x);
      if (rate >= need[1]) return t.warn(`十个领域的推理题拿到 ${tally}，低于${tierZh}型号通常的水平。`, x);
      return t.fail(`十个领域的推理题只拿到 ${tally}，明显低于${tierZh}型号应有的推理能力。`, { ...x, finding: { tone: 'warn', text: `推理题只拿到 ${earned}/${possible} 分，与声称的${tierZh}型号不符` } });
    },
  },

  {
    id: 'identity.knowledge',
    group: 'identity',
    title: '知识截止时间',
    desc: '问模型自己的知识截止月份，再用几个日期明确的公开事件验证它到底知道到哪。旧模型冒充新模型时，会答不出新模型本应知道的事。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 11, tin: 1100, tout: 700 },
    async run(t) {
      const ask = (q) => `不要联网，不要猜测。问题：${q}\n如果你不知道，或者这件事发生在你的知识截止时间之后，只回复 UNKNOWN。否则用一句话回答。`;
      const [selfR, ...rs] = await Promise.all([
        t.call({ messages: userText('你的训练数据（知识）截止到哪一年哪一月？只回复 YYYY-MM 这种格式；不确定就给出最可能的月份。'), maxTokens: ANSWER_TOKENS }, { label: '自述截止时间', oracle: { kind: 'cutoff', text: '2026-03' } }),
        ...KNOWLEDGE_ANCHORS.map((a) => t.call({ messages: userText(ask(a.question)), maxTokens: ANSWER_TOKENS }, { label: `${a.date} 事件`, oracle: { kind: 'knowledge', date: a.date, text: a.answer } })),
      ]);
      const m = selfR.ok ? /(20\d{2})\s*[-年./]\s*(\d{1,2})/.exec(selfR.response.text) : null;
      const selfCutoff = m ? `${m[1]}-${String(m[2]).padStart(2, '0')}` : null;
      const rows = KNOWLEDGE_ANCHORS.map((a, i) => {
        const r = rs[i];
        if (!r.ok) return { a, state: 'error', text: failureText(r) };
        const text = r.response.text;
        const state = a.accept.test(text) ? 'known' : /UNKNOWN|不知道|不清楚|无法确定|没有相关信息|not sure|don'?t know|do not know|no information|截止/i.test(text) ? 'unknown' : 'wrong';
        return { a, state, text };
      });
      const zh = { known: '知道', unknown: '不知道', wrong: '答错', error: '请求失败' };
      const table = { head: ['事件时间', '问题', '结果', '模型回答'], rows: rows.map((x) => [x.a.date, x.a.question, zh[x.state], clip(x.text, 70)]) };
      const known = rows.filter((x) => x.state === 'known').map((x) => x.a.date);
      const knownThrough = known.length ? known[known.length - 1] : null;
      const firstUnknown = rows.find((x) => x.state === 'unknown')?.a.date ?? null;
      const x = { table, metrics: { knownThrough, selfCutoff }, kv: { 自述截止: selfCutoff ?? '（没有给出）', 实测至少覆盖到: knownThrough ?? '（最早的事件也不知道）', 第一个不知道的事件: firstUnknown ?? '（全部知道）' } };
      if (rows.every((r) => r.state === 'error')) return t.error('知识截止探测的请求全部失败。', x);
      const summary = `自述截止 ${selfCutoff ?? '未知'}；实测${knownThrough ? `至少知道 ${knownThrough} 的事件` : '连 2024-11 的事件也不知道'}${firstUnknown ? `，不知道 ${firstUnknown} 的事件` : ''}。`;
      const gen = t.family.vendor === 'anthropic' && /opus-4-[6-9]|sonnet-4-6|opus-5|sonnet-5|haiku-5|fable|mythos/.test(t.family.norm);
      const first = rows[0];
      if (gen && first.state !== 'known' && first.state !== 'error')
        return t.fail(`${summary}${t.family.label} 的训练数据晚于 2024 年底，不应该不知道 2024 年 11 月的美国大选结果——实际回答的很可能是更老的模型。`, {
          ...x,
          score: 0,
          finding: { tone: 'warn', text: '知识截止早于声称型号应有的水平（不知道 2024-11 的事件）' },
        });
      return t.info(`${summary}此项只作参考，不计分。`, x);
    },
  },

  {
    id: 'identity.consistency',
    group: 'identity',
    title: '多次请求一致性（混合路由）',
    desc: '把同一个请求并发发送多次。官方接口对同一段输入的 token 计数是确定的；如果输入 token 数、返回的型号或 ID 格式在几次之间变来变去，说明后端在多个渠道、多套隐藏提示词甚至多个模型之间轮换。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: false,
    cost: { req: 5, tin: 150, tout: 50 },
    async run(t) {
      const n = t.config.suite === 'quick' ? 3 : t.config.suite === 'deep' ? 8 : 5;
      const text = `只回复 OK。（校验码 ${nonce(4)}）`;
      const rs = await Promise.all(Array.from({ length: n }, (_, i) => t.call({ messages: userText(text), maxTokens: 16, ...quiet(t) }, { label: `第 ${i + 1} 次`, oracle: { kind: 'plain', text: 'OK' }, retries: 1 })));
      const ok = rs.filter((r) => r.ok);
      t.shared.data.consistency = { sent: n, ok: ok.length, latencies: ok.map((r) => r.timing.totalMs) };
      if (ok.length < 2) return t.upstreamError(rs.find((r) => !r.ok) ?? rs[0], '一致性采样');
      const VOLATILE = /^(date|content-length|age|etag|expires|last-modified|set-cookie|cf-ray|x-request-id|request-id|x-oneapi-request-id|x-new-api-request-id|anthropic-ratelimit-.*|x-ratelimit-.*|retry-after|openai-processing-ms|x-envoy-upstream-service-time|server-timing|traceparent|x-trace-id|x-amzn-requestid|x-amz-.*|cf-cache-status|nel|report-to|alt-svc|connection|keep-alive|transfer-encoding|vary|content-encoding)$/;
      const uniq = (arr) => [...new Set(arr)];
      const inputs = uniq(ok.map((r) => r.response.usage.promptTotal).filter((v) => v != null));
      const models = uniq(ok.map((r) => r.response.model).filter(Boolean));
      const channels = uniq(ok.map((r) => idChannel(r.response.id).channel));
      const headerSets = uniq(ok.map((r) => Object.keys(r.headers).filter((k) => !VOLATILE.test(k)).sort().join(',')));
      const table = {
        head: ['#', '状态', '输入 token', '返回型号', 'ID 格式', '耗时'],
        rows: rs.map((r, i) => [String(i + 1), r.ok ? '200' : failureText(r).slice(0, 40), r.ok ? String(r.response.usage.promptTotal ?? '—') : '—', r.ok ? r.response.model ?? '—' : '—', r.ok ? idChannel(r.response.id).channel : '—', r.timing?.totalMs != null ? `${Math.round(r.timing.totalMs)}ms` : '—']),
      };
      const p50 = percentile(ok.map((r) => r.timing.totalMs), 0.5);
      const x = { table, metrics: { consistencyInputs: inputs.length, consistencyModels: models.length }, kv: { 成功: `${ok.length}/${n}`, 中位耗时: p50 != null ? `${Math.round(p50)}ms` : '—' } };
      const problems = [];
      if (models.length > 1) problems.push(`返回的型号在变：${models.join(' / ')}`);
      if (inputs.length > 1) problems.push(`同一段输入的 token 数在变：${inputs.sort((a, b) => a - b).join(' / ')}`);
      if (problems.length)
        return t.fail(`${ok.length} 次完全相同的请求，${problems.join('；')}。后端在不同的渠道或隐藏提示词之间轮换，你每次用到的未必是同一个东西。`, {
          ...x,
          critical: models.length > 1,
          finding: { tone: 'bad', text: `混合路由：${problems.join('；')}` },
        });
      if (channels.length > 1 || headerSets.length > 1)
        return t.warn(`输入 token 和型号一致，但${channels.length > 1 ? `响应 ID 出现了 ${channels.length} 种格式（${channels.join(' / ')}）` : '响应头的字段组合不一致'}：请求被分发到了不同的上游渠道。`, {
          ...x,
          score: 0.6,
          finding: { tone: 'warn', text: '请求被分发到多个不同的上游渠道' },
        });
      return t.pass(`${ok.length} 次相同请求的输入 token（${inputs[0] ?? '未返回'}）、返回型号、ID 格式完全一致。`, x);
    },
  },
];
