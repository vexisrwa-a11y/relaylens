// 站点用到的线条图标（24×24，描边跟随文字颜色）。只有固定的路径数据，不含任何外部输入。
// 服务端直出页面和浏览器里重绘表单用的是同一份，所以放在 web/assets 下。
import { raw } from './util.mjs';

const PATHS = {
  swap: 'M7 7h12l-3-3M17 17H5l3 3',
  layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5M3 17.5l9 5 9-5',
  gauge: 'M4.5 18a8.5 8.5 0 1 1 15 0M12 14l4-5M12 15.5h.01',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  image: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  zap: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z',
  sliders: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
  replay: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 8v4l3 2',
  fingerprint: 'M12 11v4a7 7 0 0 1-1 3.6M8 12a4 4 0 0 1 8 0v2a13 13 0 0 1-1.4 6M5 15v-3a7 7 0 0 1 13.5-2.6M19 13v1',
  dice: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01',
  scale: 'M12 3v18M5 7h14M5 7l-3 7a3.4 3.4 0 0 0 6 0L5 7zM19 7l-3 7a3.4 3.4 0 0 0 6 0l-3-7zM8 21h8',
  seal: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3zM9 12l2 2 4-4',
  lock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM8 11V8a4 4 0 0 1 8 0v3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4-4',
  report: 'M7 3h8l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M9 13h6M9 17h4',
  key: 'M14.5 4a5.5 5.5 0 1 1-5.2 7.3L4 16.6V20h3.4l.6-2h2l.7-2.2 1.2-.4A5.5 5.5 0 0 1 14.5 4zM16.5 8h.01',
  grid: 'M4 4h7v8H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 14h7v6H4z',
  palette: 'M12 3a9 9 0 1 0 0 18c1.2 0 2-.9 2-2 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.2 0-1.1.9-2 2-2h2.2A3.8 3.8 0 0 0 21 10.7C21 6.5 17 3 12 3zM7.5 12.5h.01M9.5 8h.01M14.5 7.5h.01',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  book: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4zM5 17a3 3 0 0 1 3-3h11M9 8h6',
  drop: 'M12 3s6 6.3 6 11a6 6 0 0 1-12 0c0-4.7 6-11 6-11zM9.5 14.5a2.5 2.5 0 0 0 2.5 2.5',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6L6 18',
  fold: 'M11 7l-5 5 5 5M18 7l-5 5 5 5',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  play: 'M7 5l12 7-12 7V5z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  chevron: 'M9 6l6 6-6 6',
  spark: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z',
  clock: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 7.5V12l3 2',
  globe: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM3 12h18M12 3c2.4 2.5 3.7 5.5 3.7 9s-1.3 6.5-3.7 9c-2.4-2.5-3.7-5.5-3.7-9S9.6 5.5 12 3z',
  external: 'M14 4h6v6M20 4l-9 9M18 13.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5.5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  download: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14',
  sun: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4',
  monitor: 'M4 4h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM9 20h6M12 16v4',
  share: 'M12 15V3.5M7.5 8L12 3.5 16.5 8M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM18.5 14H20M14 18.5V20h2.5M18.5 18.5H20V20h-1.5',
  printer: 'M7 9V3.5h10V9M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6.5H7z',
  copy: 'M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  down: 'M6 9l6 6 6-6',
  hide: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.4 10.4 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.3 3.6M6.4 6.4C4.3 7.8 2.8 9.9 2 12c1 2.5 5 7 10 7 1.6 0 3.1-.4 4.4-1.1',
  star: 'M12 3.5c.6 3.6 2.7 5.8 6.4 6.5-3.7.7-5.8 2.9-6.4 6.5-.6-3.6-2.7-5.8-6.4-6.5 3.7-.7 5.8-2.9 6.4-6.5zM18.5 15.5c.2 1.4 1 2.2 2.4 2.5-1.4.3-2.2 1.1-2.4 2.5-.3-1.4-1.1-2.2-2.5-2.5 1.4-.3 2.2-1.1 2.5-2.5z',
};

/** @param {keyof typeof PATHS} name */
export function icon(name, size = 22) {
  const d = PATHS[name] ?? PATHS.check;
  return raw(`<svg class="ico" viewBox="0 0 24 24" width="${Number(size)}" height="${Number(size)}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`);
}

// 品牌标志"星辰"：放大镜里一颗四角星，右上角一点星光。底色和图形的颜色由样式表按配色和所在位置决定（.bm-bg / .bm-ln / .bm-fl）
const mark = raw(`<svg class="brand-mark" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><rect class="bm-bg" width="32" height="32" rx="9"/><g class="bm-ln" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle cx="14" cy="14" r="7.4" stroke-width="2.3"/><path d="M19.6 19.6l4.8 4.8" stroke-width="2.8"/></g><path class="bm-fl" d="M14 9.6c.5 2.4 1.9 3.9 4.4 4.4-2.5.5-3.9 1.9-4.4 4.4-.5-2.5-1.9-3.9-4.4-4.4 2.5-.5 3.9-2 4.4-4.4z"/><circle class="bm-fl" cx="24.3" cy="7.7" r="1.6"/></svg>`);
export const brandMark = mark;
export const brandMarkFoot = mark;
export const brandMarkTop = mark;
