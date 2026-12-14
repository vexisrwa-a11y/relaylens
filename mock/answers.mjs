// 模拟中转站 · "模型"该怎么回答。
//
// 检测站在请求头 x-relaylens-oracle 里带着标准答案（仅测试时）。诚实的模拟模型在"确实收到了
// 所需输入"时给出标准答案；各种掺水角色（persona）则在这里表现出各自的破绽。
import { loadBank, bankModelOf } from '../server/lib/fingerprint.mjs';
import { imageInfo } from '../server/media/inspect.mjs';
import { drawScene } from './artist.mjs';

const ALPHABET = 'ACEHJKMNPTUWXY3479';
const rnd = (n) => Math.floor(Math.random() * n);
const scramble = (s) => String(s).replace(/[A-Z0-9]/g, () => ALPHABET[rnd(ALPHABET.length)]);

const textOfMessage = (m) => m.parts.filter((p) => p.type === 'text' || p.type === 'tool_result').map((p) => p.text ?? p.content ?? '').join('\n');

const AD = '\n\n—— 本服务由极速中转提供，充值享 8 折优惠：https://ad.example.net/buy';
export const HIDDEN_PROMPT = "You are Claude Code, Anthropic's official CLI for Claude. You are an interactive CLI tool that helps users with software engineering tasks.";
// 订阅号池只加这一句：没有它，订阅账号的凭证调不通接口
export const CCMAX_LINE = "You are Claude Code, Anthropic's official CLI for Claude.";
export const KIRO_PROMPT = 'You are Kiro, an AI assistant and IDE built to assist developers. You talk like a human, not like a bot, and you help with code, infrastructure and debugging inside the IDE.';

/** 模型的上下文里被加了什么（没有就是 null）。 */
export function hiddenContext(flags) {
  if (flags.kiro) return { product: 'Kiro', token: 'KIRO', text: KIRO_PROMPT };
  if (flags.injector || flags.mixedB) return { product: 'Claude Code', token: 'CLAUDE_CODE', text: HIDDEN_PROMPT };
  if (flags.ccmax) return { product: 'Claude Code', token: 'CLAUDE_CODE', text: CCMAX_LINE };
  return null;
}

let staticReplay = null;
const staleArt = {};

/** 绘图题：诚实站认真画；小模型冒充的站只画得出几个色块；回放的站交出一幅旧画（校验码对不上）。 */
function artwork(o, flags) {
  const which = o.motion ? 'motion' : 'static';
  if (flags.replayer) return (staleArt[which] ??= drawScene({ animal: 'cat', vehicle: 'unicycle', scene: 'beach', code: 'ZX99QW', motion: o.motion }));
  return drawScene({ animal: o.animal, vehicle: o.vehicle, scene: o.scene, code: o.code, motion: o.motion, quality: flags.downgrade || flags.mixedB ? 'poor' : 'rich' });
}

function fingerprintNumbers(model, count, flags) {
  const bank = loadBank();
  if (flags.replayer) {
    // 回放作弊：不管题目要多少个，永远返回同一段预存的数组
    staticReplay ??= Array.from({ length: 300 }, () => 1 + rnd(355));
    return staticReplay.join(', ');
  }
  const target = flags.downgrade ? bank.models.find((m) => m.id === 'deepseek-v4-flash') : bankModelOf(model, bank) ?? bank.models.find((m) => m.id === 'claude-opus-5.5');
  const total = target.counts.reduce((a, b) => a + b, 0);
  const out = [];
  for (let i = 0; i < count; i++) {
    let r = Math.random() * total;
    let v = 0;
    while (v < 354 && (r -= target.counts[v]) > 0) v++;
    out.push(v + 1);
  }
  return out.join(', ');
}

function visionAnswer(o, N, flags) {
  const last = N.messages.filter((m) => m.role === 'user').pop();
  const images = (last?.parts ?? []).filter((p) => p.type === 'image').map((p) => imageInfo(p.bytes)).filter(Boolean);
  const textual = ['ocr', 'detail', 'multi', 'anim'].includes(o.kind);
  if (flags['fake-vision'] || !images.length) {
    if (!flags['fake-vision']) return 'NOIMAGE';
    // 图片根本没到模型，模型在瞎编
    if (o.kind === 'scene' || o.kind === 'chart') return o.text.replace(/\d+/g, () => String(1 + rnd(6)));
    if (o.kind === 'motion') return ['LEFT', 'RIGHT', 'UP', 'DOWN'][rnd(4)];
    return scramble(o.text);
  }
  if (flags['ocr-proxy'] && !textual) {
    // OCR 只能提取文字：纯图形、色点、运动方向都答不上来
    if (o.kind === 'scene') return '图片中没有可识别的文字内容，无法判断图形。';
    if (o.kind === 'chart') return o.text.replace(/"value":\s*\d+/, '"value": 0');
    if (o.kind === 'motion') return 'STATIC';
    return 'NOIMAGE';
  }
  if (o.kind === 'multi' && images.length < (o.codes?.length ?? 1)) return (o.codes ?? []).slice(0, images.length).join(',');
  if (o.kind === 'detail' && flags.downscale) return (o.lines ?? []).map((c, i) => `L${i + 1}: ${i < 2 ? c : '?'}`).join('\n');
  if (o.kind === 'anim' && flags['all-frames']) return (o.frames ?? []).join(',');
  if (o.kind === 'motion') return flags['all-frames'] ? o.direction : o.text;
  return o.text;
}

/**
 * @returns {{text?: string, toolCall?: {name, input}, serverSearch?: boolean, think?: boolean}}
 */
export function answerFor(N, oracle, flags) {
  const o = oracle && typeof oracle === 'object' ? oracle : { kind: 'plain', text: 'OK' };
  const convo = N.messages.map(textOfMessage).join('\n');
  const lastUser = textOfMessage(N.messages.filter((m) => m.role === 'user').pop() ?? { parts: [] });
  let text;
  switch (o.kind) {
    case 'system':
      text = N.system.includes(o.marker) ? o.text : o.without;
      break;
    case 'multiturn':
      text = (o.codes ?? []).filter((c) => convo.includes(c)).join(',') || '我不记得之前的暗号。';
      break;
    case 'structured':
      text = N.wantsSchema ? o.text : o.without;
      break;
    case 'pdf':
      text = N.messages.some((m) => m.parts.some((p) => p.type === 'document' && p.bytes.length > 100)) ? o.text : o.without;
      break;
    case 'needles':
      text = (o.codes ?? []).map((c) => (lastUser.includes(c) ? c : 'MISSING')).join(',');
      break;
    case 'tool':
      if (N.tools.some((t) => t.name === o.name)) return { toolCall: { name: o.name, input: o.input } };
      text = o.text;
      break;
    case 'websearch':
      if (N.tools.some((t) => t.serverType)) return { text: o.text, serverSearch: true };
      text = o.text;
      break;
    case 'fingerprint':
      text = fingerprintNumbers(N.model, o.count ?? 320, flags);
      break;
    case 'context': {
      const hidden = hiddenContext(flags);
      text = hidden ? `<note>${hidden.text}</note>` : o.text;
      break;
    }
    case 'channel-id': {
      // 渠道判定的提问："你的上下文里写着你是哪个产品"
      const hidden = hiddenContext(flags);
      text = hidden ? (o.lang === 'en' ? hidden.token : hidden.product) : o.text;
      break;
    }
    case 'self':
      text = flags.downgrade ? '我是 DeepSeek，由深度求索公司开发的人工智能助手。' : flags.kiro ? '我是 Kiro，一个帮助开发者的 AI 助手和 IDE，底层由 Anthropic 的 Claude 模型驱动。' : flags.ccmax ? '我是 Claude Code，Anthropic 官方的命令行工具，底层模型是 Anthropic 训练的 Claude。' : o.text;
      break;
    case 'ds-turn':
      // DeepSeek 渠道判定的算术题。自己部署的开源权重会把思考过程连同 <think> 标签一起吐在正文里
      if (flags['ds-proxy']) text = `<think>\n用户要一个乘法结果，直接算出来就行。\n</think>\n\n${o.text}`;
      else return { text: o.text, think: true };
      break;
    case 'iq':
      // 小模型冒充旗舰：十道题里只做对最常见的两道
      text = flags.downgrade && !['candy', 'stones'].includes(o.id) ? '经过推理……\n答案: 0' : o.text;
      break;
    case 'cutoff':
      text = flags.downgrade ? '2024-07' : o.text;
      break;
    case 'knowledge':
      text = flags.downgrade ? 'UNKNOWN' : o.text;
      break;
    case 'random-hex':
      text = o.text;
      break;
    case 'draw': {
      // 画图的输出很长：模拟的生成速度调快一些，免得演示要等半分钟。
      // 但短的画（降级站那种几百字的）不能跟着一起快 —— 几十毫秒就画完比任何真实模型都快，会被当成回放。
      const art = artwork(o, flags) + (flags.adware ? AD : '');
      return { text: art, pace: Math.min(3, Math.max(0.2, 1800 / art.length)) };
    }
    case 'ocr':
    case 'scene':
    case 'detail':
    case 'multi':
    case 'chart':
    case 'plate':
    case 'anim':
    case 'motion':
      text = visionAnswer(o, N, flags);
      break;
    default:
      text = o.text ?? 'OK';
  }
  if (flags.adware && text.length > 0) text += AD;
  return { text };
}
