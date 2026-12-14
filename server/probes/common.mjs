// 各探针共用的小工具。
import { findCodes, hasCode, saysNoImage, upper } from '../lib/answers.mjs';
import { hamming } from '../util/rng.mjs';

/** 留给回答的 token 余量。默认开启思考的新型号会先消耗一部分，给少了会只剩思考没有正文。 */
export const ANSWER_TOKENS = 1024;

export const NO_IMAGE_HINT = '如果你没有收到图片、看不到图片，只回复 NOIMAGE。';

/** 网关/上游是否以"图片相关"的理由拒绝了请求（而不是限流之类的临时故障）。 */
export function imageRejected(r) {
  if (!r || r.ok || r.netError) return false;
  if (![400, 404, 413, 415, 422, 501].includes(r.status)) return false;
  return /image|vision|multimodal|multi-modal|media|mime|gif|webp|png|jpeg|animated|frame|attachment|content.?type|unsupported|not support|图片|图像|视觉|多模态|不支持/i.test(`${r.error?.type ?? ''} ${r.error?.message ?? ''} ${r.error?.raw ?? ''}`);
}

/**
 * 把"读验证码"的回答归类：
 *   correct  读对
 *   near     只差一位（多半是真看了图但认错一个字符）
 *   blind    明确表示没看到图 / 没给出任何代码
 *   wrong    给了一个完全不相干的代码（图没到模型，模型在瞎猜）
 */
export function judgeCode(text, code) {
  if (hasCode(text, code)) return 'correct';
  if (saysNoImage(text)) return 'blind';
  const found = findCodes(text, code.length);
  if (!found.length) return 'blind';
  return found.some((c) => hamming(c, upper(code)) <= 1) ? 'near' : 'wrong';
}

export const CODE_VERDICT_ZH = { correct: '读对', near: '错一位', blind: '没看到图', wrong: '瞎猜', rejected: '被拒绝', error: '请求失败' };

/** 一条用户消息：若干图片 + 一段文字。 */
export function userWith(parts, text) {
  return [{ role: 'user', content: [...parts, { type: 'text', text }] }];
}

/** 只含一段文字的用户消息。 */
export function userText(text) {
  return [{ role: 'user', content: text }];
}

/** 关闭思考（型号允许时）—— 用在只需要用量数字、不需要回答质量的请求上，省钱也省时间。 */
export function quiet(t) {
  return t.traits.thinking?.supported ? { thinking: 'off' } : {};
}
