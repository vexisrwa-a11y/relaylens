// 模拟中转站 · "画师"：按题目画一幅 SVG（或一段循环动画）。
//   quality = 'rich'  诚实站的水平：渐变、几十上百个图形、多处动画
//   quality = 'poor'  小模型冒充旗舰的水平：几个色块，动画只有一处平移
// 检测站并排比较两边的画作，并量化成"相对官方的比例"。首页和绘图页的示例图也由它生成。
import { el, f, spin, sway, pulse, seeded, backdrop, PALETTE } from './artist-scenes.mjs';

const COAT = {
  cat: { body: '#f29a3a', belly: '#fde2bd', ear: 'pointy', tail: true, whiskers: true },
  shiba: { body: '#e0a458', belly: '#fff3dc', ear: 'pointy', tail: true },
  penguin: { body: '#2b3440', belly: '#ffffff', ear: 'none', beak: true },
  fox: { body: '#e8692c', belly: '#fff1e0', ear: 'pointy', tail: true, whiskers: true },
  panda: { body: '#f7f7f5', belly: '#ffffff', ear: 'round', dark: '#22262b' },
  rabbit: { body: '#ece5d8', belly: '#ffffff', ear: 'long', whiskers: true },
  owl: { body: '#8a6642', belly: '#e9d3b0', ear: 'tuft', beak: true },
  otter: { body: '#7a5236', belly: '#e6cfae', ear: 'round', tail: true, whiskers: true },
  frog: { body: '#5fb14a', belly: '#d9f0b8', ear: 'none' },
  bear: { body: '#8b5a2b', belly: '#d9b98c', ear: 'round' },
};

function wheel(cx, cy, r, motion) {
  const spokes = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    return el('line', { x1: cx, y1: cy, x2: f(cx + Math.cos(a) * (r - 7)), y2: f(cy + Math.sin(a) * (r - 7)), stroke: '#aab2c0', 'stroke-width': 2 });
  }).join('');
  return el('g', {}, (motion ? spin(cx, cy, 1.4) : '') + el('circle', { cx, cy, r, fill: 'none', stroke: '#262a35', 'stroke-width': Math.max(5, r / 6) }) + el('circle', { cx, cy, r: r - 7, fill: 'none', stroke: '#d5dae3', 'stroke-width': 2 }) + spokes + el('circle', { cx, cy, r: Math.max(4, r / 8), fill: '#f25c54' }));
}

const line = (d, stroke, w) => el('path', { d, fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });

/** 每种交通工具：back 画在角色后面，front 盖在角色前面；seat 是角色坐/站的位置，grip 是两只手抓的地方。 */
const VEHICLE = {
  unicycle: (m) => ({ seat: [400, 414], grip: [[338, 352], [462, 352]], feet: [[384, 498], [416, 498]], back: wheel(400, 506, 46, m) + line('M400 506 V424', '#4a5060', 7), front: el('rect', { x: 374, y: 410, width: 52, height: 13, rx: 6, fill: '#2f80ed' }) + el('rect', { x: 372, y: 494, width: 22, height: 7, rx: 3, fill: '#262a35' }) + el('rect', { x: 406, y: 494, width: 22, height: 7, rx: 3, fill: '#262a35' }) }),
  scooter: (m) => ({ seat: [392, 508], grip: [[484, 396], [492, 398]], feet: [[376, 506], [408, 506]], back: wheel(330, 528, 22, m) + wheel(480, 528, 22, m), front: el('rect', { x: 320, y: 506, width: 170, height: 10, rx: 5, fill: '#2f80ed' }) + line('M476 508 L488 396', '#4a5060', 7) + line('M470 394 H506', '#262a35', 8) }),
  trike: (m) => ({ seat: [380, 456], grip: [[478, 424], [486, 426]], feet: [[430, 500], [446, 506]], back: wheel(322, 522, 28, m) + wheel(360, 522, 28, m) + wheel(492, 510, 40, m), front: line('M340 500 L392 462 L470 474 L492 510', '#f25c54', 9) + line('M470 474 L482 424', '#4a5060', 7) + line('M466 420 H500', '#262a35', 8) + el('rect', { x: 350, y: 452, width: 60, height: 13, rx: 6, fill: '#262a35' }) }),
  kart: (m) => ({ seat: [392, 486], grip: [[450, 446], [462, 448]], feet: [[400, 486], [410, 486]], back: wheel(330, 522, 28, m) + wheel(488, 522, 28, m) + el('rect', { x: 296, y: 440, width: 16, height: 54, rx: 6, fill: '#262a35' }), front: el('path', { d: 'M286 474 Q286 458 304 458 H470 Q520 462 536 492 Q540 514 520 514 H300 Q286 514 286 498Z', fill: '#f25c54' }) + el('path', { d: 'M300 470 H468', fill: 'none', stroke: '#ffffff', 'stroke-width': 5, opacity: 0.7 }) + el('circle', { cx: 458, cy: 446, r: 16, fill: 'none', stroke: '#262a35', 'stroke-width': 6 }) + el('rect', { x: 356, y: 480, width: 44, height: 24, rx: 5, fill: '#ffffff' }) + el('text', { x: 378, y: 498, 'text-anchor': 'middle', 'font-size': 18, 'font-weight': 700, fill: '#262a35', 'font-family': 'Arial, sans-serif' }, '7') }),
  boat: (m) => ({ seat: [392, 494], grip: [[436, 440], [446, 444]], feet: [[392, 494], [400, 494]], back: el('g', {}, (m ? sway('-9 440 446; 9 440 446; -9 440 446', 1.6, 'rotate') : '') + line('M436 430 L548 548', '#8a5a33', 7) + el('ellipse', { cx: 552, cy: 552, rx: 12, ry: 22, fill: '#b9773f', transform: 'rotate(-44 552 552)' })), front: el('path', { d: 'M262 480 H538 L506 538 Q400 556 294 538Z', fill: '#b9773f' }) + el('path', { d: 'M262 480 H538', fill: 'none', stroke: '#8a5a33', 'stroke-width': 8, 'stroke-linecap': 'round' }) + line('M300 506 H500', '#9a6234', 3) + el('path', { d: 'M200 548 q40 -16 80 0 t80 0 t80 0 t80 0 t80 0 V600 H200Z', fill: '#3aa7e6', opacity: 0.85 }, m ? sway('0 0; -40 0; 0 0', 2.2) : '') + line('M230 566 q30 -10 60 0', '#ffffff', 3) + line('M520 572 q30 -10 60 0', '#ffffff', 3) }),
  balloon: () => ({ seat: [400, 478], lift: -60, grip: [[366, 446], [434, 446]], feet: [[392, 478], [408, 478]], back: el('ellipse', { cx: 400, cy: 214, rx: 108, ry: 126, fill: '#f25c54' }) + el('path', { d: 'M400 88 Q340 214 400 340 Q460 214 400 88Z', fill: '#ffd45e' }) + el('path', { d: 'M330 118 Q270 214 336 316 Q300 214 330 118Z', fill: '#ff8a7a' }) + el('path', { d: 'M470 118 Q530 214 464 316 Q500 214 470 118Z', fill: '#ff8a7a' }) + ['M340 318 L358 442', 'M460 318 L442 442', 'M380 338 L384 442', 'M420 338 L416 442'].map((d) => line(d, '#6b4a2f', 2.5)).join(''), front: el('rect', { x: 352, y: 442, width: 96, height: 62, rx: 9, fill: '#b9773f' }) + ['M352 462 H448', 'M352 482 H448', 'M376 442 V504', 'M400 442 V504', 'M424 442 V504'].map((d) => line(d, '#8a5a33', 2.5)).join('') + el('rect', { x: 348, y: 438, width: 104, height: 10, rx: 5, fill: '#8a5a33' }) }),
};

function ears(c, x, y) {
  const inner = '#ff9fb0';
  const pair = (draw) => draw(-1) + draw(1);
  if (c.ear === 'pointy') return pair((s) => el('polygon', { points: `${x + 4 + s * 30},${y - 130} ${x + 4 + s * 26},${y - 168} ${x + 4 + s * 6},${y - 146}`, fill: c.body }) + el('polygon', { points: `${x + 4 + s * 26},${y - 136} ${x + 4 + s * 24},${y - 158} ${x + 4 + s * 12},${y - 146}`, fill: inner }));
  if (c.ear === 'round') return pair((s) => el('circle', { cx: x + 4 + s * 28, cy: y - 146, r: 14, fill: c.dark ?? c.body }) + el('circle', { cx: x + 4 + s * 28, cy: y - 146, r: 7, fill: c.dark ? '#3a3f47' : inner }));
  if (c.ear === 'long') return pair((s) => el('ellipse', { cx: x + 4 + s * 16, cy: y - 176, rx: 10, ry: 34, fill: c.body, transform: `rotate(${s * 8} ${x + 4 + s * 16} ${y - 150})` }) + el('ellipse', { cx: x + 4 + s * 16, cy: y - 174, rx: 5, ry: 24, fill: inner, transform: `rotate(${s * 8} ${x + 4 + s * 16} ${y - 150})` }));
  if (c.ear === 'tuft') return pair((s) => el('polygon', { points: `${x + 4 + s * 30},${y - 138} ${x + 4 + s * 34},${y - 162} ${x + 4 + s * 14},${y - 148}`, fill: c.body }));
  return '';
}

function rider(c, v, motion) {
  const [x, y] = v.seat;
  const hx = x + 4;
  const hy = y - 116;
  let out = '';
  if (c.tail) out += el('g', {}, (motion ? sway(`-7 ${x - 28} ${y - 24}; 9 ${x - 28} ${y - 24}; -7 ${x - 28} ${y - 24}`, 0.9, 'rotate') : '') + line(`M${x - 28} ${y - 24} q-44 -6 -48 -54`, c.body, 16) + el('circle', { cx: x - 76, cy: y - 80, r: 9, fill: c.belly }));
  out += v.feet.map(([fx, fy], i) => line(`M${x + (i ? 14 : -14)} ${y - 14} Q${f((x + fx) / 2 + 10)} ${f((y + fy) / 2)} ${fx} ${fy}`, c.dark ?? c.body, 13) + el('ellipse', { cx: fx + 5, cy: fy, rx: 12, ry: 6, fill: c.dark ?? c.body })).join('');
  out += el('ellipse', { cx: x, cy: y - 46, rx: 39, ry: 49, fill: 'url(#coat)' }) + el('ellipse', { cx: x + 4, cy: y - 38, rx: 24, ry: 32, fill: c.belly });
  out += el('path', { d: `M${x - 27} ${y - 88} q31 16 60 0 v13 q-29 16 -60 0Z`, fill: '#e94f64' });
  out += el('path', { d: `M${x - 22} ${y - 80} q-30 8 -46 32 l13 7 q9 -20 37 -27Z`, fill: '#c93a52' }, motion ? sway(`-8 ${x - 22} ${y - 80}; 10 ${x - 22} ${y - 80}; -8 ${x - 22} ${y - 80}`, 0.8, 'rotate') : '');
  out += ears(c, x, y) + el('circle', { cx: hx, cy: hy, r: 37, fill: c.body }) + el('ellipse', { cx: hx + 6, cy: hy + 12, rx: 24, ry: 18, fill: c.belly });
  for (const s of [-1, 1]) {
    const ex = hx + 6 + s * 14;
    if (c.dark) out += el('ellipse', { cx: ex, cy: hy - 4, rx: 10, ry: 13, fill: c.dark, transform: `rotate(${s * -16} ${ex} ${hy - 4})` });
    out += el('ellipse', { cx: ex, cy: hy - 4, rx: 5, ry: 5.5, fill: '#1d2230' }, motion ? pulse('ry', '5.5;5.5;5.5;0.7;5.5;5.5', 3.2) : '') + el('circle', { cx: ex - 1.6, cy: hy - 6, r: 1.7, fill: '#ffffff' }) + el('circle', { cx: hx + 6 + s * 25, cy: hy + 10, r: 6, fill: '#ff8fa3', opacity: 0.55 });
  }
  out += c.beak ? el('polygon', { points: `${hx - 3},${hy + 6} ${hx + 15},${hy + 6} ${hx + 6},${hy + 20}`, fill: '#f6a623' }) : el('ellipse', { cx: hx + 6, cy: hy + 8, rx: 5, ry: 3.6, fill: '#3a2a2a' }) + line(`M${hx - 2} ${hy + 15} q8 7 16 0`, '#3a2a2a', 2.4);
  if (c.whiskers) for (const s of [-1, 1]) out += line(`M${hx + 6 + s * 16} ${hy + 10} l${s * 22} -4`, '#5b4a44', 1.5) + line(`M${hx + 6 + s * 16} ${hy + 14} l${s * 22} 4`, '#5b4a44', 1.5);
  out += v.grip.map(([gx, gy], i) => line(`M${x + (i ? 24 : -22)} ${y - 70} Q${f((x + gx) / 2)} ${f((y - 70 + gy) / 2 + 16)} ${gx} ${gy}`, c.dark ?? c.body, 12) + el('circle', { cx: gx, cy: gy, r: 8, fill: c.dark ? c.dark : c.belly })).join('');
  return out;
}

function poor({ animal, vehicle, scene, code, motion }) {
  const p = PALETTE[scene] ?? PALETTE.beach;
  const c = COAT[animal] ?? COAT.cat;
  const wheels = { unicycle: [400], scooter: [344, 456], trike: [330, 400, 470], kart: [344, 456] }[vehicle] ?? [];
  const body = el('rect', { x: 368, y: 332, width: 64, height: 108, fill: c.body }) + el('circle', { cx: 400, cy: 300, r: 38, fill: c.body }) + el('circle', { cx: 388, cy: 294, r: 4, fill: '#000000' }) + el('circle', { cx: 412, cy: 294, r: 4, fill: '#000000' }) + (wheels.map((x) => el('circle', { cx: x, cy: 470, r: 30, fill: '#333333' })).join('') || el('rect', { x: 320, y: 440, width: 160, height: 42, fill: '#8a5a33' }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">${el('rect', { width: 800, height: 600, fill: p.sky[0] })}${el('rect', { y: 430, width: 800, height: 170, fill: p.ground[1] })}${el('g', {}, (motion ? sway('0 0; 30 0; 0 0', 2) : '') + body)}${el('text', { x: 640, y: 575, 'font-size': 26, fill: '#222222', 'font-family': 'Arial, sans-serif' }, code)}</svg>`;
}

/**
 * @param {{animal: string, vehicle: string, scene: string, code: string, motion?: boolean, quality?: 'rich'|'poor', random?: () => number}} o
 * @returns {string} 一个完整的 <svg> 元素
 */
export function drawScene(o) {
  if (o.quality === 'poor') return poor(o);
  const motion = Boolean(o.motion);
  const rnd = seeded(`${o.code}:${o.animal}:${o.vehicle}:${o.scene}`);
  const { defs, back } = backdrop(o.scene, motion, rnd, o.random);
  const c = COAT[o.animal] ?? COAT.cat;
  const v = (VEHICLE[o.vehicle] ?? VEHICLE.unicycle)(motion);
  const coat = el('radialGradient', { id: 'coat', cx: 0.4, cy: 0.3, r: 0.8 }, el('stop', { offset: 0, 'stop-color': c.belly }) + el('stop', { offset: 0.55, 'stop-color': c.body }) + el('stop', { offset: 1, 'stop-color': c.body }));
  const shadow = el('ellipse', { cx: 404, cy: 568, rx: 150, ry: 11, fill: '#000000', opacity: 0.16 }, motion ? pulse('rx', '150;136;150', 1.1) : '');
  const group = el('g', { transform: v.lift ? `translate(0 ${v.lift})` : null }, el('g', {}, (motion ? sway(`0 0; 0 ${v.lift ? -14 : -7}; 0 0`, v.lift ? 2.6 : 1.1) : '') + v.back + rider(c, v, motion) + v.front));
  const label = el('rect', { x: 628, y: 546, width: 158, height: 40, rx: 10, fill: '#ffffff', opacity: 0.88 }) + el('text', { x: 707, y: 574, 'text-anchor': 'middle', 'font-family': 'Menlo, Consolas, monospace', 'font-size': 24, 'font-weight': 700, fill: '#1d2230', 'letter-spacing': 2 }, o.code);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">${el('defs', {}, defs + coat)}${back}${shadow}${group}${label}</svg>`;
}
