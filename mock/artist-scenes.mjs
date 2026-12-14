// 模拟中转站 · "画师"的布景部分：天空、太阳 / 月亮、云、各场景的中景与地面。
// 只用 SMIL 动画和表现属性，不写任何 <style>：这样无论页面的 CSP 多严格，作为图片都能正常显示。

export const f = (n) => Math.round(n * 10) / 10;

export const el = (name, attrs = {}, inner = '') => {
  const a = Object.entries(attrs).filter(([, v]) => v != null && v !== false).map(([k, v]) => ` ${k}="${v}"`).join('');
  return inner ? `<${name}${a}>${inner}</${name}>` : `<${name}${a}/>`;
};
export const spin = (cx, cy, dur, dir = 1) => el('animateTransform', { attributeName: 'transform', type: 'rotate', from: `0 ${cx} ${cy}`, to: `${360 * dir} ${cx} ${cy}`, dur: `${dur}s`, repeatCount: 'indefinite' });
export const sway = (values, dur, type = 'translate') => el('animateTransform', { attributeName: 'transform', type, values, dur: `${dur}s`, repeatCount: 'indefinite' });
export const pulse = (attr, values, dur) => el('animate', { attributeName: attr, values, dur: `${dur}s`, repeatCount: 'indefinite' });

/** 可复现的随机数：同一个校验码得到同一套配色与构图。 */
export function seeded(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const PALETTE = {
  beach: { sky: ['#6ec6ff', '#dff4ff'], ground: ['#f6dfa6', '#e6c176'], ink: '#27425c' },
  snow: { sky: ['#9fc3f7', '#eef5ff'], ground: ['#ffffff', '#d9e6f5'], ink: '#31456b' },
  city: { sky: ['#ff9e6d', '#ffe3bd'], ground: ['#808a9c', '#5d6577'], ink: '#3b2f3f' },
  desert: { sky: ['#ffc46b', '#fff0cf'], ground: ['#ecc27f', '#d39b52'], ink: '#5a3d1e' },
  forest: { sky: ['#8fdcc0', '#eefaf0'], ground: ['#8cc272', '#64a052'], ink: '#24452c' },
  night: { sky: ['#0f1535', '#3b2f73'], ground: ['#2a3557', '#1a2240'], ink: '#e8ecff' },
};

const GY = 430; // 地平线

function sunOrMoon(scene, motion) {
  if (scene === 'night') {
    return el('circle', { cx: 660, cy: 110, r: 44, fill: '#f6f1d3' }) + el('circle', { cx: 645, cy: 98, r: 9, fill: '#e4dcb4' }) + el('circle', { cx: 676, cy: 124, r: 6, fill: '#e4dcb4' }) + el('circle', { cx: 668, cy: 92, r: 4, fill: '#e4dcb4' });
  }
  const rays = Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI) / 6;
    return el('line', { x1: f(660 + Math.cos(a) * 60), y1: f(110 + Math.sin(a) * 60), x2: f(660 + Math.cos(a) * 78), y2: f(110 + Math.sin(a) * 78), stroke: '#ffd45e', 'stroke-width': 5, 'stroke-linecap': 'round' });
  }).join('');
  return el('g', {}, (motion ? spin(660, 110, 36) : '') + rays) + el('circle', { cx: 660, cy: 110, r: 46, fill: 'url(#sun)' });
}

function clouds(count, motion, rnd, dark) {
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = 90 + i * (520 / count) + rnd() * 50;
    const y = 70 + rnd() * 90;
    const s = 0.8 + rnd() * 0.5;
    const puff = (dx, dy, rx, ry) => el('ellipse', { cx: f(x + dx * s), cy: f(y + dy * s), rx: f(rx * s), ry: f(ry * s), fill: dark ? '#4a4f85' : '#ffffff', opacity: dark ? 0.55 : 0.92 });
    out += el('g', {}, (motion ? sway(`0 0; ${f(30 + rnd() * 30)} 0; 0 0`, f(9 + rnd() * 6)) : '') + puff(0, 0, 44, 20) + puff(-30, 6, 26, 15) + puff(30, 6, 30, 16) + puff(6, -14, 26, 18));
  }
  return out;
}

function birds(count, motion, rnd, ink) {
  let out = '';
  for (let i = 0; i < count; i++) {
    const x = f(120 + rnd() * 420);
    const y = f(150 + rnd() * 90);
    out += el('path', { d: `M${x} ${y} q9 -9 18 0 q9 -9 18 0`, fill: 'none', stroke: ink, 'stroke-width': 3, 'stroke-linecap': 'round' }, motion ? sway(`0 0; ${f(40 + rnd() * 40)} -12; 0 0`, f(5 + rnd() * 4)) : '');
  }
  return out;
}

const MID = {
  beach(n, motion, rnd) {
    let out = el('rect', { x: 0, y: 300, width: 800, height: GY - 300, fill: '#3aa7e6' }) + el('rect', { x: 0, y: 300, width: 800, height: 26, fill: '#63bdf0' });
    for (let i = 0; i < n(4, 6); i++) {
      const x = f(40 + rnd() * 620);
      const y = f(330 + rnd() * 80);
      out += el('path', { d: `M${x} ${y} q16 -9 32 0 t32 0 t32 0`, fill: 'none', stroke: '#ffffff', 'stroke-width': 3, opacity: 0.75, 'stroke-linecap': 'round' }, motion ? sway(`0 0; 24 0; 0 0`, f(3 + rnd() * 2)) : '');
    }
    for (const px of [92, 716]) {
      out += el('path', { d: `M${px} ${GY + 16} q14 -90 -6 -170`, fill: 'none', stroke: '#8a5a33', 'stroke-width': 13, 'stroke-linecap': 'round' });
      const top = [px - 6, GY - 154];
      for (const [dx, dy] of [[-70, -10], [-52, -52], [0, -68], [54, -48], [70, -6]]) out += el('path', { d: `M${top[0]} ${top[1]} q${dx / 2} ${dy - 14} ${dx} ${dy} q${-dx / 3} ${-dy / 4 + 6} ${-dx} ${-dy}Z`, fill: '#2f9e5b' });
    }
    return out + el('circle', { cx: 610, cy: GY + 60, r: 20, fill: '#ffffff' }) + el('path', { d: `M590 ${GY + 60} a20 20 0 0 1 40 0Z`, fill: '#f25c54' }) + el('path', { d: `M610 ${GY + 40} a12 20 0 0 1 0 40`, fill: 'none', stroke: '#2f80ed', 'stroke-width': 4 });
  },
  snow(n, motion, rnd) {
    let out = '';
    for (const [x, w, h, c] of [[60, 300, 230, '#8ea4c8'], [300, 360, 280, '#7d95be'], [560, 300, 210, '#9db2d4']]) {
      out += el('polygon', { points: `${x},${GY} ${x + w / 2},${GY - h} ${x + w},${GY}`, fill: c });
      out += el('polygon', { points: `${f(x + w / 2 - w * 0.11)},${f(GY - h * 0.72)} ${x + w / 2},${GY - h} ${f(x + w / 2 + w * 0.11)},${f(GY - h * 0.72)} ${f(x + w / 2 + 14)},${f(GY - h * 0.64)} ${x + w / 2},${f(GY - h * 0.74)} ${f(x + w / 2 - 16)},${f(GY - h * 0.63)}`, fill: '#ffffff' });
    }
    for (let i = 0; i < n(4, 6); i++) {
      const x = f(40 + i * 140 + rnd() * 40);
      out += el('rect', { x: x - 5, y: GY - 14, width: 10, height: 22, fill: '#6b4a2f' });
      for (const k of [0, 1, 2]) out += el('polygon', { points: `${x - 30 + k * 6},${GY - 10 - k * 26} ${x},${GY - 56 - k * 26} ${x + 30 - k * 6},${GY - 10 - k * 26}`, fill: k === 2 ? '#3f8f63' : '#2f7a52' });
    }
    for (let i = 0; i < n(9, 13); i++) {
      const y = f(40 + rnd() * 320);
      out += el('circle', { cx: f(30 + rnd() * 740), cy: y, r: f(2 + rnd() * 2), fill: '#ffffff' }, motion ? pulse('cy', `${y};${f(y + 70)};${y}`, f(4 + rnd() * 3)) : '');
    }
    return out;
  },
  city(n, motion, rnd) {
    let out = '';
    let x = 10;
    const count = n(8, 11);
    for (let i = 0; i < count; i++) {
      const w = f(54 + rnd() * 34);
      const h = f(110 + rnd() * 170);
      out += el('rect', { x: f(x), y: f(GY - h), width: w, height: h, fill: i % 2 ? '#5a6378' : '#6f7890' });
      for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) out += el('rect', { x: f(x + 10 + c * (w / 2 - 4)), y: f(GY - h + 16 + r * 30), width: 11, height: 15, fill: '#ffe08a' }, motion && rnd() < 0.2 ? pulse('opacity', '1;0.25;1', f(2 + rnd() * 3)) : '');
      if (rnd() < 0.4) out += el('line', { x1: f(x + w / 2), y1: f(GY - h), x2: f(x + w / 2), y2: f(GY - h - 26), stroke: '#3f4658', 'stroke-width': 3 });
      x += w + 8;
    }
    return out;
  },
  desert(n, motion, rnd) {
    let out = el('path', { d: `M0 ${GY} Q160 ${GY - 110} 330 ${GY - 30} T800 ${GY - 60} V${GY + 20} H0Z`, fill: '#e9b96f' }) + el('path', { d: `M0 ${GY} Q260 ${GY - 60} 470 ${GY - 6} T800 ${GY - 24} V${GY + 20} H0Z`, fill: '#f1cf93' });
    for (let i = 0; i < n(2, 3); i++) {
      const x = f(70 + i * 300 + rnd() * 60);
      out += el('rect', { x: x - 12, y: GY - 96, width: 24, height: 104, rx: 12, fill: '#3f9a5c' });
      out += el('path', { d: `M${x - 12} ${GY - 44} h-18 v-30`, fill: 'none', stroke: '#3f9a5c', 'stroke-width': 14, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }) + el('path', { d: `M${x + 12} ${GY - 56} h18 v-26`, fill: 'none', stroke: '#3f9a5c', 'stroke-width': 14, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    }
    return out;
  },
  forest(n, motion, rnd) {
    let out = '';
    for (let i = 0; i < n(6, 9); i++) {
      const x = f(30 + i * 96 + rnd() * 40);
      const h = f(90 + rnd() * 70);
      out += el('rect', { x: x - 8, y: f(GY - h), width: 16, height: f(h + 6), fill: '#7a5236' });
      out += el('circle', { cx: x, cy: f(GY - h - 20), r: f(44 + rnd() * 12), fill: '#3f9a5c' }) + el('circle', { cx: f(x - 26), cy: f(GY - h + 6), r: 30, fill: '#57b06c' }) + el('circle', { cx: f(x + 26), cy: f(GY - h + 2), r: 32, fill: '#2f8650' });
    }
    for (const x of [150, 560]) out += el('rect', { x: x - 5, y: GY + 44, width: 10, height: 16, fill: '#f3ead7' }) + el('path', { d: `M${x - 17} ${GY + 46} a17 15 0 0 1 34 0Z`, fill: '#e2574c' }) + el('circle', { cx: x - 6, cy: GY + 38, r: 3, fill: '#ffffff' }) + el('circle', { cx: x + 6, cy: GY + 41, r: 2.4, fill: '#ffffff' });
    return out;
  },
  night(n, motion, rnd) {
    let out = '';
    for (let i = 0; i < n(22, 30); i++) out += el('circle', { cx: f(rnd() * 800), cy: f(rnd() * 300), r: f(1 + rnd() * 2), fill: '#ffffff' }, motion && rnd() < 0.3 ? pulse('opacity', '1;0.2;1', f(1.5 + rnd() * 2.5)) : '');
    out += el('path', { d: `M0 ${GY} Q200 ${GY - 120} 420 ${GY - 30} T800 ${GY - 70} V${GY + 20} H0Z`, fill: '#232c52' }) + el('path', { d: `M0 ${GY} Q300 ${GY - 50} 520 ${GY - 4} T800 ${GY - 20} V${GY + 20} H0Z`, fill: '#2f3a66' });
    for (let i = 0; i < n(5, 8); i++) out += el('circle', { cx: f(60 + rnd() * 680), cy: f(330 + rnd() * 120), r: 3.4, fill: '#fff59a' }, motion ? pulse('opacity', '0.15;1;0.15', f(1.4 + rnd() * 2)) : '');
    return out;
  },
};

/**
 * 布景：返回 {defs, back}。n(a, b) 给出 a..b 之间的整数，决定云、鸟、浪花这些点缀各画几个。
 * 默认用真随机，所以同一道题两次画出来略有不同（真实模型也是这样）；要画得完全一样时传入 random。
 */
export function backdrop(scene, motion, rnd, random = Math.random) {
  const p = PALETTE[scene] ?? PALETTE.beach;
  const n = (a, b) => a + Math.floor(random() * (b - a + 1));
  const grad = (id, [a, b]) => el('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, el('stop', { offset: 0, 'stop-color': a }) + el('stop', { offset: 1, 'stop-color': b }));
  const defs = grad('sky', p.sky) + grad('ground', p.ground) + el('radialGradient', { id: 'sun', cx: 0.4, cy: 0.4, r: 0.7 }, el('stop', { offset: 0, 'stop-color': '#fff6c2' }) + el('stop', { offset: 1, 'stop-color': '#ffc93c' }));
  const road = ['city', 'desert', 'forest'].includes(scene);
  let back = el('rect', { width: 800, height: 600, fill: 'url(#sky)' }) + sunOrMoon(scene, motion) + clouds(n(2, 4), motion, rnd, scene === 'night');
  if (scene !== 'night') back += birds(n(2, 4), motion, rnd, p.ink);
  back += (MID[scene] ?? MID.beach)(n, motion, rnd);
  back += el('path', { d: `M0 ${GY} Q200 ${GY - 16} 400 ${GY} T800 ${GY} V600 H0Z`, fill: 'url(#ground)' });
  if (road) {
    back += el('rect', { x: 0, y: 500, width: 800, height: 62, fill: scene === 'forest' ? '#b98d5e' : '#4a5060' });
    if (scene !== 'forest') back += el('g', {}, (motion ? sway('0 0; -80 0', 0.7) : '') + Array.from({ length: 12 }, (_, i) => el('rect', { x: i * 80, y: 528, width: 44, height: 6, rx: 3, fill: '#f4e9c8' })).join(''));
  }
  return { defs, back, ink: p.ink };
}
