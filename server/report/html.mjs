// 报告的独立 HTML 导出：一个文件，离线可看、可打印。
// 内容由网站前端的同一个渲染函数生成（web/assets/report-view.mjs），所以和网页上看到的完全一致。
// 文件里不含任何脚本，并用 CSP 禁止脚本执行 —— 报告里有被测网关和模型返回的文本，必须按不可信数据对待。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { renderReport } from '../../web/assets/report-view.mjs';
import { esc } from '../../web/assets/util.mjs';

const PAGE_CSS = `
.page { padding: 28px 16px 56px; }
.export-note { max-width: 1120px; margin: 0 auto 16px; font-size: 13px; color: var(--ink-2); }
`;

async function loadCss(webDir) {
  const files = await Promise.all(['tokens.css', 'report.css', 'lab.css'].map((f) => readFile(path.join(webDir, 'assets', f), 'utf8')));
  // 防御：样式表里不应该出现 </style>，万一出现也不能让它提前结束 <style> 块
  return (files.join('\n') + PAGE_CSS).replace(/<\/style/gi, '<\\/style');
}

/**
 * @param {object} report
 * @param {{siteName: string, siteUrl?: string|null, webDir: string}} o
 */
export async function renderStandalone(report, { siteName, siteUrl = null, webDir }) {
  const css = await loadCss(webDir);
  const body = renderReport(report, { siteName, siteUrl, utc: true });
  const title = [report.suite === 'draw' ? '绘图对比报告' : '中转站检测报告', report.target?.model, report.target?.host].filter(Boolean).join(' · ');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="robots" content="noindex">
<meta name="generator" content="${esc(siteName)}">
<title>${esc(title)}</title>
<style>${css}</style>
</head>
<body>
<main class="page">
<p class="export-note">这是导出的离线报告：每个检测项都可以点开看证据。时间为 UTC。</p>
${body}
</main>
</body>
</html>
`;
}
