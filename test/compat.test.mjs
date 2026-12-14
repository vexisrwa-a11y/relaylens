// 兼容性守卫：页面要在内核较旧的浏览器里也能正常显示和使用（不少国产浏览器、旧款手机的内核停在几年前）。
// 这里不启动浏览器，只扫前端的样式表和脚本，把"旧内核不认识、一用就坏"的写法挡在外面：
//   - 样式：旧内核遇到不认识的函数 / 选择器，会把整条声明甚至整条规则丢掉（标题缩成小字、栏目挤成一字一行）；
//   - 脚本：遇到不认识的语法，整个应用脚本都不会运行（表单点不动、报告打不开）。
// 真机上的核对见 scripts/browser-check.mjs；这里守的是"别再把这些写法加回来"。
//   node --test test/compat.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'assets');
const files = (ext) => readdirSync(ASSETS).filter((f) => f.endsWith(ext)).sort();
const read = (f) => readFileSync(path.join(ASSETS, f), 'utf8');
/** 去掉注释，但保留换行（报错时行号还对得上）。 */
const blank = (m) => m.replace(/[^\n]/g, ' ');
const cssCode = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, blank);
/** 脚本去注释：块注释，以及行首或空白之后的 // 注释（"https://" 里的 // 前面是冒号，不会被误删）。 */
const jsCode = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|\s)\/\/.*$/gm, '$1');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** 在一组文件里找不该出现的写法，返回"文件:行号 说明"的列表。 */
function scan(list, code, rules) {
  const hits = [];
  for (const f of list) {
    const text = code(f);
    for (const [why, re] of rules) {
      for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) {
        hits.push(`${f}:${lineOf(text, m.index)} ${why} —— ${m[0].trim().slice(0, 40)}`);
      }
    }
  }
  return hits;
}

/** 把样式表拆成规则：{ file, line, at: 外层的 @ 规则, selectors, list: [[属性, 值]…] }。 */
function parseCss(f) {
  const src = cssCode(f);
  const rules = [];
  const stack = [];
  let buf = '';
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '}') {
      stack.pop();
      buf = '';
    } else if (ch !== '{') {
      if (!buf.trim()) start = i;
      buf += ch;
    } else {
      const head = buf.trim();
      buf = '';
      if (head.startsWith('@') && !/^@(font-face|page)\b/.test(head)) {
        stack.push(head);
        continue;
      }
      const end = src.indexOf('}', i);
      // 值里可能有带分号的 data: 地址，所以只按"引号和括号之外的分号"拆
      const parts = [];
      let cur = '';
      let quote = '';
      let depth = 0;
      for (const c of src.slice(i + 1, end)) {
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '(') depth += 1;
        else if (c === ')') depth -= 1;
        else if (c === ';' && depth === 0) {
          parts.push(cur);
          cur = '';
          continue;
        }
        cur += c;
      }
      parts.push(cur);
      const list = parts.filter((p) => p.includes(':')).map((p) => [p.slice(0, p.indexOf(':')).trim(), p.slice(p.indexOf(':') + 1).trim()]);
      rules.push({ file: f, line: lineOf(src, start), at: [...stack], selectors: head.split(',').map((s) => s.trim().replace(/\s+/g, ' ')), list });
      i = end;
    }
  }
  return rules;
}
const RULES = files('.css').flatMap(parseCss).filter((r) => !r.at.some((a) => a.startsWith('@keyframes')));
const where = (r) => `${r.file}:${r.line} ${r.selectors.join(', ').slice(0, 60)}`;
const values = (r, prop) => r.list.filter(([p]) => p === prop).map(([, v]) => v);
const has = (r, prop, re) => values(r, prop).some((v) => re.test(v));
const GAPS = ['gap', 'row-gap', 'column-gap', 'grid-gap'];
const hasGap = (r) => GAPS.some((p) => has(r, p, /[1-9]/));
const isFlex = (r) => has(r, 'display', /^(inline-)?flex$/);
const isGrid = (r) => has(r, 'display', /^(inline-)?grid$/);

test('样式表能被完整解析：花括号成对', () => {
  assert.ok(RULES.length > 500, `只解析出 ${RULES.length} 条规则`);
  for (const f of files('.css')) {
    const text = cssCode(f);
    // 多出一个 } 不会报错，但它后面的一整块规则（比如打印样式）会被浏览器悄悄丢掉
    assert.equal(text.split('{').length, text.split('}').length, `${f} 的花括号不成对`);
  }
});

test('样式不依赖旧内核不认识的特性', () => {
  const hits = scan(files('.css'), cssCode, [
    ['color-mix()', /color-mix\(/],
    ['容器查询', /@container|container-(type|name)\s*:|\d(cqw|cqh|cqi|cqb|cqmin|cqmax)\b/],
    [':has() / :is() / :where()', /:(has|is|where)\(/],
    ['inset 简写（写成 top / right / bottom / left）', /(^|[;{\s])inset\s*:/],
    ['aspect-ratio（用 padding-top 百分比撑出比例）', /(^|[;{\s])aspect-ratio\s*:/],
    ['逻辑方向的属性（margin-inline 之类）', /(margin|padding|border|inset)-(inline|block)\b/],
    ['动态视口单位', /\d[dsl]v[hw]\b/],
    ['clamp() / min() / max()（用媒体查询分档）', /\b(clamp|min|max)\(/],
    ['@layer / @scope / @property / @starting-style', /@(layer|scope|property|starting-style)\b/],
    ['text-wrap', /text-wrap\s*:/],
    ['嵌套规则', /&\s*[:.[>+~]/],
    ['subgrid', /\bsubgrid\b/],
    ['单独的 translate / rotate / scale 属性', /(^|[;{\s])(translate|rotate|scale)\s*:/],
    ['空格分隔的颜色写法、八位十六进制色', /rgba?\([^,)]+\s[^,)]+\)|#[0-9a-fA-F]{8}\b/],
  ]);
  assert.deepEqual(hits, []);
});

test('弹性布局不靠 gap 留间距', () => {
  // 旧内核只认网格里的 gap。弹性容器的间距用外边距；从"网格 + gap"切到弹性布局的规则要写 gap: 0，把网格那套间距清掉，
  // 否则新内核里是"gap + 外边距"、旧内核里只有外边距，两边间距对不上。
  const bad = RULES.filter((r) => isFlex(r) && hasGap(r)).map(where);
  assert.deepEqual(bad, [], '弹性容器上写了 gap');
  /** 规则作用的元素：选择器最后一段，去掉伪类 / 属性条件。只看带类名的（li、summary 这种光秃秃的标签名在不同组件里是不同的元素）。 */
  const subject = (sel) => sel.split(/\s*[ >+~]\s*/).pop().replace(/::?[a-z-]+(\([^)]*\))?/g, '').replace(/\[[^\]]*\]/g, '');
  const gridWithGap = new Set(RULES.filter((r) => isGrid(r) && hasGap(r)).flatMap((r) => r.selectors.map(subject)).filter((k) => k.includes('.')));
  const leak = RULES.filter((r) => isFlex(r) && r.selectors.some((s) => gridWithGap.has(subject(s))) && !GAPS.some((p) => has(r, p, /^0/))).map(where);
  assert.deepEqual(leak, [], '同一个元素在别处是"网格 + gap"，这里改成弹性布局却没写 gap: 0');
});

test('新选择器、新属性都留了旧内核的退路', () => {
  const bad = [];
  for (const r of RULES) {
    // 选择器列表里只要有一个旧内核不认识的，整条规则都会被丢掉：:focus-visible 必须单独成条
    const fv = r.selectors.filter((s) => s.includes(':focus-visible')).length;
    if (fv && fv !== r.selectors.length) bad.push(`${where(r)} —— :focus-visible 和别的选择器写在了同一条规则里`);
    if (has(r, 'overflow-wrap', /anywhere/) && !has(r, 'word-break', /break-word/)) bad.push(`${where(r)} —— overflow-wrap: anywhere 后面要跟 word-break: break-word`);
    if (has(r, 'position', /^sticky$/) && !has(r, 'position', /^-webkit-sticky$/)) bad.push(`${where(r)} —— position: sticky 前面要有 -webkit-sticky`);
    if (values(r, 'backdrop-filter').length && !values(r, '-webkit-backdrop-filter').length) bad.push(`${where(r)} —— backdrop-filter 要带 -webkit- 前缀的写法`);
    if (has(r, 'appearance', /none/) && !has(r, '-webkit-appearance', /none/)) bad.push(`${where(r)} —— appearance: none 要带 -webkit- 前缀的写法`);
    if (values(r, 'scroll-margin-top').length && !values(r, 'scroll-snap-margin-top').length) bad.push(`${where(r)} —— scroll-margin-top 前面要有 scroll-snap-margin-top`);
    // 渐变字：不支持的内核里会变成看不见的透明字，所以只能写在 @supports 里
    const clipText = has(r, 'background-clip', /text/) || has(r, '-webkit-background-clip', /text/) || values(r, '-webkit-text-fill-color').length > 0;
    if (clipText && !r.at.some((a) => a.startsWith('@supports'))) bad.push(`${where(r)} —— 渐变字要放在 @supports 里`);
  }
  assert.deepEqual(bad, []);
});

test('应用脚本不用旧内核不认识的语法和接口', () => {
  // 基线是"认识 ?. 和 ?? 的内核"（Chrome 80、Safari 13.1、Firefox 74）；比它更新的写法一律不用
  const hits = scan([...files('.mjs'), 'theme.js'], jsCode, [
    ['逻辑赋值 ??= ||= &&=', /\?\?=|\|\|=|&&=/],
    ['.at()', /\.at\(/],
    ['.replaceAll()', /\.replaceAll\(/],
    ['.replaceChildren()', /\.replaceChildren\(/],
    ['structuredClone', /\bstructuredClone\b/],
    ['Object.hasOwn', /Object\.hasOwn\b/],
    ['findLast / findLastIndex', /\.findLast(Index)?\(/],
    ['toSorted / toReversed / toSpliced', /\.to(Sorted|Reversed|Spliced)\(/],
    ['Object.groupBy / Map.groupBy', /\.groupBy\(/],
    ['Promise.any / Promise.withResolvers', /Promise\.(any|withResolvers)\b/],
    ['AbortSignal.timeout / AbortSignal.any', /AbortSignal\.(timeout|any)\b/],
    ['addEventListener 的 signal 选项（改成自己 removeEventListener）', /addEventListener\([^;]*\{[^}]*\bsignal\b/],
    ['crypto.randomUUID', /\brandomUUID\b/],
    ['正则的后行断言（旧版 Safari 遇到会整个脚本报语法错误）', /\(\?<[=!]/],
    ['数字分隔符', /\b\d+_\d/],
    ['类的私有成员 / 静态块', /[\s.(]#[a-zA-Z_]\w*\s*[=(;)]|^\s*static\s*\{/m],
    ['requestIdleCallback（Safari 没有）', /\brequestIdleCallback\b/],
    ['<dialog>.showModal()', /\.showModal\(/],
    ['选择器里的 :has() / :is() / :where() / :focus-visible（旧内核会抛异常）', /:(has|is|where)\(|:focus-visible/],
  ]);
  assert.deepEqual(hits, []);
});

test('theme.js 只用 ES5 的写法', () => {
  // 它在 <head> 里同步执行，负责主题、抽屉菜单，以及"应用脚本没跑起来"的提示 —— 所以它自己必须在最旧的浏览器里也能跑
  const hits = scan(['theme.js'], jsCode, [
    ['箭头函数', /=>/],
    ['let / const / class', /\b(let|const|class)\s/],
    ['模板字符串', /`/],
    ['?. 和 ??', /\?\.(?!\d)|\?\?/],
    ['展开运算符', /\.\.\./],
    ['async / await', /\b(async|await)\b/],
    ['for…of', /\bfor\s*\([^)]*\sof\s/],
  ]);
  assert.deepEqual(hits, []);
});

test('表单里的控件名不盖住表单自己的属性', () => {
  // <form id="x"><input name="id"> 之后，form.id 拿到的是那个输入框而不是 "x"（表单会把控件按名字挂到自己身上）：
  // 按 id 分辨表单的代码认不出它，提交就没人接管，页面的 CSP 又不许表单真的提交 —— 结果是按钮点了没反应。
  const SITE = path.join(ASSETS, '..', '..', 'server', 'site');
  const SHADOW = /\bname="(id|action|method|target|submit|reset|elements|length|className|classList|dataset|hidden|style|children|attributes|tagName|innerHTML|textContent|querySelector|querySelectorAll|getAttribute|setAttribute|addEventListener|removeEventListener|closest|matches|contains|remove|noValidate|enctype|encoding|checkValidity|reportValidity|requestSubmit)"/g;
  const hits = [];
  for (const [dir, list] of [[ASSETS, files('.mjs')], [SITE, readdirSync(SITE).filter((f) => f.endsWith('.mjs')).sort()]]) {
    for (const f of list) {
      const text = readFileSync(path.join(dir, f), 'utf8');
      for (const m of text.matchAll(SHADOW)) hits.push(`${f}:${lineOf(text, m.index)} 控件名 ${m[1]} 会盖住表单的同名属性`);
    }
  }
  assert.deepEqual(hits, []);
});
