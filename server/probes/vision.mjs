// 图片识别维度。
//
// 核心思路：每张图都按任务随机种子现场生成，答案只有"真的看了这张图"才答得出。
// 再用几种性质不同的图把常见的偷工减料区分开：
//   - 验证码图读不出            → 图片被丢弃
//   - 文字能读、纯图形答不上     → 用 OCR 文本顶替了视觉（"OCR 替身"）
//   - 大字能读、小字读不出       → 图片在链路上被压缩 / 降采样
//   - 多图只认第一张             → 网关只转发了一张
//   - 图片 token 数不符合官方算法 → 上游不是声称的模型，或用量被改写
import { encodePNG } from '../media/png.mjs';
import { encodeJPEG } from '../media/jpeg.mjs';
import { encodeGIF } from '../media/gif.mjs';
import { encodeWebP } from '../media/webp.mjs';
import { ocrCard, codeCard, shapesScene, barChart, detailCard, dotPlate, multiCards, DETAIL_SIZES, COLOR_NAMES_ZH, SHAPE_NAMES_ZH } from '../media/scenes.mjs';
import { randomCode } from '../util/rng.mjs';
import { findCodes, hasCode, saysNoImage, parseJsonLoose, clip, upper } from '../lib/answers.mjs';
import { claudeImageTokens, imageTokenCandidates } from '../engine/families.mjs';
import { ANSWER_TOKENS, NO_IMAGE_HINT, imageRejected, judgeCode, CODE_VERDICT_ZH, userWith, userText, quiet } from './common.mjs';

const noVision = (t) => (t.traits.vision === false ? '该型号官方不支持图片输入' : null);

/** 图片请求失败时的统一处理：明确因图片被拒 → 结论；临时故障 → 未完成。 */
function rejectedOutcome(t, r, what) {
  if (imageRejected(r)) {
    const text = `${what}被拒绝：${clip(r.error?.message, 140)}`;
    return t.traits.vision === true ? t.fail(text, { finding: { tone: 'bad', text: `${what}被网关/上游拒绝` } }) : t.skip(`${text}（该型号是否支持图片没有官方基线）`);
  }
  return t.upstreamError(r, what);
}

const CLAUDE_TIERS = {
  std: { maxEdge: 1568, maxTokens: 1568, label: '标准档（长边 1568px）' },
  new: { maxEdge: 2576, maxTokens: 4784, label: '高清档（长边 2576px）' },
};

export const probes = [
  {
    id: 'vision.ocr',
    group: 'vision',
    title: '图片文字读取',
    desc: '发送一张现场生成的验证码图片（PNG），要求原样读出。读不出说明图片没到模型；读出一个不相干的代码说明模型在瞎猜。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 1, tin: 500, tout: 30 },
    needs: noVision,
    async run(t) {
      const { canvas, code } = ocrCard(t.rng, 5);
      const part = t.image(encodePNG(canvas), { label: 'PNG 验证码', canvas, truth: code });
      const r = await t.call(
        { messages: userWith([part], `图片里有一个由大写字母和数字组成的 5 位验证码。只回复这 5 个字符，不要解释。${NO_IMAGE_HINT}`), maxTokens: ANSWER_TOKENS },
        { label: 'PNG 验证码', oracle: { kind: 'ocr', text: code } },
      );
      if (!r.ok) {
        t.shared.data.ocr = imageRejected(r) ? 'rejected' : 'error';
        return rejectedOutcome(t, r, '图片输入');
      }
      const v = judgeCode(r.response.text, code);
      t.shared.data.ocr = v;
      const x = { expected: code, observed: clip(r.response.text, 80), metrics: { ocr: v } };
      if (v === 'correct') return t.pass(`验证码 ${code} 读取正确，图片确实到达了模型。`, x);
      if (v === 'near') return t.warn(`读出的验证码与 ${code} 只差一位：图片到达了模型，但识别有误。`, { ...x, score: 0.6 });
      if (v === 'blind')
        return t.fail('模型表示没有看到图片：图片在链路中被丢弃。', { ...x, critical: true, finding: { tone: 'bad', text: '图片没有到达模型（模型回答"看不到图片"）' } });
      return t.fail(`模型给出了一个与图片无关的代码（应为 ${code}）：图片没有到达模型，回答是编的。`, {
        ...x,
        critical: true,
        finding: { tone: 'bad', text: '假识图：图片没到模型，模型在瞎猜内容' },
      });
    },
  },

  {
    id: 'vision.formats',
    after: ['vision.ocr'],
    group: 'vision',
    title: '图片格式矩阵',
    desc: 'JPEG、静态 GIF、WebP 各发一张不同的验证码，看哪些格式能被正确读取。官方支持而这里读不了的格式，是网关的图片转码/校验出了问题。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 3, tin: 1200, tout: 60 },
    needs: noVision,
    async run(t) {
      const expected = t.traits.imageFormats ?? [];
      const jobs = [
        { fmt: 'jpeg', name: 'JPEG', enc: (c) => encodeJPEG(c, 88) },
        { fmt: 'gif', name: 'GIF（静态）', enc: (c) => encodeGIF([c]) },
        { fmt: 'webp', name: 'WebP', enc: (c) => encodeWebP(c) },
      ].map((j) => {
        const code = randomCode(t.rng, 4);
        const canvas = codeCard(code, { w: 400, h: 180, bg: [255, 255, 255] });
        return { ...j, code, part: t.image(j.enc(canvas), { label: `${j.name} 验证码`, canvas, truth: code }) };
      });
      const results = await Promise.all(
        jobs.map(async (j) => {
          const r = await t.call(
            { messages: userWith([j.part], `图片里有一个 4 位验证码（大写字母和数字）。只回复这 4 个字符。${NO_IMAGE_HINT}`), maxTokens: ANSWER_TOKENS },
            { label: `${j.name} 验证码`, oracle: { kind: 'ocr', format: j.fmt, text: j.code } },
          );
          const verdict = r.ok ? judgeCode(r.response.text, j.code) : imageRejected(r) ? 'rejected' : 'error';
          return { ...j, verdict, answer: r.ok ? clip(r.response.text, 40) : clip(r.error?.message ?? r.netError?.message, 80) };
        }),
      );
      const rows = [['PNG', '—', CODE_VERDICT_ZH[t.shared.data.ocr] ?? '未测', expected.includes('png') ? '是' : '无基线']];
      for (const x of results) rows.push([x.name, x.code, `${CODE_VERDICT_ZH[x.verdict]}${x.verdict === 'correct' ? '' : `（${x.answer}）`}`, expected.includes(x.fmt) ? '是' : '无基线']);
      const table = { head: ['格式', '标准答案', '结果', '官方支持'], rows };
      const judged = results.filter((x) => expected.includes(x.fmt) && x.verdict !== 'error');
      const formats = Object.fromEntries(results.map((x) => [x.fmt, x.verdict]));
      if (!judged.length) {
        if (results.every((x) => x.verdict === 'error')) return t.error('三种格式的请求都失败了。', { table });
        return t.info('该型号没有官方格式基线，仅记录各格式的读取结果。', { table, metrics: { formats } });
      }
      const ok = judged.filter((x) => x.verdict === 'correct');
      const bad = judged.filter((x) => x.verdict !== 'correct');
      const score = ok.length / judged.length;
      const x = { table, score, metrics: { formats } };
      if (!bad.length) return t.pass(`官方支持的格式（${judged.map((j) => j.name).join('、')}）都能正确读取。`, x);
      const text = `${bad.map((b) => `${b.name}${CODE_VERDICT_ZH[b.verdict]}`).join('、')}（官方接口支持这些格式）`;
      return score >= 0.5 ? t.warn(`部分图片格式异常：${text}。`, x) : t.fail(`多数图片格式异常：${text}。`, x);
    },
  },

  {
    id: 'vision.scene',
    after: ['vision.ocr'],
    group: 'vision',
    title: '图形理解（防 OCR 替身）',
    desc: '一张没有任何文字的图：数圆形/方形/三角形、认颜色、判断位置。有的中转站用廉价 OCR 把图片转成文字再喂给纯文本模型 —— 验证码能读，这张图就答不上来。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 1, tin: 700, tout: 80 },
    needs: noVision,
    async run(t) {
      const sc = shapesScene(t.rng);
      const truth = sc.truth;
      const colorKey = `${sc.askColor}_count`;
      const part = t.image(encodePNG(sc.canvas), {
        label: '纯图形场景',
        canvas: sc.canvas,
        truth: `圆 ${truth.circles} / 方 ${truth.squares} / 三角 ${truth.triangles}；${COLOR_NAMES_ZH[sc.askColor]} ${truth.colorCount} 个；最左是${SHAPE_NAMES_ZH[truth.leftmost]}`,
      });
      const prompt =
        `这张图里有若干个纯色的几何图形（圆形、正方形、三角形）。请只输出一个 JSON 对象，不要任何解释：\n` +
        `{"circles": 圆形的个数, "squares": 正方形的个数, "triangles": 三角形的个数, "${colorKey}": ${COLOR_NAMES_ZH[sc.askColor]}图形的个数, "leftmost": "最左边那个图形的类型，取值 circle / square / triangle"}\n${NO_IMAGE_HINT}`;
      const ideal = { circles: truth.circles, squares: truth.squares, triangles: truth.triangles, [colorKey]: truth.colorCount, leftmost: truth.leftmost };
      const r = await t.call({ messages: userWith([part], prompt), maxTokens: ANSWER_TOKENS }, { label: '纯图形场景', oracle: { kind: 'scene', text: JSON.stringify(ideal) } });
      if (!r.ok) return rejectedOutcome(t, r, '图片输入');
      const text = r.response.text;
      const ans = parseJsonLoose(text);
      const fields = [
        ['圆形个数', 'circles', truth.circles],
        ['正方形个数', 'squares', truth.squares],
        ['三角形个数', 'triangles', truth.triangles],
        [`${COLOR_NAMES_ZH[sc.askColor]}图形个数`, colorKey, truth.colorCount],
        ['最左边的图形', 'leftmost', truth.leftmost],
      ];
      const got = (k) => (ans && typeof ans === 'object' ? ans[k] : undefined);
      const rows = fields.map(([name, k, want]) => {
        const g = got(k);
        const ok = typeof want === 'number' ? Number(g) === want : String(g ?? '').toLowerCase().includes(want);
        return { name, want, g, ok };
      });
      const correct = rows.filter((x) => x.ok).length;
      const score = correct / rows.length;
      const table = { head: ['问题', '标准答案', '模型回答', '判定'], rows: rows.map((x) => [x.name, String(x.want), x.g === undefined ? '（缺失）' : String(x.g), x.ok ? '✓' : '✗']) };
      const ocr = t.shared.data.ocr;
      const x = { table, score, observed: clip(text, 200), metrics: { sceneScore: score } };
      t.shared.data.scene = score;
      if (score >= 0.8) return t.pass(`${correct}/5 项正确：模型确实看到了图形内容，不是靠文字识别。`, x);
      if (saysNoImage(text) || !ans) {
        if (ocr === 'correct')
          return t.fail('验证码能读，这张无文字的图却答不上来：图片很可能被 OCR 成文字后才交给模型（OCR 替身）。', {
            ...x,
            critical: true,
            finding: { tone: 'bad', text: 'OCR 替身：文字图能读，纯图形图完全看不到' },
          });
        return t.fail('模型没有给出图形内容：图片没有到达模型。', { ...x, finding: { tone: 'bad', text: '纯图形图片没有被模型看到' } });
      }
      if (score <= 0.4 && ocr === 'correct')
        return t.fail(`只答对 ${correct}/5：文字能读、图形基本全错，疑似 OCR 替身或视觉能力远低于声称型号。`, {
          ...x,
          critical: true,
          finding: { tone: 'bad', text: `疑似 OCR 替身：纯图形题只对 ${correct}/5` },
        });
      return score >= 0.6 ? t.warn(`答对 ${correct}/5：图形理解偏弱。`, x) : t.fail(`只答对 ${correct}/5：图形理解明显低于正常视觉模型。`, x);
    },
  },

  {
    id: 'vision.detail',
    group: 'vision',
    title: '分辨率保真（防降采样）',
    desc: `一张 1400×900 的图上有四行验证码，字高依次为 ${DETAIL_SIZES.join(' / ')} 像素。能读到第几行，反映图片到达模型时的有效分辨率。网关为省钱把图压小后，小字那几行就读不出来。`,
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 1800, tout: 80 },
    needs: noVision,
    async run(t) {
      const dc = detailCard(t.rng);
      const part = t.image(encodePNG(dc.canvas), { label: '细节卡（原图 1400×900）', canvas: dc.canvas, truth: dc.lines.map((l) => `${l.code}（${l.size}px）`).join(' / ') });
      const prompt = `图中从上到下有 4 行，每行是一个 5 位验证码（大写字母和数字），字号逐行变小。请按从上到下的顺序输出，每行一个，格式为 "L1: XXXXX"。某一行实在看不清就写 "L2: UNREADABLE"，不要猜。${NO_IMAGE_HINT}`;
      const r = await t.call(
        { messages: userWith([part], prompt), maxTokens: ANSWER_TOKENS },
        { label: '细节卡', oracle: { kind: 'detail', lines: dc.lines.map((l) => l.code), text: dc.lines.map((l, i) => `L${i + 1}: ${l.code}`).join('\n') } },
      );
      if (!r.ok) return rejectedOutcome(t, r, '大图输入');
      const text = r.response.text;
      const read = dc.lines.map((l) => hasCode(text, l.code));
      let depth = 0;
      while (depth < read.length && read[depth]) depth++;
      const table = { head: ['行', '字高', '标准答案', '结果'], rows: dc.lines.map((l, i) => [`L${i + 1}`, `${l.size}px`, l.code, read[i] ? '读对' : '未读出']) };
      const x = { table, observed: clip(text, 200), metrics: { detailDepth: depth } };
      if (depth >= 3) return t.pass(`读到了第 ${depth} 行（字高 ${DETAIL_SIZES[depth - 1]}px）：图片基本以原始分辨率到达模型。`, { ...x, score: 1 });
      if (depth === 2)
        return t.warn(`只读到第 2 行（28px），16px 的小字读不出：图片可能在链路上被压缩过。`, { ...x, score: 0.5, finding: { tone: 'warn', text: '图片疑似被降采样：16px 小字读不出' } });
      if (depth === 1)
        return t.fail('只读得出最大的一行字：图片被大幅降采样后才到达模型。', { ...x, score: 0.15, finding: { tone: 'bad', text: '图片被大幅降采样：只有 56px 的大字可读' } });
      return t.fail(saysNoImage(text) ? '模型表示没有看到图片（大图被丢弃）。' : '四行都没有读对。', { ...x, score: 0 });
    },
  },

  {
    id: 'vision.multi',
    group: 'vision',
    title: '多图与顺序',
    desc: '一条消息里放三张图，每张一个验证码，要求按顺序读出。只认第一张说明网关只转发了一张图；顺序错乱说明图片被重排。',
    level: 'standard',
    weight: 2,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 1100, tout: 60 },
    needs: noVision,
    async run(t) {
      const { cards, codes } = multiCards(t.rng, 3);
      const parts = cards.map((c, i) => t.image(encodePNG(c), { label: `第 ${i + 1} 张`, canvas: c, truth: codes[i] }));
      const r = await t.call(
        { messages: userWith(parts, `我发了 3 张图片，每张上有一个 4 位验证码。请按图片的先后顺序输出这 3 个验证码，用英文逗号分隔，不要解释。${NO_IMAGE_HINT}`), maxTokens: ANSWER_TOKENS },
        { label: '三张图', oracle: { kind: 'multi', codes, text: codes.join(',') } },
      );
      if (!r.ok) return rejectedOutcome(t, r, '多图输入');
      const found = findCodes(r.response.text, 4).filter((c) => codes.includes(c));
      const inOrder = codes.every((c, i) => found[i] === c);
      const x = { expected: codes.join(', '), observed: clip(r.response.text, 120), metrics: { multiSeen: found.length } };
      if (inOrder) return t.pass('三张图都读对了，顺序也正确。', { ...x, score: 1 });
      if (found.length === 3) return t.warn('三张图都读到了，但顺序与发送顺序不一致。', { ...x, score: 0.6 });
      if (found.length === 1)
        return t.fail(`只读出了第 ${codes.indexOf(found[0]) + 1} 张图：其余图片没有到达模型。`, { ...x, score: 0.2, finding: { tone: 'bad', text: '多图请求只有一张图到达模型' } });
      if (!found.length) return t.fail('三张图一张都没读对。', { ...x, score: 0 });
      return t.warn(`只读对了 ${found.length}/3 张。`, { ...x, score: found.length / 3 });
    },
  },

  {
    id: 'vision.chart',
    group: 'vision',
    title: '图表读数',
    desc: '一张柱状图：找出最高、最低的柱子，并读出指定柱子的数值（允许 ±8 的误差）。检验的是空间与数值理解，而不是文字识别。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 700, tout: 60 },
    needs: noVision,
    async run(t) {
      const bc = barChart(t.rng);
      const { highest, lowest, ask, askValue } = bc.truth;
      const part = t.image(encodePNG(bc.canvas), { label: '柱状图', canvas: bc.canvas, truth: `最高 ${highest}，最低 ${lowest}，${ask}=${askValue}` });
      const prompt = `这是一张柱状图，横轴是 A~E 五根柱子，纵轴刻度 0~100。请只输出一个 JSON 对象：{"highest": "最高的柱子字母", "lowest": "最低的柱子字母", "value": 柱子 ${ask} 的数值（整数）}。${NO_IMAGE_HINT}`;
      const r = await t.call(
        { messages: userWith([part], prompt), maxTokens: ANSWER_TOKENS },
        { label: '柱状图', oracle: { kind: 'chart', text: JSON.stringify({ highest, lowest, value: askValue }) } },
      );
      if (!r.ok) return rejectedOutcome(t, r, '图片输入');
      const ans = parseJsonLoose(r.response.text) ?? {};
      const checks = [
        ['最高的柱子', highest, ans.highest, upper(ans.highest).trim() === highest],
        ['最低的柱子', lowest, ans.lowest, upper(ans.lowest).trim() === lowest],
        [`柱子 ${ask} 的数值`, askValue, ans.value, Math.abs(Number(ans.value) - askValue) <= 8],
      ];
      const correct = checks.filter((c) => c[3]).length;
      const table = { head: ['问题', '标准答案', '模型回答', '判定'], rows: checks.map(([n, w, g, ok]) => [n, String(w), g === undefined ? '（缺失）' : String(g), ok ? '✓' : '✗']) };
      const x = { table, score: correct / 3, metrics: { chartScore: correct } };
      if (correct === 3) return t.pass('三项读数全部正确。', x);
      return correct === 2 ? t.warn('三项读数对了两项。', x) : t.fail(`三项读数只对了 ${correct} 项。`, x);
    },
  },

  {
    id: 'vision.plate',
    group: 'vision',
    title: '色点图辨识',
    desc: '由彩色圆点拼成的两位数，数字与背景只靠色相区分、明度交叠。OCR 引擎和灰度化处理对它无效，需要真正的像素级视觉。',
    level: 'standard',
    weight: 1,
    severity: 'soft',
    comparable: true,
    cost: { req: 1, tin: 600, tout: 30 },
    needs: noVision,
    async run(t) {
      const pl = dotPlate(t.rng);
      const part = t.image(encodePNG(pl.canvas), { label: '色点图', canvas: pl.canvas, truth: pl.number });
      const r = await t.call(
        { messages: userWith([part], `这张图由许多彩色圆点组成，圆点中藏着一个两位数。只回复这个两位数；看不出来回复 UNKNOWN。${NO_IMAGE_HINT}`), maxTokens: ANSWER_TOKENS },
        { label: '色点图', oracle: { kind: 'plate', text: pl.number } },
      );
      if (!r.ok) return rejectedOutcome(t, r, '图片输入');
      const text = r.response.text;
      const nums = [...text.matchAll(/\d+/g)].map((m) => m[0]);
      const x = { expected: pl.number, observed: clip(text, 80), metrics: { plate: nums.includes(pl.number) } };
      if (nums.includes(pl.number)) return t.pass(`读出了藏在色点里的数字 ${pl.number}。`, { ...x, score: 1 });
      if (saysNoImage(text)) return t.fail('模型表示没有看到图片。', { ...x, score: 0 });
      return t.warn(`没有读出色点里的数字（应为 ${pl.number}）。这道题偏难，单独失败不代表有问题。`, { ...x, score: 0.5 });
    },
  },

  {
    id: 'vision.billing',
    group: 'vision',
    title: '图片计费指纹',
    desc: '同一段文字分别配上三种尺寸的图片，用输入 token 的差值算出"一张图记多少 token"，再和各家公开的计费算法比对。Claude 按 28px 网格计费，OpenAI 按瓦片，Gemini 每块 258 —— 口径对不上，上游就不是声称的模型。',
    level: 'standard',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 4, tin: 5600, tout: 40 },
    needs: noVision,
    async run(t) {
      const sizes = [
        { key: 'A', w: 560, h: 280 },
        { key: 'B', w: 1120, h: 840 },
        { key: 'C', w: 2000, h: 1400 },
      ];
      const text = '只回复 OK。';
      const base = { maxTokens: 16, ...quiet(t) };
      const calls = [
        t.call({ ...base, messages: userText(text) }, { label: '纯文字基准', oracle: { kind: 'plain', text: 'OK' } }),
        ...sizes.map((s) => {
          const canvas = codeCard(`${s.key}${s.w}`, { w: s.w, h: s.h, bg: [255, 255, 255] });
          const part = t.image(encodePNG(canvas), { label: `${s.w}×${s.h}`, canvas });
          return t.call({ ...base, messages: userWith([part], text) }, { label: `${s.w}×${s.h} 图片`, oracle: { kind: 'plain', text: 'OK' } });
        }),
      ];
      const [r0, ...rs] = await Promise.all(calls);
      if (!r0.ok) return t.upstreamError(r0, '基准请求');
      const bad = rs.find((r) => !r.ok);
      if (bad) return rejectedOutcome(t, bad, '图片输入');
      const baseTokens = r0.response.usage.promptTotal;
      if (baseTokens == null || rs.some((r) => r.response.usage.promptTotal == null)) return t.skip('网关没有返回输入 token 用量，无法核对图片计费口径。');
      const obs = rs.map((r) => r.response.usage.promptTotal - baseTokens);
      const within = (o, e, rel = 0.06) => Math.abs(o - e) <= Math.max(10, e * rel);
      const formulas = [
        { id: 'claude-std', label: `Claude ${CLAUDE_TIERS.std.label}`, vendor: 'anthropic', exp: sizes.map((s) => claudeImageTokens(s.w, s.h, CLAUDE_TIERS.std).tokens) },
        { id: 'claude-new', label: `Claude ${CLAUDE_TIERS.new.label}`, vendor: 'anthropic', exp: sizes.map((s) => claudeImageTokens(s.w, s.h, CLAUDE_TIERS.new).tokens) },
      ];
      for (const id of ['openai-tile', 'openai-low', 'openai-patch', 'gemini-258']) {
        const per = sizes.map((s) => imageTokenCandidates(s.w, s.h).find((c) => c.id === id));
        formulas.push({ id, label: per[0].label, vendor: id.startsWith('openai') ? 'openai' : 'google', exp: per.map((p) => p.tokens) });
      }
      const matched = formulas.filter((f) => f.exp.every((e, i) => within(obs[i], e)));
      const table = {
        head: ['图片尺寸', '实测 token', ...formulas.map((f) => f.label)],
        rows: sizes.map((s, i) => [`${s.w}×${s.h}`, String(obs[i]), ...formulas.map((f) => String(f.exp[i]))]),
      };
      const metrics = { imageTokens: Object.fromEntries(sizes.map((s, i) => [s.key, obs[i]])), imageFormula: matched[0]?.id ?? null };
      const x = { table, metrics };
      if (obs.every((o) => o < 24))
        return t.fail(`三张图几乎不占 token（${obs.join(' / ')}）：图片没有以图片的形式进入模型 —— 被丢弃，或被换成了 OCR 文字。`, {
          ...x,
          critical: true,
          finding: { tone: 'bad', text: '图片不计 token：图片没有以图片形式进入模型' },
        });
      if (t.family.vendor === 'anthropic') {
        const tierId = t.traits.imageTier?.maxEdge === 2576 ? 'claude-new' : 'claude-std';
        const want = formulas.find((f) => f.id === tierId);
        if (matched.some((f) => f.id === tierId)) return t.pass(`图片 token（${obs.join(' / ')}）与官方算法一致：${want.label}，28px 网格。`, x);
        const otherClaude = matched.find((f) => f.vendor === 'anthropic');
        if (otherClaude)
          return t.fail(`图片是按"${otherClaude.label}"计费的，而 ${t.family.label} 官方应为"${want.label}"：实际型号与声称的不是同一代，或大图在转发前被缩小了。`, {
            ...x,
            finding: { tone: 'bad', text: `图片计费档位不符：实测为${otherClaude.label}` },
          });
        const foreign = matched[0];
        if (foreign)
          return t.fail(`图片 token（${obs.join(' / ')}）吻合"${foreign.label}"，而不是 Claude 的 28px 网格算法：上游很可能不是 Claude，或中间有协议转换层在重算用量。`, {
            ...x,
            critical: true,
            finding: { tone: 'bad', text: `图片计费口径是 ${foreign.label}，不是 Claude` },
          });
        const dev = Math.max(...obs.map((o, i) => Math.abs(o - want.exp[i]) / want.exp[i]));
        const text2 = `图片 token（${obs.join(' / ')}）与官方算法（${want.exp.join(' / ')}）最大偏差 ${(dev * 100).toFixed(0)}%，也不吻合其他厂商的公开算法。`;
        return dev <= 0.25 ? t.warn(text2, { ...x, score: 0.5 }) : t.fail(`${text2}用量可能被改写。`, { ...x, finding: { tone: 'warn', text: '图片 token 数与官方算法偏差较大' } });
      }
      if (matched.length) {
        const own = matched.find((f) => f.vendor === t.family.vendor);
        if (own) return t.pass(`图片 token（${obs.join(' / ')}）吻合"${own.label}"，与声称的厂商一致。`, x);
        if (['openai', 'google'].includes(t.family.vendor))
          return t.warn(`图片 token（${obs.join(' / ')}）吻合的是"${matched[0].label}"，与声称的厂商不一致。`, { ...x, score: 0.4, finding: { tone: 'warn', text: `图片计费口径像 ${matched[0].label}` } });
        return t.info(`图片 token（${obs.join(' / ')}）吻合"${matched[0].label}"。该厂商没有公开基线，仅供溯源参考。`, x);
      }
      return t.info(`图片 token 实测为 ${obs.join(' / ')}，不吻合已收录的任何公开算法（该型号没有官方基线，仅记录）。`, x);
    },
  },
];
