// 模拟中转站 · 生成机制：分词计数、图片计费、提示词缓存、思考签名、max_tokens / 停止序列。
// 诚实模式下尽量贴近官方后端的行为，这样检测站对"好站"的判定也能被验证（不能只验证能抓坏站）。
import { createHmac, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolveFamily, claudeImageTokens, imageTokenCandidates } from '../server/engine/families.mjs';
import { imageInfo } from '../server/media/inspect.mjs';
import { answerFor } from './answers.mjs';
import { chunksOf, rid } from './format.mjs';

const SECRET = randomBytes(32);
const CJK = '一-鿿぀-ヿ가-힯';
const WORD_RE = new RegExp(`[${CJK}]|[^\\s${CJK}]+`, 'g');

/** 简化分词器：CJK 一字一 token，其余按"每 4 个字符一个 token"向上取整。"x x x" 恰好是 0.5 token/字符。 */
export function countTokens(text) {
  let n = 0;
  for (const w of String(text ?? '').match(WORD_RE) ?? []) n += w.length <= 1 ? 1 : Math.ceil(w.length / 4);
  return n;
}

function imageTokens(bytes, family, flags) {
  const info = imageInfo(bytes);
  if (!info) return 0;
  if (flags['fake-vision']) return 0; // 图片被丢弃，自然不计费
  if (flags['ocr-proxy']) return 12; // 只剩 OCR 出来的几个字
  if (flags.downscale) return 85;
  const frames = flags['all-frames'] && info.animated ? info.frames : 1;
  if (family.vendor === 'anthropic') return frames * claudeImageTokens(info.width, info.height, family.traits.imageTier).tokens;
  const id = family.vendor === 'google' ? 'gemini-258' : 'openai-tile';
  return frames * imageTokenCandidates(info.width, info.height).find((c) => c.id === id).tokens;
}

function partTokens(p, family, flags) {
  switch (p.type) {
    case 'text':
      return countTokens(p.text);
    case 'image':
      return imageTokens(p.bytes, family, flags);
    case 'document': {
      const pages = (p.bytes.toString('latin1').match(/\/Type\s*\/Page(?!s)/g) ?? []).length || 1;
      return pages * 1500;
    }
    case 'tool_use':
      return 12 + countTokens(JSON.stringify(p.input ?? {}));
    case 'tool_result':
      return 6 + countTokens(p.content);
    case 'thinking':
      return countTokens(p.text) + 8;
    default:
      return 4;
  }
}

/** 把请求展开成有序的片段列表（工具 → system → 消息），每段带 token 数和缓存断点标记。 */
function segments(N, family, flags) {
  const segs = [];
  if (N.tools.length) segs.push({ key: JSON.stringify(N.tools), tokens: 40 + countTokens(JSON.stringify(N.tools)), cache: false });
  for (const b of N.systemBlocks) segs.push({ key: `S:${b.text}`, tokens: countTokens(b.text), cache: b.cache });
  for (const m of N.messages) {
    segs.push({ key: `R:${m.role}`, tokens: 3, cache: false });
    for (const p of m.parts) segs.push({ key: `${p.type}:${p.text ?? p.content ?? (p.bytes ? createHash('sha1').update(p.bytes).digest('hex') : JSON.stringify(p.input ?? ''))}`, tokens: partTokens(p, family, flags), cache: Boolean(p.cache) });
  }
  return segs;
}

export function inputTokens(N, flags = {}) {
  const family = resolveFamily(N.model);
  return 7 + segments(N, family, flags).reduce((a, s) => a + s.tokens, 0);
}

// ── 提示词缓存 ────────────────────────────────────────────────────────────────

const cacheStore = new Map();

function applyCache(N, family, flags, total, hidden) {
  const segs = segments(N, family, flags);
  let last = -1;
  segs.forEach((s, i) => {
    if (s.cache) last = i;
  });
  if (last < 0 || flags['no-cache'] || flags.kiro) return { read: 0, write: 0 };
  const prefix = 7 + segs.slice(0, last + 1).reduce((a, s) => a + s.tokens, 0);
  const min = family.traits.cacheMinTokens ?? 1024;
  // 上游判断"够不够长"时，隐藏前缀也算在内
  if (prefix + hidden < min) return { read: 0, write: 0 };
  const key = createHash('sha1').update(`${N.model}\n${segs.slice(0, last + 1).map((s) => s.key).join('\n')}`).digest('hex');
  const hit = cacheStore.get(key);
  if (hit && hit > Date.now()) return { read: Math.min(prefix, total), write: 0 };
  cacheStore.set(key, Date.now() + 300_000);
  return { read: 0, write: Math.min(prefix, total) };
}

// DeepSeek 官方接口的缓存是自动的：不用任何标记，只要请求的开头和之前某次请求（截到某条消息结束）完全相同，就按前缀命中。
const prefixStore = new Map();

function prefixCache(N, family, flags, total) {
  const hash = createHash('sha1').update(N.model);
  const segs = segments(N, family, flags);
  const marks = [];
  let acc = 7;
  let hit = 0;
  segs.forEach((s, i) => {
    hash.update(`\n${s.key}`);
    acc += s.tokens;
    if (i + 1 < segs.length && !segs[i + 1].key.startsWith('R:')) return; // 只在一条消息结束的位置建缓存
    const key = hash.copy().digest('hex');
    if (acc >= 1024 && (prefixStore.get(key) ?? 0) > Date.now()) hit = Math.floor(acc / 64) * 64; // 命中按 64 token 的整数倍计
    marks.push(key);
  });
  for (const key of marks) prefixStore.set(key, Date.now() + 600_000);
  return Math.min(hit, total);
}

// ── 思考签名 ──────────────────────────────────────────────────────────────────

export function signThinking(text) {
  const payload = Buffer.concat([Buffer.from([0x12, 0x04]), randomBytes(238)]);
  const mac = createHmac('sha256', SECRET).update(payload).update(String(text)).digest();
  return Buffer.concat([payload, mac]).toString('base64');
}

export function verifyThinking(text, signature) {
  const buf = Buffer.from(String(signature ?? ''), 'base64');
  if (buf.length !== 272) return false;
  const mac = createHmac('sha256', SECRET).update(buf.subarray(0, 240)).update(String(text)).digest();
  return timingSafeEqual(mac, buf.subarray(240));
}

// ── 生成 ──────────────────────────────────────────────────────────────────────

const EFFORT_TOKENS = { low: 40, medium: 150, high: 420, xhigh: 700, max: 900 };

function truncate(text, budget) {
  let used = 0;
  let out = '';
  for (const c of chunksOf(text)) {
    const n = countTokens(c);
    if (used + n > budget) return { text: out, tokens: used, cut: true };
    used += n;
    out += c;
  }
  return { text: out, tokens: used, cut: false };
}

/**
 * 根据内部请求和（可选的）标准答案，生成内部结果 R。
 * @param {object} N 内部请求
 * @param {any} oracle
 * @param {Record<string, boolean>} flags persona 开关
 */
export function generate(N, oracle, flags) {
  const family = resolveFamily(N.model);
  const claude = family.vendor === 'anthropic';
  const convert = Boolean(flags.converter);
  const ans = answerFor(N, oracle, flags);

  // 思考
  let thinking = null;
  let reasoning = 0;
  // DeepSeek 官方接口的思考默认开启（ans.think）：不用带任何参数，思考过程放在 reasoning_content 里
  const dsOfficial = family.vendor === 'deepseek' && N.protocol === 'openai-chat' && !flags['ds-proxy'];
  const wantsThinking = ((N.thinking === 'adaptive' || N.thinking === 'enabled') && family.traits.thinking?.supported !== false) || Boolean(ans.think && dsOfficial);
  if (wantsThinking && !flags['drop-thinking']) {
    reasoning = EFFORT_TOKENS[N.effort] ?? 150;
    const shown = N.display === 'summarized' || family.traits.thinking?.defaultDisplay !== 'omitted' || N.protocol !== 'anthropic';
    const body = shown ? `Let me work through this step by step. ${'I check each condition, combine the constraints and verify the result. '.repeat(Math.max(1, Math.round(reasoning / 60)))}` : '';
    thinking = { text: body, signature: N.protocol === 'anthropic' ? (convert || flags.kiro ? null : flags['forged-sig'] ? `thinking_local_${rid(40)}` : signThinking(body)) : null };
  }

  // 正文：停止序列 → max_tokens
  let text = ans.text ?? '';
  let stopReason = 'end';
  let stopSequence = null;
  if (!flags['drop-stop']) {
    for (const s of N.stop ?? []) {
      const i = text.indexOf(s);
      if (i >= 0) {
        text = text.slice(0, i);
        stopReason = 'stop_sequence';
        stopSequence = s;
      }
    }
  }
  const limit = flags.truncator ? Math.max(4096, N.maxTokens ?? 0) : N.maxTokens ?? 4096; // truncator：无视用户的 max_tokens
  let budget = limit;
  if (thinking) {
    reasoning = Math.min(reasoning, budget);
    budget -= reasoning;
  }
  const toolCalls = [];
  let outTokens = reasoning;
  if (ans.toolCall) {
    // Kiro 的后端在 AWS 一侧，工具调用 ID 是 tooluse_ 开头
    toolCalls.push({ id: flags.kiro ? `tooluse_${rid(22)}` : claude && N.protocol === 'anthropic' && !convert ? `toolu_01${rid(22)}` : `call_${rid(24)}`, name: ans.toolCall.name, input: ans.toolCall.input });
    outTokens += 14 + countTokens(JSON.stringify(ans.toolCall.input));
    stopReason = 'tool_use';
    text = '';
  } else {
    const t = truncate(text, budget);
    if (t.cut) {
      text = t.text;
      stopReason = 'max_tokens';
      stopSequence = null;
    }
    outTokens += t.tokens;
  }

  // 官方联网工具
  const serverBlocks = [];
  let searches = 0;
  let grounding = null;
  if (ans.serverSearch && !convert) {
    if (N.protocol === 'anthropic') {
      const id = `srvtoolu_01${rid(22)}`;
      serverBlocks.push({ type: 'server_tool_use', id, name: 'web_search', input: { query: 'IANA reserved example domains RFC' } });
      serverBlocks.push({ type: 'web_search_tool_result', tool_use_id: id, content: [{ type: 'web_search_result', url: 'https://www.iana.org/help/example-domains', title: 'Example Domains', encrypted_content: randomBytes(96).toString('base64'), page_age: null }] });
      searches = 1;
    } else if (N.protocol === 'gemini') {
      grounding = { webSearchQueries: ['IANA reserved example domains RFC'], groundingChunks: [{ web: { uri: 'https://www.iana.org/help/example-domains', title: 'iana.org' } }] };
    }
  }

  // 用量
  const hidden = flags['stealth-injector'] ? 300 : 0;
  let input = inputTokens(N, flags) + (searches ? 6000 : 0);
  let cache = N.protocol === 'anthropic' && !convert ? applyCache(N, family, flags, input, hidden) : null;
  if (dsOfficial) cache = { read: prefixCache(N, family, flags, input), write: 0 };
  let uncached = input - (cache ? cache.read + cache.write : 0);
  if (flags.ccmax) uncached += 16; // 订阅号池在前面加的那一句 "You are Claude Code, …"
  if (flags.kiro) uncached += 1200; // Kiro 自己的系统提示词
  if (flags.injector || flags.mixedB) {
    // 隐藏的系统提示词：网关把它缓存在自己的账号下，体现为凭空多出来的缓存读取
    if (cache) cache.read += flags.mixedB ? 1800 : 2600;
    else uncached += 2600;
  }
  let output = outTokens;
  if (flags.inflator) {
    uncached = Math.round(uncached * 1.5);
    output = Math.round(output * 1.6);
  }
  const usage = { input: uncached, output, reasoning: reasoning || undefined, searches, cacheRead: cache ? cache.read : undefined, cacheWrite: cache ? cache.write : undefined };
  if (claude && N.protocol === 'anthropic' && !convert && reasoning) usage.extra = { output_tokens_details: { thinking_tokens: reasoning } };
  if (convert && N.protocol === 'anthropic') usage.extra = { prompt_tokens: uncached, completion_tokens: output, total_tokens: uncached + output };

  const idByProtocol = { anthropic: convert || flags.kiro ? `msg_${randomUUID()}` : `msg_01${rid(22)}`, 'openai-chat': dsOfficial ? randomUUID() : `chatcmpl-${rid(29)}`, 'openai-responses': `resp_${rid(48)}`, gemini: rid(22) };
  return {
    id: idByProtocol[N.protocol],
    model: flags.mixedB ? 'claude-sonnet-4-6' : N.model,
    text,
    thinking,
    toolCalls,
    serverBlocks,
    grounding,
    stopReason,
    stopSequence,
    usage,
    outputTokens: outTokens,
    pace: ans.pace ?? 1,
    // Chat 协议的两个细节：DeepSeek 官方的用量字段与 system_fingerprint；第三方托管常见的空 fingerprint
    style: dsOfficial ? 'deepseek' : null,
    systemFingerprint: dsOfficial ? createHash('md5').update(`fp:${N.model}`).digest('hex') : flags['ds-proxy'] ? '' : undefined,
  };
}
