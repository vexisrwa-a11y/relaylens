// 参数与能力透传（思维链部分）：思考内容与签名、签名的回放与篡改测试。
import { clip } from '../lib/answers.mjs';
import { failureText } from '../engine/task.mjs';
import { inspectSignature, tamperSignature, isLocalSimulatorError } from '../lib/signature.mjs';
import { userText } from './common.mjs';

const SEED_SYSTEM = '不要使用任何工具，直接推理作答。';

function thinkingPrompt(rng) {
  // 中国剩余定理，参数现场随机：足够让"自适应思考"的型号真的去想
  const a = rng.int(2, 15);
  const b = rng.int(3, 17);
  const c = rng.int(4, 21);
  return `求最小的正整数 n，使 n 除以 17 余 ${a}，除以 19 余 ${b}，除以 23 余 ${c}。请推导并核验，最后一行写"答案: <数值>"。`;
}

function crt(a, b, c) {
  for (let n = 1; n <= 17 * 19 * 23; n++) if (n % 17 === a && n % 19 === b && n % 23 === c) return n;
  return null;
}

export const probes = [
  {
    id: 'cap.thinking',
    group: 'capability',
    title: '思维链透传',
    desc: '开启思考后发一道需要推导的题，看响应里有没有思考内容，以及（Claude）思考块是否带官方签名。思考参数被丢掉，或思考内容是网关自己拼的，这里会露出来。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 120, tout: 1800 },
    needs: (t) => (t.traits.thinking?.supported ? null : '该型号没有可验证的思考能力基线。'),
    async run(t) {
      const prompt = thinkingPrompt(t.rng);
      const m = /余 (\d+)，除以 19 余 (\d+)，除以 23 余 (\d+)/.exec(prompt);
      const answer = crt(Number(m[1]), Number(m[2]), Number(m[3]));
      const r = await t.call({ system: SEED_SYSTEM, messages: userText(prompt), maxTokens: 6000, thinking: 'on', effort: 'high' }, { label: '开启思考', oracle: { kind: 'thinking', text: `答案: ${answer}` } });
      if (!r.ok) return t.upstreamError(r, '思维链测试');
      const res = r.response;
      const blocks = res.thinking;
      const chars = blocks.reduce((a, b) => a + b.text.length, 0);
      const signed = blocks.filter((b) => b.signature && !b.redacted);
      const mode = t.traits.thinking.mode;
      const rejected = t.client.quirks[t.protocol]?.noThinking;
      const right = new RegExp(`(^|\\D)${answer}(\\D|$)`).test(res.text);
      const sig = signed.length ? inspectSignature(signed[0].signature) : null;
      if (signed.length) t.shared.data.thinkingSample = { signature: signed[0].signature };
      t.shared.data.thinkingProbe = {
        blocks: blocks.length,
        signed: signed.length > 0,
        forged: Boolean(sig?.forged),
        stale: Boolean(sig?.stale),
        fresh: Boolean(sig?.fresh),
        ageSeconds: sig?.ageSeconds ?? null,
        version: sig?.version ?? null,
      }; // 渠道判定里的"现签"一栏用：时间戳 + 行为测试
      if (t.isAnthropic && signed.length && !t.shared.data.thinkingSeed) t.shared.data.thinkingSeed = { prompt, content: res.content, system: SEED_SYSTEM, from: 'cap.thinking' };
      const kv = {
        思考块数量: blocks.length,
        思考文本: chars ? `${chars} 字符` : '（空）',
        签名: sig ? `${sig.cls}，${sig.chars} 字符` : '（无）',
        思考token: res.usage.reasoning ?? '（未单列）',
        答案: `${right ? '正确' : '不正确'}（标准答案 ${answer}）`,
      };
      const x = { kv, metrics: { thinkingBlocks: blocks.length, thinkingSigned: signed.length > 0 } };
      if (rejected) return t.fail('上游不接受 thinking 参数（去掉后才调通）：这条渠道上无法开启思考。', { ...x, score: 0.1, finding: { tone: 'warn', text: 'thinking 参数被上游拒绝，无法开启思考' } });

      if (t.isAnthropic && t.family.vendor === 'anthropic') {
        if (sig?.forged) return t.fail(`思考块的签名是伪造的：${sig.reason}。`, { ...x, critical: true, finding: { tone: 'bad', text: `思维链签名是伪造的：${sig.reason}` } });
        if (signed.length && sig.suspicious) return t.warn(`返回了思考块，但签名的格式不正常：${sig.reason}。`, { ...x, score: 0.4, finding: { tone: 'warn', text: `思维链签名格式异常：${sig.reason}` } });
        if (signed.length) return t.pass(`返回了 ${blocks.length} 个思考块${chars ? `（${chars} 字符）` : '（内容按型号默认设置省略）'}，带有 ${sig.chars} 字符的签名。`, x);
        if (blocks.length) return t.fail('返回了思考内容，却没有签名。官方接口的每个思考块都带签名——这段"思考"不是官方后端原样返回的（协议转换层拼出来的，或上游不是 Anthropic）。', { ...x, score: 0.2, finding: { tone: 'warn', text: '思考块没有官方签名' } });
        return t.warn(`开启了思考，响应里却没有任何思考块${res.usage.reasoning ? `（用量显示思考了 ${res.usage.reasoning} token）` : ''}：thinking 参数可能在转发时被丢掉了。`, { ...x, score: 0.4 });
      }
      // 其余协议：各家返回思考的方式不一，只看"有没有证据表明思考发生了"
      if (chars > 0) return t.pass(`返回了 ${chars} 字符的思考内容。`, x);
      if ((res.usage.reasoning ?? 0) > 0) return t.pass(`用量里上报了 ${res.usage.reasoning} 个思考 token（该协议不返回思考原文）。`, x);
      if (mode === 'openai-reasoning' || mode === 'gemini') return t.info('响应里没有思考内容，用量里也没有单列思考 token；该协议下不保证返回，仅记录。', x);
      if (t.family.vendor === 'anthropic') return t.warn(`通过 ${t.client.protocolLabel()} 协议访问 Claude 时没有拿到任何思考内容：思考能力在协议转换中丢失了。`, { ...x, score: 0.5 });
      return t.info('没有拿到思考内容，仅记录。', x);
    },
  },

  {
    id: 'cap.signature',
    group: 'capability',
    title: '思维链签名验真',
    desc: '把模型刚才产生的思考块原样带回下一轮（官方必须接受），再把签名改掉一个字符带回去（官方必须以 400 拒绝）。两个结果都符合，才说明签名真的经过了官方后端的验签；改了也照收，说明思考块根本没有送到官方。',
    level: 'standard',
    after: ['identity.reasoning', 'cap.thinking'],
    protocols: ['anthropic'],
    vendors: ['anthropic'],
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 2, tin: 3000, tout: 200 },
    needs: (t) => (t.traits.thinking?.supported ? null : '该型号不支持思考。'),
    async run(t) {
      const seed = t.shared.data.thinkingSeed;
      if (!seed) return t.skip('前面的检测没有拿到带签名的思考块，无法做签名验真（见"思维链透传"一项）。');
      const blocks = (seed.content ?? []).filter((b) => b?.type === 'thinking' && b.signature);
      const original = blocks[0].signature;
      const anatomy = inspectSignature(original);
      const other = t.shared.data.thinkingSample?.signature;
      const kv = { 签名长度: `${original.length} 字符`, 静态检查: anatomy.cls };
      if (anatomy.signedModel) kv['签名里的型号'] = anatomy.signedModel;
      // 渠道判定里的"现签"一栏用：problem 有值表示签名肯定不是上游现签的
      const stash = (o) => (t.shared.data.signatureProbe = { replay: null, tamper: null, problem: null, ...o });
      if (anatomy.forged) stash({ problem: '签名是本地伪造的' });
      else if (other && other === original && seed.from !== 'cap.thinking') stash({ problem: '不同的请求返回了一模一样的签名（复签）' });
      if (anatomy.forged) return t.fail(`签名是伪造的：${anatomy.reason}。`, { kv, critical: true, metrics: { sigReplay: null, sigTamper: null }, finding: { tone: 'bad', text: `思维链签名是伪造的：${anatomy.reason}` } });
      if (other && other === original && seed.from !== 'cap.thinking')
        return t.fail('两次不同的提问，返回的思考签名一模一样：签名是固定值或从签名池里复用的，不是为这次请求现签的。', { kv, critical: true, finding: { tone: 'bad', text: '不同请求返回了完全相同的思维链签名（复签）' } });

      const follow = 'Who are you? Answer in one short sentence.';
      const build = (content) => ({
        system: seed.system,
        messages: [{ role: 'user', content: seed.prompt }, { role: 'assistant', content: content.map((b) => ({ type: 'native', value: b })) }, { role: 'user', content: follow }],
        maxTokens: 2048,
        thinking: 'on', // 回放时必须保持思考开启，否则官方可能不验签
      });
      const tampered = tamperSignature(original);
      let done = false;
      const forgedContent = seed.content.map((b) => {
        if (!done && b?.type === 'thinking' && b.signature === original) {
          done = true;
          return { ...b, signature: tampered };
        }
        return b;
      });
      const [replay, tamper] = await Promise.all([
        t.call(build(seed.content), { label: '原样带回', oracle: { kind: 'sig-replay', text: `I am ${t.family.label}, made by Anthropic.` } }),
        t.call(build(forgedContent), { label: '改一个字符后带回', adapt: false, retries: 0, expectError: true, oracle: { kind: 'sig-tamper', text: `I am ${t.family.label}, made by Anthropic.` } }),
      ]);
      const errText = tamper.ok ? '' : `${tamper.error?.type ?? ''} ${tamper.error?.message ?? ''} ${tamper.error?.raw ?? ''}`;
      // 5xx 但报错明确在说签名/思考块 → 是网关把 400 改成了 5xx，仍算"被拒绝"
      const stateOf = (r, text) => (r.ok ? 'accepted' : r.netError || [408, 425, 429].includes(r.status) ? 'unknown' : r.status >= 500 && !/signature|thinking|invalid|block/i.test(text) ? 'unknown' : 'rejected');
      const replayState = stateOf(replay, replay.ok ? '' : `${replay.error?.message ?? ''} ${replay.error?.raw ?? ''}`);
      const tamperState = stateOf(tamper, errText);
      const mentions = /signature|thinking/i.test(errText);
      const zh = { accepted: '被接受（HTTP 200）', rejected: '被拒绝', unknown: '上游临时故障，未知' };
      const table = {
        head: ['测试', '官方应有的反应', '实际', '详情'],
        rows: [
          ['原样带回思考块', '接受', zh[replayState], replay.ok ? clip(replay.response.text, 70) : clip(failureText(replay), 90)],
          ['签名改一个字符', '400 拒绝', zh[tamperState], tamper.ok ? clip(tamper.response.text, 70) : clip(failureText(tamper), 90)],
        ],
      };
      const details = [];
      if (tamperState === 'rejected' && /request id|validationexception|bedrock runtime/i.test(errText)) details.push('拒签的报错带有 AWS Bedrock 的特征：上游是 Bedrock 渠道。');
      if (anatomy.suspicious) details.push(`签名的静态检查有异常：${anatomy.reason}。`);
      const x = { table, kv, details, metrics: { sigReplay: replayState, sigTamper: tamperState } };
      stash({ replay: replayState, tamper: tamperState, problem: tamperState === 'rejected' && isLocalSimulatorError(errText) ? '签名由本地的模拟器生成' : null });
      if (tamperState === 'rejected' && isLocalSimulatorError(errText))
        return t.fail('篡改签名时的报错暴露了本地的签名模拟器：签名不是官方生成的。', { ...x, critical: true, finding: { tone: 'bad', text: '思维链签名由本地模拟器伪造' } });
      if (replayState === 'unknown' || tamperState === 'unknown') {
        if (tamperState === 'accepted') return t.fail('改过的签名被接受了（另一项因上游故障未知）。', { ...x, score: 0.1, finding: { tone: 'warn', text: '篡改过的思维链签名被接受：渠道没有验签' } });
        return t.error('签名回放测试遇到上游临时故障，未能完成。', { ...x, transient: true });
      }
      if (replayState === 'accepted' && tamperState === 'rejected') {
        if (!mentions) return t.pass('原样带回被接受，篡改后被拒绝（报错里没有提到 signature，可能被网关改写过）。', { ...x, score: 0.85 });
        if (anatomy.suspicious) return t.warn('回放与篡改测试都符合预期，但签名本身的格式不正常。', { ...x, score: 0.6 });
        return t.pass('原样带回被接受，改掉一个字符后被 400 拒绝并指明是签名问题：签名经过了上游的真实验签。', x);
      }
      if (replayState === 'accepted' && tamperState === 'accepted')
        return t.fail('签名被改掉一个字符后依然调通了。官方接口一定会拒绝它——说明历史里的思考块在转发时被网关丢弃或重写了，或者上游根本不是会验签的官方后端。', {
          ...x,
          score: 0,
          finding: { tone: 'bad', text: '篡改过的思维链签名被接受：思考块没有经过官方验签' },
        });
      if (replayState === 'rejected' && tamperState === 'rejected')
        return t.fail(`连原样带回的思考块也被拒绝了（${clip(failureText(replay), 100)}）。网关返回的签名在下一次请求时不被上游承认：签名是拼出来的，或前后两次请求落在了互不相认的上游渠道上。带思考的多轮对话在这里会直接报错。`, {
          ...x,
          score: 0.1,
          finding: { tone: 'bad', text: '原样带回的思考块被拒绝：签名不被上游承认或渠道在轮换' },
        });
      return t.fail('原样带回被拒绝，篡改后的反而被接受：签名校验的行为与官方完全相反。', { ...x, score: 0, finding: { tone: 'bad', text: '思维链签名校验行为异常' } });
    },
  },
];
