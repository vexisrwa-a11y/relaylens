// 模型画出来的 SVG：从回答里取出来、清洗成一份格式良好的文档、量化成可以比较的指标。
//
// 安全边界不在这里：画作在页面和导出文件里一律以 <img src="data:image/svg+xml…"> 显示，
// 浏览器在这种模式下不执行脚本、不加载任何外部资源。这里的清洗是第二道防线，同时保证存进报告的是能渲染的 XML。
// 全部用 indexOf 手工扫描，对任何输入都是线性时间（不用可能回溯的正则去匹配成对标签）。

export const MAX_SVG_CHARS = 200_000;

const DENY = new Set(['script', 'foreignobject', 'iframe', 'embed', 'object', 'audio', 'video', 'canvas', 'handler', 'listener', 'html', 'body', 'head', 'metadata']);
const VOID_DROP = new Set(['base', 'link', 'meta']);
const SHAPES = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text', 'use', 'image']);
const FANCY = new Set(['lineargradient', 'radialgradient', 'pattern', 'filter', 'clippath', 'mask']);
const SMIL = new Set(['animate', 'animatetransform', 'animatemotion', 'set']);
const TEXTUAL = new Set(['text', 'tspan', 'textpath']);
const URL_ATTRS = new Set(['href', 'xlink:href', 'src']);
const COLOR_ATTRS = new Set(['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color']);
const NOT_A_COLOR = new Set(['none', 'transparent', 'currentcolor', 'inherit', 'initial', 'unset', '']);
const SAFE_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const NAME = /^[A-Za-z_][\w.-]*$/;

/** 把文本切成 标签 / 文字 / CDATA 三种片段；注释、处理指令、DOCTYPE 直接丢弃。 */
function* scan(s) {
  const n = s.length;
  let i = 0;
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) return void (yield { type: 'text', raw: s.slice(i) });
    if (lt > i) yield { type: 'text', raw: s.slice(i, lt) };
    const skipTo = (marker, from) => {
      const end = s.indexOf(marker, from);
      return end < 0 ? n : end + marker.length;
    };
    if (s.startsWith('<!--', lt)) i = skipTo('-->', lt + 4);
    else if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      yield { type: 'cdata', raw: s.slice(lt + 9, end < 0 ? n : end) };
      i = end < 0 ? n : end + 3;
    } else if (s.startsWith('<?', lt)) i = skipTo('?>', lt + 2);
    else if (s.startsWith('<!', lt)) {
      const br = s.indexOf('[', lt);
      const gt = s.indexOf('>', lt);
      i = br >= 0 && gt >= 0 && br < gt ? skipTo('>', skipTo(']', br)) : gt < 0 ? n : gt + 1; // DOCTYPE 可能带内部子集
    } else {
      let j = lt + 1;
      let quote = null;
      for (; j < n; j++) {
        const c = s[j];
        if (quote) quote = c === quote ? null : quote;
        else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
      }
      if (j >= n) return; // 没写完的标签：后面的全部丢弃
      yield { type: 'tag', raw: s.slice(lt, j + 1) };
      i = j + 1;
    }
  }
}

/** 样式里只允许引用本文档内的 #id；@import 与各种老式的脚本入口一律去掉。 */
export function cleanCss(css) {
  let out = '';
  let i = 0;
  const lower = css.toLowerCase();
  for (;;) {
    const at = lower.indexOf('url(', i);
    if (at < 0) break;
    const end = css.indexOf(')', at + 4);
    if (end < 0) {
      out += css.slice(i, at); // 没闭合的 url(：连同后面的内容一起丢弃
      i = css.length;
      break;
    }
    const inner = css.slice(at + 4, end).trim().replace(/^['"]|['"]$/g, '').trim();
    out += css.slice(i, at) + (/^#[\w.-]+$/.test(inner) ? `url(${inner})` : 'none');
    i = end + 1;
  }
  out += css.slice(i);
  return out.replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(').replace(/javascript\s*:/gi, '').replace(/(-moz-binding|behavior)\s*:[^;}]*/gi, '').replace(/\]\]>/g, '');
}

const fixText = (t) => t.replace(/&nbsp;/g, '&#160;').replace(/&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g, '&amp;');
const attrEsc = (v) => fixText(v).replace(/"/g, '&quot;').replace(/</g, '&lt;');
const colorOf = (v) => String(v).toLowerCase().replace(/\s+/g, '');

function parseTag(raw) {
  const m = /^<\s*(\/?)\s*([A-Za-z_][\w:.-]*)/.exec(raw);
  if (!m) return null;
  const selfClose = /\/\s*>$/.test(raw);
  const attrs = [];
  const body = raw.slice(m[0].length, selfClose ? raw.lastIndexOf('/') : -1);
  for (const a of body.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g)) {
    const v = a[2] ?? '';
    attrs.push([a[1], /^["']/.test(v) ? v.slice(1, -1) : v]);
  }
  return { close: m[1] === '/', name: m[2], lower: m[2].toLowerCase(), selfClose, attrs };
}

/**
 * 清洗并量化一段 SVG 文本。
 * @returns {{ok: boolean, reason?: string, svg?: string, truncated?: boolean, removed?: number, text?: string, viewBox?: string|null, metrics?: object}}
 */
export function inspectSvg(input) {
  const src = String(input ?? '');
  const start = src.search(/<svg[\s>]/i);
  if (start < 0) return { ok: false, reason: '回答里没有 <svg> 元素' };
  const lastClose = src.toLowerCase().lastIndexOf('</svg>');
  const truncated = lastClose < start;
  const body = truncated ? src.slice(start) : src.slice(start, lastClose + 6);
  if (body.length > MAX_SVG_CHARS) return { ok: false, reason: `SVG 超过 ${Math.round(MAX_SVG_CHARS / 1000)}K 字符，不予渲染` };

  const out = [];
  const stack = [];
  const count = { elements: 0, shapes: 0, pathCommands: 0, gradients: 0, groups: 0, smil: 0 };
  const colors = new Set();
  const keyframes = new Set();
  let css = '';
  let text = '';
  let removed = 0;
  let skip = null; // 正在丢弃的子树：{name, depth}
  let viewBox = null;
  const inside = (set) => stack.some((n) => set.has(n.toLowerCase()));
  const noteCss = (c) => {
    for (const m of c.matchAll(/@keyframes\s+([\w-]+)/gi)) keyframes.add(m[1]);
    for (const m of c.matchAll(/(?:^|[;{\s])(?:fill|stroke|stop-color|background(?:-color)?|color)\s*:\s*([^;}]+)/gi)) if (!NOT_A_COLOR.has(colorOf(m[1])) && !/^url\(/i.test(m[1].trim())) colors.add(colorOf(m[1]));
  };

  for (const tok of scan(body)) {
    if (tok.type !== 'tag') {
      if (skip || !stack.length) continue;
      const inStyle = stack.at(-1).toLowerCase() === 'style';
      if (inStyle) {
        // 样式统一包进 CDATA；原文若是转义过的文字（a &gt; b），先还原
        const c = cleanCss(tok.type === 'cdata' ? tok.raw : tok.raw.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]));
        noteCss(c);
        css += c;
        out.push(`<![CDATA[${c}]]>`);
      } else {
        out.push(tok.type === 'cdata' ? tok.raw.replace(/&/g, '&amp;').replace(/</g, '&lt;') : fixText(tok.raw));
        if (inside(TEXTUAL)) text += tok.raw;
      }
      continue;
    }
    const t = parseTag(tok.raw);
    if (!t) continue;
    if (skip) {
      if (t.lower === skip.name && !t.selfClose) skip.depth += t.close ? -1 : 1;
      if (skip.depth <= 0) skip = null;
      continue;
    }
    if (t.close) {
      const at = stack.lastIndexOf(t.name);
      if (at < 0) continue; // 多出来的闭合标签
      while (stack.length > at) out.push(`</${stack.pop()}>`); // 中间没闭合的一并补上
      if (!stack.length) break; // 根元素结束：后面即使还有第二个 <svg> 也不要（一份文档只能有一个根）
      continue;
    }
    if (!stack.length && t.lower !== 'svg') continue;
    if (DENY.has(t.lower) || !NAME.test(t.name)) {
      removed++;
      if (!t.selfClose) skip = { name: t.lower, depth: 1 };
      continue;
    }
    if (VOID_DROP.has(t.lower)) {
      removed++;
      continue;
    }
    const attrs = new Map();
    const root = !stack.length;
    for (const [k, v] of t.attrs) {
      const key = k.toLowerCase();
      const plain = v.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
      const bad =
        key.startsWith('on') || key.startsWith('xmlns') || !/^(xlink:|xml:)?[A-Za-z_][\w.-]*$/.test(k) || plain.includes('javascript:') || plain.includes('data:text/html') ||
        (URL_ATTRS.has(key) && !(v.trim().startsWith('#') || (t.lower === 'image' && SAFE_IMAGE.test(v.trim())))) ||
        (key === 'attributename' && /href/i.test(v));
      if (bad) {
        if (!key.startsWith('xmlns')) removed++;
        continue;
      }
      if (!attrs.has(k)) attrs.set(k, key === 'style' || /url\(/i.test(v) ? cleanCss(v) : v);
    }
    if (root) {
      attrs.set('xmlns', 'http://www.w3.org/2000/svg');
      attrs.set('xmlns:xlink', 'http://www.w3.org/1999/xlink');
      const w = parseFloat(attrs.get('width'));
      const h = parseFloat(attrs.get('height'));
      if (!attrs.has('viewBox')) attrs.set('viewBox', w > 0 && h > 0 && !/%/.test(`${attrs.get('width')}${attrs.get('height')}`) ? `0 0 ${w} ${h}` : '0 0 800 600');
      viewBox = attrs.get('viewBox').trim().replace(/[\s,]+/g, ' ');
    }
    count.elements++;
    if (SHAPES.has(t.lower)) count.shapes++;
    if (FANCY.has(t.lower)) count.gradients++;
    if (SMIL.has(t.lower)) count.smil++;
    if (t.lower === 'g') count.groups++;
    for (const [k, v] of attrs) {
      const key = k.toLowerCase();
      if (key === 'd') count.pathCommands += (v.match(/[MmLlHhVvCcSsQqTtAaZz]/g) ?? []).length;
      else if (key === 'points') count.pathCommands += Math.floor((v.match(/-?\d*\.?\d+/g) ?? []).length / 2);
      else if (COLOR_ATTRS.has(key) && !NOT_A_COLOR.has(colorOf(v)) && !/^url\(/i.test(v.trim())) colors.add(colorOf(v));
      else if (key === 'style') noteCss(v);
    }
    out.push(`<${t.name}${[...attrs].map(([k, v]) => ` ${k}="${attrEsc(v)}"`).join('')}${t.selfClose ? '/>' : '>'}`);
    if (!t.selfClose) stack.push(t.name);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  if (!out.length) return { ok: false, reason: '没有可渲染的 SVG 内容' };
  const svg = out.join('');
  const animatedByCss = keyframes.size && /animation(-name)?\s*:/i.test(`${css}${svg}`) ? keyframes.size : 0;
  return {
    ok: true,
    svg,
    truncated,
    removed,
    text: text.replace(/\s+/g, ' ').trim(),
    viewBox,
    metrics: { bytes: Buffer.byteLength(svg), elements: count.elements, shapes: count.shapes, pathCommands: count.pathCommands, colors: Math.min(colors.size, 99), gradients: count.gradients, groups: count.groups, animations: count.smil + animatedByCss },
  };
}

/** "精细度"：把图形数量、路径细节、用色、渐变滤镜、动画合成一个数，用来和官方的同题画作比大小。 */
export function detailIndex(m) {
  if (!m) return 0;
  return Math.round(m.shapes + m.pathCommands * 0.2 + m.colors * 1.5 + m.gradients * 3 + m.animations * 4);
}

export const svgDataUrl = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
