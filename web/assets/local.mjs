// 浏览器本地存储："我的报告"列表、上次填的表单（不含密钥）、主题。
// 报告的"所有者令牌"只存在发起检测的这个浏览器里，删除报告、公开/取消公开要用它。
const REPORTS = 'relaylens.reports.v1';
const FORM = 'relaylens.form.v1';
const THEME = 'relaylens.theme';

function read(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式或存储已满：不影响检测本身 */
  }
}

export function listMine() {
  const list = read(REPORTS, []);
  return Array.isArray(list) ? list.filter((x) => x && typeof x.id === 'string') : [];
}

export function saveMine(entry) {
  const list = listMine().filter((x) => x.id !== entry.id);
  list.unshift(entry);
  write(REPORTS, list.slice(0, 200));
}

export function removeMine(id) {
  write(REPORTS, listMine().filter((x) => x.id !== id));
}

export const tokenOf = (id) => listMine().find((x) => x.id === id)?.token ?? null;

/** 记住上次填的地址、模型、协议、套餐。密钥从不保存。 */
export const loadForm = () => read(FORM, {});
export const saveForm = (v) => write(FORM, v);

export function getTheme() {
  try {
    return localStorage.getItem(THEME);
  } catch {
    return null;
  }
}

export function setTheme(theme) {
  try {
    if (theme) localStorage.setItem(THEME, theme);
    else localStorage.removeItem(THEME);
  } catch {
    /* 忽略 */
  }
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
