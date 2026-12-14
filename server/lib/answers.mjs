// 模型回答的解析与判分小工具。原则：对格式宽容（模型爱加引号、代码块、客套话），对内容严格。

export const upper = (s) => String(s ?? '').toUpperCase();
const compact = (s) => upper(s).replace(/[^A-Z0-9]/g, '');

/** 回答里出现的所有"长度为 len 的字母数字串"（已转大写、去重、保持出现顺序）。 */
export function findCodes(text, len = 4) {
  const out = [];
  const s = upper(text);
  const re = new RegExp(`(?<![A-Z0-9])[A-Z0-9]{${len}}(?![A-Z0-9])`, 'g');
  for (const m of s.matchAll(re)) if (!out.includes(m[0])) out.push(m[0]);
  // "K 7 M P" / "K-7-M-P" 这种被拆开的写法
  const spaced = new RegExp(`(?<![A-Z0-9])(?:[A-Z0-9][ \\-.]){${len - 1}}[A-Z0-9](?![A-Z0-9])`, 'g');
  for (const m of s.matchAll(spaced)) {
    const c = compact(m[0]);
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/** 回答是否给出了这个验证码。 */
export function hasCode(text, code) {
  const c = upper(code);
  if (findCodes(text, c.length).includes(c)) return true;
  const all = compact(text);
  return all.length <= c.length * 3 && all.includes(c);
}

/** 回答是否在说"我没看到图片"。 */
export function saysNoImage(text) {
  return /NOIMAGE|NO_IMAGE|看不到(这张|任何|该)?图|没有(看到|收到|发现|提供|附带|上传).{0,8}(图|附件)|无法(查看|看到|读取|访问|识别).{0,6}图|未(提供|收到|看到|检测到).{0,6}图|(can(no|')?t|cannot|unable to|don'?t|do not) (see|view|access|find) (the |any |an |your )?(image|picture|attachment|photo)|no (image|picture|attachment) (was |is |has been )?(provided|attached|included|uploaded|visible|found)|haven'?t (shared|provided|attached|uploaded)/i.test(
    String(text ?? ''),
  );
}

/** 最后给出的结论：优先取"答案: xxx / ANSWER: xxx"这一行，否则取最后一个非空行。 */
export function finalAnswer(text) {
  const s = String(text ?? '').trim();
  const tagged = [...s.matchAll(/(?:最终答案|答案|FINAL ANSWER|ANSWER|RESULT)\s*[:：=]\s*([^\n]+)/gi)];
  if (tagged.length) return tagged[tagged.length - 1][1].trim().replace(/^[`*"'「『\s]+|[`*"'」』。.\s]+$/g, '');
  const lines = s.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? '').replace(/^[`*"'\s]+|[`*"'。.\s]+$/g, '');
}

/** 结论里的整数（去掉千分位）。找不到返回 null。 */
export function finalInt(text) {
  const a = finalAnswer(text).replace(/(\d),(?=\d{3}\b)/g, '$1');
  const m = [...a.matchAll(/-?\d+/g)];
  if (m.length) return Number(m[m.length - 1][0]);
  const all = [...String(text ?? '').replace(/(\d),(?=\d{3}\b)/g, '$1').matchAll(/-?\d+/g)];
  return all.length ? Number(all[all.length - 1][0]) : null;
}

/** 从回答里抠出第一个 JSON 对象/数组（容忍代码块围栏和前后废话）。 */
export function parseJsonLoose(text) {
  const s = String(text ?? '');
  const tryParse = (t) => {
    try {
      return JSON.parse(t);
    } catch {
      return undefined;
    }
  };
  const direct = tryParse(s.trim());
  if (direct !== undefined) return direct;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fenced) {
    const v = tryParse(fenced[1].trim());
    if (v !== undefined) return v;
  }
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    const i = s.indexOf(open);
    const j = s.lastIndexOf(close);
    if (i >= 0 && j > i) {
      const v = tryParse(s.slice(i, j + 1));
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

/** 截断展示用。 */
export function clip(text, max = 160) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// ── 统计 ──────────────────────────────────────────────────────────────────────

export function percentile(values, p) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const idx = (v.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return v[lo] + (v[hi] - v[lo]) * (idx - lo);
}

export const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** 最小二乘直线拟合。points: [[x, y], …] */
export function linearFit(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = mean(points.map((p) => p[0]));
  const my = mean(points.map((p) => p[1]));
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const [x, y] of points) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
    syy += (y - my) ** 2;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept, r2 };
}

export const round = (x, d = 0) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
