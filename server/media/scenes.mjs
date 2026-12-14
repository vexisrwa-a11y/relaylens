// 识图 / 动图探针用到的测试图。全部按任务的随机种子现场生成：
// 每次检测的图都不一样，中转站没法靠"题库"预先准备答案。
import { Canvas, measureText } from './canvas.mjs';
import { randomCode, distinctCodes } from '../util/rng.mjs';

export const COLORS = {
  red: [204, 0, 0],
  blue: [0, 51, 204],
  green: [0, 153, 51],
  orange: [255, 153, 0],
  purple: [153, 51, 204],
};
export const COLOR_NAMES_ZH = { red: '红色', blue: '蓝色', green: '绿色', orange: '橙色', purple: '紫色' };
export const SHAPE_NAMES_ZH = { circle: '圆形', square: '正方形', triangle: '三角形' };

const INK = [20, 20, 20];
// 帧背景：都落在 GIF 的 6×6×6 调色板格点上，量化后不会偏色
const FRAME_BGS = [
  [255, 255, 204],
  [204, 255, 255],
  [255, 204, 204],
  [204, 255, 204],
  [204, 204, 255],
  [255, 255, 255],
  [255, 204, 255],
  [255, 229, 204],
];

/** 一张写着验证码的卡片。 */
export function codeCard(code, { w = 480, h = 200, bg = [255, 255, 255], fg = INK, size = null, border = true } = {}) {
  const c = new Canvas(w, h, bg);
  const maxByWidth = ((w * 0.78) / measureText(code, 100)) * 100;
  const s = size ?? Math.max(8, Math.floor(Math.min(h * 0.46, maxByWidth)));
  if (border) c.strokeRect(Math.round(w * 0.03), Math.round(h * 0.06), Math.round(w * 0.94), Math.round(h * 0.88), Math.max(2, Math.round(h / 60)), [120, 120, 120]);
  c.drawTextCentered(code, w / 2, h / 2, { size: s, color: fg });
  return c;
}

/** 单张验证码图：轻微噪点 + 几条干扰线，防止最朴素的模板匹配。 */
export function ocrCard(rng, length = 5) {
  const code = randomCode(rng, length);
  const c = codeCard(code, { w: 520, h: 220, bg: [250, 250, 245] });
  for (let i = 0; i < 4; i++) {
    c.drawLine(rng.int(20, 500), rng.int(20, 200), rng.int(20, 500), rng.int(20, 200), 1.2, [190, 200, 215]);
  }
  c.addNoise(6, rng);
  return { canvas: c, code };
}

function drawShape(c, type, cx, cy, r, color) {
  if (type === 'circle') c.fillCircle(cx, cy, r, color);
  else if (type === 'square') c.fillRect(Math.round(cx - r), Math.round(cy - r), Math.round(2 * r), Math.round(2 * r), color);
  else
    c.fillPolygon(
      [
        [cx, cy - r],
        [cx + r, cy + r * 0.85],
        [cx - r, cy + r * 0.85],
      ],
      color,
    );
}

/**
 * 纯图形场景（图里没有任何文字）：数形状、认颜色、判断位置。
 * OCR 引擎对这种图无能为力 —— 能读验证码却答不上这张图，就是"OCR 替身"。
 */
export function shapesScene(rng) {
  const W = 640;
  const H = 420;
  const c = new Canvas(W, H, [255, 255, 255]);
  const cols = 4;
  const rows = 3;
  const types = ['circle', 'square', 'triangle'];
  const colorNames = Object.keys(COLORS);
  // 最左一列只放一个，保证"最左边的图形"答案唯一
  const leftRow = rng.int(0, rows - 1);
  const cells = [{ col: 0, row: leftRow }];
  const rest = [];
  for (let col = 1; col < cols; col++) for (let row = 0; row < rows; row++) rest.push({ col, row });
  cells.push(...rng.sample(rest, rng.int(5, 7)));
  const shapes = cells.map(({ col, row }) => {
    const type = rng.pick(types);
    const color = rng.pick(colorNames);
    const r = rng.int(34, 46);
    const cx = col * (W / cols) + W / cols / 2 + rng.int(-14, 14);
    const cy = row * (H / rows) + H / rows / 2 + rng.int(-10, 10);
    drawShape(c, type, cx, cy, r, COLORS[color]);
    return { type, color, cx, cy, r };
  });
  const count = (f) => shapes.filter(f).length;
  const askColor = rng.pick([...new Set(shapes.map((s) => s.color))]);
  const truth = {
    circles: count((s) => s.type === 'circle'),
    squares: count((s) => s.type === 'square'),
    triangles: count((s) => s.type === 'triangle'),
    colorCount: count((s) => s.color === askColor),
    leftmost: shapes[0].type,
  };
  return { canvas: c, shapes, askColor, truth };
}

/** 五根柱子的柱状图：读最高、最低和某一根的数值。 */
export function barChart(rng) {
  const W = 640;
  const H = 420;
  const c = new Canvas(W, H, [255, 255, 255]);
  const left = 78;
  const right = W - 30;
  const top = 34;
  const bottom = H - 70;
  const labels = ['A', 'B', 'C', 'D', 'E'];
  const pool = [];
  for (let v = 10; v <= 95; v += 5) pool.push(v);
  const values = rng.sample(pool, 5);
  for (let g = 0; g <= 4; g++) {
    const y = bottom - ((bottom - top) * g) / 4;
    c.drawLine(left, y, right, y, g === 0 ? 2 : 1, g === 0 ? [60, 60, 60] : [215, 215, 215]);
    const t = String(g * 25);
    c.drawText(t, left - 14 - measureText(t, 16), y - 8, { size: 16, color: [70, 70, 70] });
  }
  c.drawLine(left, top, left, bottom, 2, [60, 60, 60]);
  const slot = (right - left) / 5;
  const barColor = [51, 102, 204];
  labels.forEach((lb, i) => {
    const x = left + slot * i + slot * 0.22;
    const h = ((bottom - top) * values[i]) / 100;
    c.fillRect(Math.round(x), Math.round(bottom - h), Math.round(slot * 0.56), Math.round(h), barColor);
    c.drawTextCentered(lb, x + slot * 0.28, bottom + 30, { size: 26, color: INK });
  });
  const byValue = labels.map((lb, i) => ({ lb, v: values[i] })).sort((a, b) => a.v - b.v);
  const ask = rng.pick(labels);
  return {
    canvas: c,
    values: Object.fromEntries(labels.map((lb, i) => [lb, values[i]])),
    truth: { highest: byValue[4].lb, lowest: byValue[0].lb, ask, askValue: values[labels.indexOf(ask)] },
  };
}

/**
 * 细节卡：四行验证码，字号逐行缩小。最小能读到哪一行，反映图片到达模型时的有效分辨率 ——
 * 中转站为了省钱把图压小 / 降采样，小字那几行就读不出来了。
 */
export const DETAIL_SIZES = [56, 28, 16, 10];
export function detailCard(rng) {
  const W = 1400;
  const H = 900;
  const c = new Canvas(W, H, [255, 255, 255]);
  const codes = distinctCodes(rng, DETAIL_SIZES.length, 5);
  const ys = [110, 330, 540, 720];
  c.strokeRect(20, 20, W - 40, H - 40, 3, [150, 150, 150]);
  const lines = DETAIL_SIZES.map((size, i) => {
    // 位置随机，避免"按固定坐标裁图识别"
    const x = rng.int(90, W - 160 - Math.ceil(measureText(codes[i], size)));
    c.drawText(codes[i], x, ys[i], { size, color: INK });
    return { code: codes[i], size };
  });
  return { canvas: c, lines };
}

/**
 * 色点图（类色觉检查图）：数字只靠色相区分，明度与背景点交叠。
 * 需要真正在像素层面"看"才能读出来。
 */
export function dotPlate(rng) {
  const S = 440;
  const number = String(rng.int(2, 9)) + rng.pick(['3', '4', '7', '9']);
  const mask = new Canvas(S, S, [0, 0, 0]);
  mask.drawTextCentered(number, S / 2, S / 2, { size: 190, color: [255, 255, 255], weight: 0.85 });
  const c = new Canvas(S, S, [250, 248, 240]);
  const dots = [];
  const R = S / 2 - 12;
  for (let tries = 0; tries < 9000 && dots.length < 900; tries++) {
    const r = rng.int(5, 11);
    const x = rng.int(r + 6, S - r - 6);
    const y = rng.int(r + 6, S - r - 6);
    if ((x - S / 2) ** 2 + (y - S / 2) ** 2 > (R - r) ** 2) continue;
    if (dots.some((d) => (d.x - x) ** 2 + (d.y - y) ** 2 < (d.r + r + 1.5) ** 2)) continue;
    dots.push({ x, y, r });
  }
  for (const d of dots) {
    const on = mask.getPixel(d.x, d.y)[0] > 128;
    const j = rng.int(-28, 28);
    const base = on ? [232, 118, 44] : [112, 158, 62];
    c.fillCircle(d.x, d.y, d.r, [base[0] + j, base[1] + j, base[2] + j * 0.6]);
  }
  return { canvas: c, number };
}

/** 动图帧序列：每一帧是一个不同的验证码，背景色也不同。 */
export function codeFrames(rng, n = 4, { w = 320, h = 200 } = {}) {
  const codes = distinctCodes(rng, n, 4);
  const bgs = rng.shuffle(FRAME_BGS);
  const frames = codes.map((code, i) => codeCard(code, { w, h, bg: bgs[i % bgs.length], size: Math.floor(h * 0.36) }));
  return { frames, codes };
}

export const DIRECTIONS = ['LEFT', 'RIGHT', 'UP', 'DOWN'];
/** 运动序列：红色圆点朝一个方向移动。只看任意单帧无法判断方向。 */
export function motionFrames(rng, n = 5) {
  const W = 320;
  const H = 240;
  const direction = rng.pick(DIRECTIONS);
  const frames = [];
  for (let i = 0; i < n; i++) {
    const t = 0.2 + (0.6 * i) / (n - 1);
    const c = new Canvas(W, H, [255, 255, 255]);
    c.fillRect(W / 2 - 14, H / 2 - 14, 28, 28, [0, 51, 204]);
    let x = W / 2;
    let y = H / 2;
    if (direction === 'RIGHT') x = W * t;
    if (direction === 'LEFT') x = W * (1 - t);
    if (direction === 'DOWN') y = H * t;
    if (direction === 'UP') y = H * (1 - t);
    // 让圆点的轨迹从参照方块旁边经过而不是盖住它
    if (direction === 'LEFT' || direction === 'RIGHT') y = H * 0.28;
    else x = W * 0.28;
    c.fillCircle(Math.round(x), Math.round(y), 22, [204, 0, 0]);
    frames.push(c);
  }
  return { frames, direction };
}

/** 多图排序测试：n 张底色不同的验证码卡片。 */
export function multiCards(rng, n = 3) {
  const codes = distinctCodes(rng, n, 4);
  const bgs = rng.shuffle(FRAME_BGS);
  return { cards: codes.map((code, i) => codeCard(code, { w: 360, h: 180, bg: bgs[i] })), codes };
}
