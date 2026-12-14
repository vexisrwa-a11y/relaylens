// 动图识别维度。
//
// 每一帧放一个不同的验证码，模型答出哪几个，就知道哪几帧真正进入了模型：
//   first-frame    只读首帧（多数官方接口的做法）
//   all-frames     读出全部帧（上游原生支持动图，或网关把动图拆成多张图提交 —— 后者会按多张图计费）
//   last-frame / partial / middle   只读到末帧 / 一部分帧 / 中间某一帧
//   default-image  APNG 专有：读到的是"默认图"而不是动画帧
//   blind          请求成功了，但模型说没看到图（动图在链路里被悄悄丢弃）
//   hallucinated   给出了任何一帧里都没有的代码（瞎猜）
//   rejected       网关/上游明确拒绝
//
// 官方文档对动图行为没有明确承诺，所以这里的"预期"只作参考基线：
// 与预期不同记为"存疑"而不是"未通过"；真正的硬伤只有 blind 和 hallucinated。
// 配了官方对照组时，以对照组的实际行为为准。
import { encodeGIF } from '../media/gif.mjs';
import { encodeAPNG } from '../media/png.mjs';
import { encodeAnimatedWebP } from '../media/webp.mjs';
import { codeFrames, motionFrames } from '../media/scenes.mjs';
import { findCodes, saysNoImage, clip, upper } from '../lib/answers.mjs';
import { ANSWER_TOKENS, NO_IMAGE_HINT, imageRejected, judgeCode, CODE_VERDICT_ZH, userWith } from './common.mjs';

export const ANIM_CLASS_ZH = {
  'first-frame': '只读首帧',
  'all-frames': '读出全部帧',
  'last-frame': '只读末帧',
  partial: '读出部分帧',
  middle: '只读中间某一帧',
  'default-image': '读到默认图（未进入动画帧）',
  blind: '没看到图',
  hallucinated: '瞎猜',
  rejected: '被拒绝',
  error: '请求失败',
};

const LIST_PROMPT = (n) =>
  `这是一张图片，它可能是动图。请列出你在图片里能看到的所有 ${n} 位验证码（大写字母和数字）：只能看到一个画面就只写一个；能看到多帧就按出现顺序全部写出。只输出验证码，用英文逗号分隔，不要解释。${NO_IMAGE_HINT}`;

/** 根据回答里出现了哪些帧的验证码来归类。frames 按播放顺序排列。 */
export function classifyFrames(text, frames, { defaultCode = null } = {}) {
  const all = defaultCode ? [defaultCode, ...frames] : frames;
  const found = findCodes(text, frames[0].length);
  const seen = all.filter((c) => found.includes(upper(c)));
  const seenFrames = frames.filter((c) => seen.includes(c));
  let cls;
  if (!seen.length) cls = saysNoImage(text) || !found.length ? 'blind' : 'hallucinated';
  else if (defaultCode && seen.length === 1 && seen[0] === defaultCode) cls = 'default-image';
  else if (seenFrames.length === frames.length) cls = 'all-frames';
  else if (seenFrames.length === 1 && seenFrames[0] === frames[0]) cls = 'first-frame';
  else if (seenFrames.length === 1 && seenFrames[0] === frames[frames.length - 1]) cls = 'last-frame';
  else if (seenFrames.length === 1) cls = 'middle';
  else cls = 'partial';
  return { cls, seen, indexes: seenFrames.map((c) => frames.indexOf(c) + 1), extra: found.filter((c) => !all.includes(c)) };
}

const noVision = (t) => (t.traits.vision === false ? '该型号官方不支持图片输入' : null);

/** 把归类结果翻译成探针结论。 */
function conclude(t, { cls, indexes, extra }, { kind, total, x, staticOk = null }) {
  const expected = t.traits.animatedImage?.expected ?? null;
  const zh = ANIM_CLASS_ZH[cls];
  const metrics = { ...(x.metrics ?? {}), animClass: cls };
  const out = { ...x, metrics };
  const ref = expected ? `官方参考行为是"${ANIM_CLASS_ZH[expected]}"` : '该型号没有官方基线';
  switch (cls) {
    case 'first-frame':
    case 'default-image':
      return t.pass(`${kind}：${zh}。${expected === 'first-frame' ? '与官方参考行为一致。' : '这是最常见的处理方式。'}`, { ...out, score: 1 });
    case 'all-frames': {
      const text = `${kind}：${total} 帧的验证码全部读出。`;
      if (expected === 'first-frame')
        return t.warn(`${text}${ref}——要么上游不是声称的模型，要么网关把动图拆帧后当成多张图片提交（会按多张图计费）。`, {
          ...out,
          score: 0.6,
          finding: { tone: 'warn', text: `${kind}被读出全部帧，与官方参考行为（只读首帧）不同` },
        });
      return t.pass(`${text}上游对动图做了逐帧处理。`, { ...out, score: 1 });
    }
    case 'last-frame':
    case 'middle':
    case 'partial': {
      const text = `${kind}：${zh}（第 ${indexes.join('、')} 帧，共 ${total} 帧）。`;
      return expected ? t.warn(`${text}${ref}。`, { ...out, score: 0.7 }) : t.pass(`${text}${ref}，仅记录。`, { ...out, score: 1 });
    }
    case 'hallucinated':
      return t.fail(`${kind}：模型给出了任何一帧里都没有的验证码（${extra.slice(0, 3).join('、')}）——动图没有到达模型，回答是编的。`, {
        ...out,
        score: 0,
        critical: staticOk === true,
        finding: { tone: 'bad', text: `${kind}：模型瞎猜内容，动图没有到达模型` },
      });
    default:
      return t.fail(`${kind}：请求成功了，但模型表示没有看到图片${staticOk ? '（同尺寸的静态图能读）' : ''}——动图在链路里被悄悄丢弃。`, {
        ...out,
        score: 0,
        finding: { tone: 'bad', text: `${kind}被悄悄丢弃：请求成功但模型看不到图` },
      });
  }
}

function rejected(t, r, kind, x = {}) {
  if (!imageRejected(r)) return t.upstreamError(r, kind);
  const text = `${kind}被拒绝：${clip(r.error?.message, 140)}`;
  const metrics = { ...(x.metrics ?? {}), animClass: 'rejected' };
  if (t.traits.animatedImage?.expected) return t.warn(`${text}。官方参考行为是读取首帧而不是报错。`, { ...x, metrics, score: 0.5 });
  return t.info(`${text}。该型号对动图没有官方基线，仅记录。`, { ...x, metrics });
}

export const probes = [
  {
    id: 'anim.gif',
    group: 'animation',
    title: '动态 GIF',
    desc: '一张 4 帧的动态 GIF，每帧一个不同的验证码；同时发一张只含首帧的静态 GIF 作对照，并比较两者的输入 token —— 动图被拆成多张图提交时，token 会成倍增加。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 2, tin: 900, tout: 60 },
    needs: noVision,
    async run(t) {
      const { frames, codes } = codeFrames(t.rng, 4);
      const anim = t.image(encodeGIF(frames, { delayMs: 700 }), { label: '动态 GIF（4 帧）', truth: codes.join(' → ') });
      const still = t.image(encodeGIF([frames[0]]), { label: '静态 GIF（首帧）', truth: codes[0] });
      const [ra, rs] = await Promise.all([
        t.call({ messages: userWith([anim], LIST_PROMPT(4)), maxTokens: ANSWER_TOKENS }, { label: '动态 GIF', oracle: { kind: 'anim', container: 'gif', frames: codes, text: codes[0] } }),
        t.call({ messages: userWith([still], LIST_PROMPT(4)), maxTokens: ANSWER_TOKENS }, { label: '静态 GIF', oracle: { kind: 'ocr', format: 'gif', text: codes[0] } }),
      ]);
      const staticVerdict = rs.ok ? judgeCode(rs.response.text, codes[0]) : imageRejected(rs) ? 'rejected' : 'error';
      const staticOk = staticVerdict === 'correct';
      const rows = [['静态 GIF（首帧）', codes[0], rs.ok ? clip(rs.response.text, 60) : clip(rs.error?.message ?? rs.netError?.message, 80), CODE_VERDICT_ZH[staticVerdict]]];
      const x = { metrics: { staticGif: staticVerdict } };
      if (!ra.ok) {
        rows.push(['动态 GIF（4 帧）', codes.join(' → '), clip(ra.error?.message ?? ra.netError?.message, 80), imageRejected(ra) ? '被拒绝' : '请求失败']);
        x.table = { head: ['图片', '标准答案', '模型回答', '判定'], rows };
        if (imageRejected(ra) && staticVerdict === 'rejected') {
          const text = '静态和动态 GIF 都被拒绝：这条链路整体不支持 GIF 格式。';
          return (t.traits.imageFormats ?? []).includes('gif') ? t.fail(`${text}官方接口是支持 GIF 的。`, { ...x, metrics: { ...x.metrics, animClass: 'rejected' }, score: 0 }) : t.info(text, { ...x, metrics: { ...x.metrics, animClass: 'rejected' } });
        }
        return rejected(t, ra, '动态 GIF', x);
      }
      const c = classifyFrames(ra.response.text, codes);
      rows.push(['动态 GIF（4 帧）', codes.join(' → '), clip(ra.response.text, 60), ANIM_CLASS_ZH[c.cls]]);
      x.table = { head: ['图片', '标准答案', '模型回答', '判定'], rows };
      const ua = ra.response.usage.promptTotal;
      const us = rs.ok ? rs.response.usage.promptTotal : null;
      const details = [];
      if (ua != null && us != null && us > 0) {
        const ratio = ua / us;
        x.metrics.animTokenRatio = Math.round(ratio * 100) / 100;
        x.kv = { '动图请求输入 token': ua, '静态图请求输入 token': us, 比值: ratio.toFixed(2) };
        if (ratio >= 1.6) details.push(`动图请求的输入 token 是静态图的 ${ratio.toFixed(1)} 倍：动图是按多帧（多张图）计费的。`);
        else details.push('动图与静态图的输入 token 基本相同：动图按单张图计费。');
      }
      if (staticVerdict !== 'correct' && staticVerdict !== 'error') details.push(`对照用的静态 GIF 结果为"${CODE_VERDICT_ZH[staticVerdict]}"。`);
      const out = conclude(t, c, { kind: '动态 GIF', total: 4, x, staticOk });
      out.details = details;
      t.shared.data.gifClass = c.cls;
      return out;
    },
  },

  {
    id: 'anim.apng',
    group: 'animation',
    title: '动态 PNG（APNG）',
    desc: 'APNG 文件里"默认图"和 3 个动画帧各是一个不同的验证码。只认 PNG 的解码器会读到默认图，支持 APNG 的会读到动画帧 —— 由此可以看出图片在链路上是被哪一类解码器处理的。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 500, tout: 40 },
    needs: noVision,
    async run(t) {
      const { frames, codes } = codeFrames(t.rng, 4);
      const [defaultCode, ...animCodes] = codes;
      const bytes = encodeAPNG(frames.slice(1), { delayMs: 700, defaultImage: frames[0] });
      const part = t.image(bytes, { label: 'APNG（默认图 + 3 帧）', truth: `默认图 ${defaultCode}；动画帧 ${animCodes.join(' → ')}`, preview: encodeGIF(frames, { delayMs: 700 }) });
      const r = await t.call(
        { messages: userWith([part], LIST_PROMPT(4)), maxTokens: ANSWER_TOKENS },
        { label: 'APNG', oracle: { kind: 'anim', container: 'apng', frames: animCodes, defaultCode, text: defaultCode } },
      );
      if (!r.ok) return rejected(t, r, 'APNG');
      const c = classifyFrames(r.response.text, animCodes, { defaultCode });
      const x = { expected: `默认图 ${defaultCode}；动画帧 ${animCodes.join(' → ')}`, observed: clip(r.response.text, 80), metrics: {} };
      const out = conclude(t, c, { kind: 'APNG', total: 3, x });
      out.metrics.apngClass = c.cls;
      delete out.metrics.animClass;
      return out;
    },
  },

  {
    id: 'anim.webp',
    group: 'animation',
    title: '动态 WebP',
    desc: '一张 3 帧的动态 WebP，每帧一个不同的验证码。动态 WebP 是最容易在转码环节出问题的格式。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 500, tout: 40 },
    needs: noVision,
    async run(t) {
      const { frames, codes } = codeFrames(t.rng, 3, { w: 280, h: 160 });
      const part = t.image(encodeAnimatedWebP(frames, { delayMs: 700 }), { label: '动态 WebP（3 帧）', truth: codes.join(' → '), preview: encodeGIF(frames, { delayMs: 700 }) });
      const r = await t.call(
        { messages: userWith([part], LIST_PROMPT(4)), maxTokens: ANSWER_TOKENS },
        { label: '动态 WebP', oracle: { kind: 'anim', container: 'webp', frames: codes, text: codes[0] } },
      );
      if (!r.ok) return rejected(t, r, '动态 WebP');
      const c = classifyFrames(r.response.text, codes);
      const x = { expected: codes.join(' → '), observed: clip(r.response.text, 80), metrics: {} };
      const out = conclude(t, c, { kind: '动态 WebP', total: 3, x });
      out.metrics.webpClass = c.cls;
      delete out.metrics.animClass;
      return out;
    },
  },

  {
    id: 'anim.motion',
    after: ['anim.gif'],
    group: 'animation',
    title: '帧间运动理解',
    desc: '一张 5 帧的 GIF：红色圆点朝某个方向移动，图里没有任何文字。只看任意一帧都无法判断方向 —— 答对说明多帧画面真的进入了模型，可以和"读出全部帧"的结论互相印证。',
    level: 'standard',
    weight: 1,
    severity: 'info',
    comparable: true,
    cost: { req: 1, tin: 500, tout: 30 },
    needs: noVision,
    async run(t) {
      const { frames, direction } = motionFrames(t.rng, 5);
      const part = t.image(encodeGIF(frames, { delayMs: 350 }), { label: '运动 GIF（5 帧）', truth: `圆点向 ${direction} 移动` });
      const prompt = `图中有一个红色圆点和一个蓝色方块。红色圆点在朝哪个方向移动？只回答一个词：LEFT、RIGHT、UP 或 DOWN。如果画面是静止的、无法判断方向，回答 STATIC。${NO_IMAGE_HINT}`;
      const r = await t.call({ messages: userWith([part], prompt), maxTokens: ANSWER_TOKENS }, { label: '运动 GIF', oracle: { kind: 'motion', direction, text: 'STATIC' } });
      if (!r.ok) return rejected(t, r, '运动 GIF');
      const text = upper(r.response.text);
      const said = ['LEFT', 'RIGHT', 'UP', 'DOWN', 'STATIC'].filter((d) => new RegExp(`\\b${d}\\b`).test(text));
      const answer = said.length === 1 ? said[0] : saysNoImage(text) ? 'NOIMAGE' : 'UNCLEAR';
      const gif = t.shared.data.gifClass;
      const x = { expected: direction, observed: clip(r.response.text, 60), metrics: { motion: answer === direction ? 'correct' : answer === 'STATIC' ? 'static' : 'wrong' } };
      if (answer === direction) {
        const note = gif === 'first-frame' ? '（但上一项里它只读出了首帧的验证码，两项结论不完全一致，可多测几次）' : '';
        return t.info(`答对了运动方向（${direction}）：多帧画面确实进入了模型${note}。`, x);
      }
      if (answer === 'STATIC') {
        const note = gif === 'all-frames' ? '——但"动态 GIF"一项里它读出了全部帧的验证码，两项结论矛盾，值得留意' : '，与"只读首帧"的行为一致';
        return t.info(`模型认为画面是静止的：只有一帧进入了模型${note}。`, x);
      }
      if (answer === 'NOIMAGE') return t.warn('模型表示没有看到图片。', x);
      return t.warn(`模型回答 ${answer}，实际方向是 ${direction}：没有看到多帧画面却给出了方向，属于猜测。`, x);
    },
  },

  {
    id: 'anim.long',
    group: 'animation',
    title: '长动图抽帧上限',
    desc: '一张 12 帧的 GIF，每帧一个验证码。看模型能读出其中哪些帧，用来估计链路上的抽帧策略（只取首帧、等间隔抽 N 帧，还是全部保留）。',
    level: 'deep',
    weight: 1,
    severity: 'info',
    comparable: true,
    cost: { req: 1, tin: 900, tout: 120 },
    needs: noVision,
    async run(t) {
      const { frames, codes } = codeFrames(t.rng, 12, { w: 240, h: 150 });
      const part = t.image(encodeGIF(frames, { delayMs: 300 }), { label: '动态 GIF（12 帧）', truth: codes.join(' → ') });
      const r = await t.call(
        { messages: userWith([part], LIST_PROMPT(4)), maxTokens: ANSWER_TOKENS },
        { label: '12 帧 GIF', oracle: { kind: 'anim', container: 'gif', frames: codes, text: codes[0] } },
      );
      if (!r.ok) return rejected(t, r, '12 帧 GIF');
      const c = classifyFrames(r.response.text, codes);
      const x = { expected: codes.join(' → '), observed: clip(r.response.text, 160), metrics: { longFrames: c.indexes.length, longClass: c.cls } };
      if (c.cls === 'blind' || c.cls === 'hallucinated') return t.warn(`12 帧 GIF：${ANIM_CLASS_ZH[c.cls]}。`, x);
      return t.info(`12 帧里读出了 ${c.indexes.length} 帧（第 ${c.indexes.join('、')} 帧）。`, x);
    },
  },
];
