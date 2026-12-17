// 鉴定证书：证书编号 / 验真链接的取法（certMeta），以及纯前端 Canvas 绘制的 2x 高清 PNG。
//
// 设计：深色墨黑底 + 暖金描边（与报告页顶部的"鉴定证书卡"同一套配色），1600×1120 逻辑像素，
// 2 倍绘制（实际 3200×2240）。包含站点名、证书编号、模型、分数与等级、结论、渠道与官 Key 标记、
// Top 发现、维度得分条、检测时间、签发方、验真链接与手绘二维码。不依赖任何外部库或图片。
//
// 这个模块也会被服务端（离线 HTML 导出）导入：只用到 certMeta 等纯函数，模块求值时不会碰 DOM。
import { fmtNum, toneOfScore } from './util.mjs';
import { qrMatrix } from './qr.mjs';
import { channelView, channelOfficial, channelModeLabel } from './report-extra.mjs';

const pad2 = (n) => String(n).padStart(2, '0');

/** 北京时间（UTC+8）的日期 YYYYMMDD，证书编号用。 */
export function ymdUTC8(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + 8 * 3600000);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
}

/** 北京时间的"2026-12-17 09:13 UTC+8"。证书和验真页统一用它，不随看报告的浏览器时区变。 */
export function fmtTimeUTC8(iso) {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return String(iso);
  const d = new Date(t + 8 * 3600000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())} UTC+8`;
}

function stripSlash(s) {
  return String(s || '').replace(/\/+$/, '');
}

/** 站内验真地址（hash 路由）：#/verify?id=<id>&sig=<seal.mac>。 */
export function verifyHash(report, sig) {
  const id = String(report && report.id ? report.id : '');
  const s = String(sig || '').trim();
  return `#/verify?id=${encodeURIComponent(id)}${s ? `&sig=${encodeURIComponent(s)}` : ''}`;
}

function joinSite(siteUrl, link) {
  const s = String(link || '');
  if (!siteUrl) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return `${stripSlash(siteUrl)}/${s.replace(/^\/+/, '')}`;
}

/**
 * 证书元信息。优先用服务端给的 cert（GET /api/reports/:id 的 doc.cert）：
 *   {cert_no, issued_at, verify_url, sig, issuer, expires_at}
 * 接口还没返回时按规则兜底：XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>，验真链接用站点地址 + #/verify?id=&sig=。
 * @param {object} report
 * @param {{cert?: object|null, siteName?: string, siteUrl?: string|null}} [o]
 */
export function certMeta(report, o = {}) {
  const r = report || {};
  const c = o.cert && typeof o.cert === 'object' ? o.cert : {};
  const id = String(r.id || '');
  const shortId = id.replace(/[^a-f0-9]/gi, '').slice(0, 8).toUpperCase() || '00000000';
  const issuedRaw = c.issued_at || r.createdAt || '';
  const ymd = ymdUTC8(issuedRaw);
  const fallbackNo = ymd ? `XC-${ymd}-${shortId}` : `XC-LOCAL-${shortId}`;
  const certNo = String(c.cert_no || '').trim() || fallbackNo;
  const sig = String(c.sig || (r.seal && r.seal.mac) || '').trim();
  const issuer = String(c.issuer || o.siteName || '星辰模型检测').trim();
  // 隐藏地址后的副本（report.redacted）会被服务端重新封印：它的 mac 和已存报告的 mac 不同，
  // 拿去和验真接口比对会判"签章不符"。所以这种副本的验真链接只带 id（验真接口仍会核对报告封印与证书编号）；
  // 有服务端 cert 时以 cert.sig 为准，网页与证书二维码都带完整 sig。
  const linkSig = String(c.sig || '').trim() || (r.redacted ? '' : sig);
  const hash = verifyHash(r, linkSig);
  let verifyUrl = String(c.verify_url || '').trim();
  if (verifyUrl) {
    // 服务端可能给的是根路径 "/#/verify?..." 或相对地址，统一补成绝对地址
    if (!/^https?:\/\//i.test(verifyUrl)) verifyUrl = joinSite(o.siteUrl, verifyUrl);
  } else {
    verifyUrl = joinSite(o.siteUrl, hash);
  }
  return {
    certNo,
    certShort: shortId,
    sig,
    signed: Boolean(sig),
    issuer,
    issuedAt: fmtTimeUTC8(issuedRaw),
    issuedRaw,
    verifyHash: hash,
    verifyUrl,
    expiresAt: c.expires_at != null ? c.expires_at : null,
  };
}

/** 证书要展示的数据：报告、证书元信息、渠道与官 Key、Top 发现、维度得分，一次整理好。 */
export function certificateData(report, o = {}) {
  const r = report || {};
  const meta = certMeta(r, o);
  const target = r.target || {};
  const v = r.verdict || {};
  const s = r.score || {};
  const failed = r.status === 'failed';
  const chan = channelView(r);
  const official = channelOfficial(chan);
  const tone = ['ok', 'warn', 'bad', 'muted', 'info'].includes(v.tone) ? v.tone : 'muted';
  const usage = r.usage || null;
  const tokens = usage ? (usage.inputTokens || 0) + (usage.outputTokens || 0) : 0;
  const requests = usage ? usage.requests || 0 : 0;
  const findings = (Array.isArray(r.findings) ? r.findings : [])
    .filter((f) => f && f.text)
    .slice(0, 4)
    .map((f) => ({
      text: String(f.text),
      tone: f.critical ? 'bad' : ['bad', 'warn', 'note', 'ok', 'info', 'muted'].includes(f.tone) ? f.tone : 'muted',
      tag: f.critical ? '确凿' : ({ bad: '异常', warn: '疑点', note: '说明', info: '说明', ok: '通过', muted: '说明' }[f.tone] || '说明'),
    }));
  const dims = (Array.isArray(r.dimensions) ? r.dimensions : [])
    .filter((d) => d && d.title && ((Array.isArray(d.probes) && d.probes.length) || d.score != null))
    .map((d) => ({
      title: String(d.title),
      score: d.score == null || Number.isNaN(Number(d.score)) ? null : Math.max(0, Math.min(100, Number(d.score))),
    }));
  return {
    meta,
    reportId: String(r.id || ''),
    model: String(target.model || '—'),
    suite: String(r.suite || ''),
    suiteLabel: r.suite === 'draw' ? '绘图对比' : ({ quick: '快速体检', standard: '标准检测', deep: '深度审计' }[r.suite] || r.suite || '检测'),
    protocol: String(target.protocolLabel || '未能确定'),
    failed,
    total: failed || s.total == null ? null : Math.max(0, Math.min(100, Number(s.total))),
    grade: s.grade != null && s.grade !== '' ? String(s.grade) : '—',
    coverage: s.coverage == null ? null : Number(s.coverage),
    verdictLabel: String(v.label || (failed ? '未能检测' : '—')),
    verdictHeadline: String(v.headline || ''),
    verdictTone: tone,
    channel: chan,
    official,
    tokens,
    requests,
    findings,
    dims,
    seal: r.seal || null,
  };
}

// ── Canvas 绘制 ─────────────────────────────────────────────────────────────

const SCALE = 2;
const W = 1600;
const H = 1120;

const FONT_SANS = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", sans-serif';
const FONT_SERIF = '"Noto Serif SC", "Songti SC", "Noto Serif CJK SC", "SimSun", Georgia, serif';
const FONT_MONO = '"JetBrains Mono", "SF Mono", Consolas, Menlo, monospace';
const sans = (size, weight) => `${weight || 500} ${size}px ${FONT_SANS}`;
const serif = (size, weight) => `${weight || 600} ${size}px ${FONT_SERIF}`;
const mono = (size, weight) => `${weight || 500} ${size}px ${FONT_MONO}`;

const C = {
  ink: '#f7f2e8',
  ink2: '#d0c6b4',
  ink3: '#9b907e',
  gold: '#d9b36a',
  goldHi: '#f1d69a',
  goldLine: 'rgba(217, 179, 106, 0.34)',
  panel: 'rgba(255, 246, 230, 0.035)',
  panelLine: 'rgba(217, 179, 106, 0.28)',
  line: 'rgba(255, 244, 224, 0.10)',
  qrDark: '#0d0b08',
  white: '#ffffff',
};
const TONE_HEX = { ok: '#93d6ad', warn: '#edc57c', bad: '#f4a396', muted: '#b6ac9a', info: '#9dc0f0' };

/** #rrggbb → rgba()。Canvas 的颜色和 CSS 不共用变量，所以这里显式换算。 */
function hexA(hex, alpha) {
  const clean = String(hex || '#000000').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function roundRect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(Number(r) || 0, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

/** 单行文字超宽时截断并加省略号。 */
function fitText(ctx, text, maxWidth) {
  const s = String(text == null ? '' : text);
  if (maxWidth <= 0) return '';
  if (ctx.measureText(s).width <= maxWidth) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${s.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, Math.max(0, lo))}…`;
}

/** 按字符折行（中文没有空格可断，按宽度逐字折）。最多 maxLines 行，末尾加省略号。 */
function wrapText(ctx, text, maxWidth, maxLines = 2) {
  const s = String(text == null ? '' : text).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s) return [];
  const lines = [];
  let cur = '';
  for (const ch of s) {
    if (ctx.measureText(cur + ch).width <= maxWidth) {
      cur += ch;
    } else {
      lines.push(cur);
      cur = ch;
      if (lines.length >= maxLines) break;
    }
  }
  if (lines.length < maxLines) lines.push(cur);
  else if (cur) lines[lines.length - 1] = fitText(ctx, `${lines[lines.length - 1]}${cur}`, maxWidth);
  return lines.filter((l) => l !== '');
}

/** 带字距的单行文字（旧内核没有 ctx.letterSpacing，这里手动逐字排）。返回总宽度。 */
function spacedText(ctx, text, x, y, gap, align = 'left') {
  const chars = String(text == null ? '' : text).split('');
  let total = 0;
  for (const ch of chars) total += ctx.measureText(ch).width;
  total += gap * Math.max(0, chars.length - 1);
  let cur = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  const old = ctx.textAlign;
  ctx.textAlign = 'left';
  for (const ch of chars) {
    ctx.fillText(ch, cur, y);
    cur += ctx.measureText(ch).width + gap;
  }
  ctx.textAlign = old;
  return total;
}

/** 胶囊标签。alignRight 时 x 是右边缘；center 时 x 是中心。返回宽度。 */
function pill(ctx, x, y, text, opt = {}) {
  const h = opt.h || 28;
  const px = opt.px == null ? 12 : opt.px;
  const maxW = opt.maxWidth || 700;
  ctx.font = opt.font || sans(13, 600);
  const label = fitText(ctx, text, Math.max(20, maxW - px * 2));
  const w = Math.min(maxW, Math.ceil(ctx.measureText(label).width + px * 2));
  let left = x;
  if (opt.center) left = x - w / 2;
  else if (opt.alignRight) left = x - w;
  roundRect(ctx, left, y, w, h, h / 2);
  if (opt.bg) {
    ctx.fillStyle = opt.bg;
    ctx.fill();
  }
  if (opt.border) {
    ctx.strokeStyle = opt.border;
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  ctx.fillStyle = opt.fg || C.ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, left + px, y + h / 2 + 0.5);
  ctx.textBaseline = 'alphabetic';
  return w;
}

function star(ctx, cx, cy, outer, inner, points) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const rad = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function emblem(ctx, cx, cy, r) {
  ctx.save();
  const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  g.addColorStop(0, C.goldHi);
  g.addColorStop(1, '#b98f45');
  ctx.strokeStyle = g;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = hexA(C.gold, 0.32);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 6.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = g;
  star(ctx, cx, cy, r * 0.54, r * 0.16, 4);
  ctx.beginPath();
  ctx.arc(cx + r * 0.47, cy - r * 0.47, r * 0.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBackground(ctx, data) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#191510');
  g.addColorStop(0.48, '#12100c');
  g.addColorStop(1, '#0b0907');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  let glow = ctx.createRadialGradient(170, 40, 0, 170, 40, 780);
  glow.addColorStop(0, 'rgba(217, 179, 106, 0.17)');
  glow.addColorStop(1, 'rgba(217, 179, 106, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  glow = ctx.createRadialGradient(W - 100, H - 40, 0, W - 100, H - 40, 840);
  glow.addColorStop(0, 'rgba(186, 96, 48, 0.17)');
  glow.addColorStop(1, 'rgba(186, 96, 48, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 细网格：64 像素一格，很淡，只为让深色底不空
  ctx.strokeStyle = 'rgba(255, 244, 224, 0.026)';
  ctx.lineWidth = 1;
  for (let x = 64; x < W; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 64; y < H; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // 斜向防伪水印
  ctx.save();
  ctx.beginPath();
  ctx.rect(44, 44, W - 88, H - 88);
  ctx.clip();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(-0.36);
  ctx.fillStyle = 'rgba(217, 179, 106, 0.033)';
  ctx.font = mono(13, 700);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const wm = `MODEL AUDIT CERTIFICATE  ·  ${String(data.meta.issuer || 'RELAYLENS')}  ·  `;
  for (let yy = -640; yy <= 640; yy += 92) {
    for (let xx = -1200; xx <= 1200; xx += 640) ctx.fillText(wm, xx, yy);
  }
  ctx.restore();
}

function drawFrame(ctx) {
  ctx.strokeStyle = 'rgba(217, 179, 106, 0.72)';
  ctx.lineWidth = 1.8;
  ctx.strokeRect(28, 28, W - 56, H - 56);
  ctx.strokeStyle = C.goldLine;
  ctx.lineWidth = 1;
  ctx.strokeRect(42, 42, W - 84, H - 84);

  // 四角回纹
  const x = 42;
  const y = 42;
  const w = W - 84;
  const h = H - 84;
  const len = 26;
  ctx.strokeStyle = C.gold;
  ctx.lineWidth = 2.2;
  const corner = (cx, cy, sx, sy) => {
    ctx.beginPath();
    ctx.moveTo(cx + sx * len, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * len);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + sx * (len - 8), cy + sy * 8);
    ctx.lineTo(cx + sx * 8, cy + sy * 8);
    ctx.lineTo(cx + sx * 8, cy + sy * (len - 8));
    ctx.stroke();
  };
  corner(x, y, 1, 1);
  corner(x + w, y, -1, 1);
  corner(x, y + h, 1, -1);
  corner(x + w, y + h, -1, -1);
}

function drawDivider(ctx, y) {
  ctx.strokeStyle = C.goldLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(72, y);
  ctx.lineTo(W / 2 - 16, y);
  ctx.moveTo(W / 2 + 16, y);
  ctx.lineTo(W - 72, y);
  ctx.stroke();
  ctx.fillStyle = C.gold;
  ctx.beginPath();
  ctx.moveTo(W / 2, y - 6);
  ctx.lineTo(W / 2 + 6, y);
  ctx.lineTo(W / 2, y + 6);
  ctx.lineTo(W / 2 - 6, y);
  ctx.closePath();
  ctx.fill();
}

function drawMasthead(ctx, data) {
  emblem(ctx, 100, 104, 30);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.gold;
  ctx.font = sans(14, 700);
  ctx.fillText(fitText(ctx, data.meta.issuer || '星辰模型检测', 520), 148, 86);

  ctx.fillStyle = C.ink;
  ctx.font = serif(42, 700);
  ctx.fillText('模型鉴定证书', 146, 132);

  ctx.fillStyle = C.gold;
  ctx.font = mono(12.5, 700);
  spacedText(ctx, 'MODEL AUDIT CERTIFICATE', 148, 160, 2.2);

  // 右侧：证书编号 / 签发时间 / 签发方
  const rx = W - 72;
  ctx.textAlign = 'right';
  ctx.fillStyle = C.ink3;
  ctx.font = mono(10.5, 600);
  spacedText(ctx, 'CERTIFICATE NO.  ·  证书编号', rx, 80, 1.4, 'right');

  ctx.fillStyle = C.goldHi;
  ctx.font = mono(24, 700);
  ctx.fillText(fitText(ctx, data.meta.certNo, 430), rx, 112);

  ctx.fillStyle = C.ink2;
  ctx.font = sans(13, 500);
  ctx.fillText(`签发 / 检测时间 · ${data.meta.issuedAt}`, rx, 140);

  ctx.fillStyle = C.ink3;
  ctx.font = sans(12.5, 500);
  ctx.fillText(`签发方 · ${fitText(ctx, data.meta.issuer || '星辰模型检测', 240)}`, rx, 164);

  if (data.meta.signed) {
    ctx.fillStyle = C.gold;
    ctx.beginPath();
    ctx.arc(rx - 142, 178, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = C.ink2;
    ctx.font = sans(11.5, 600);
    ctx.fillText('HMAC-SHA256 已签章', rx, 182);
  } else {
    ctx.fillStyle = C.ink3;
    ctx.font = sans(11.5, 600);
    ctx.fillText('未附服务端签章（本地快照）', rx, 182);
  }

  drawDivider(ctx, 198);
}

function drawGauge(ctx, cx, cy, r, score, tone) {
  const start = (135 * Math.PI) / 180;
  const sweep = (270 * Math.PI) / 180;
  const v = Math.max(0, Math.min(100, Number(score) || 0));
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255, 246, 230, 0.12)';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(cx, cy, r, start, start + sweep);
  ctx.stroke();
  if (v > 0) {
    ctx.strokeStyle = tone;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.arc(cx, cy, r, start, start + sweep * (v / 100));
    ctx.stroke();
  }
  // 内圈细金线
  ctx.lineCap = 'butt';
  ctx.strokeStyle = hexA(C.gold, 0.3);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, r - 18, 0, Math.PI * 2);
  ctx.stroke();
}

function drawStamp(ctx, cx, cy, r, data) {
  const tone = TONE_HEX[data.verdictTone] || TONE_HEX.muted;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.14);
  ctx.strokeStyle = hexA(tone, 0.9);
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = hexA(tone, 0.5);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, r - 8, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = hexA(tone, 0.3);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(0, 0, r - 22, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = hexA(tone, 0.85);
  star(ctx, 0, -r + 32, 7, 2.4, 4);
  star(ctx, 0, r - 32, 7, 2.4, 4);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = tone;
  ctx.font = serif(30, 700);
  ctx.fillText(data.failed ? '未完成' : '已鉴定', 0, -15);
  ctx.font = mono(9.5, 700);
  ctx.fillStyle = hexA(tone, 0.92);
  spacedText(ctx, 'AUTHENTIC', 0, 15, 2.4, 'center');
  ctx.font = sans(11.5, 600);
  ctx.fillText('防伪签章', 0, 37);
  ctx.restore();

  // 印章下方的签章标识（不旋转）
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.ink3;
  ctx.font = mono(10, 600);
  const seal = data.seal || {};
  const sealLine = data.meta.signed ? `SEAL ${seal.keyId || '—'} · HMAC-SHA256` : 'SEAL · UNSIGNED';
  ctx.fillText(fitText(ctx, sealLine, 280), cx, cy + r + 26);
}

function drawHero(ctx, data) {
  const x = 64;
  const y = 214;
  const w = W - 128;
  const h = 326;
  roundRect(ctx, x, y, w, h, 16);
  ctx.fillStyle = C.panel;
  ctx.fill();
  ctx.strokeStyle = C.panelLine;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  // 顶部一道金色细高光
  const hl = ctx.createLinearGradient(x + 20, 0, x + w - 20, 0);
  hl.addColorStop(0, 'rgba(217, 179, 106, 0)');
  hl.addColorStop(0.5, 'rgba(241, 214, 154, 0.75)');
  hl.addColorStop(1, 'rgba(217, 179, 106, 0)');
  ctx.fillStyle = hl;
  ctx.fillRect(x + 20, y, w - 40, 1.4);

  const tone = TONE_HEX[data.verdictTone] || TONE_HEX.muted;

  // 左：得分环
  const gx = x + 148;
  const gy = y + 170;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.gold;
  ctx.font = mono(10.5, 700);
  spacedText(ctx, '综合得分 · SCORE', gx, y + 42, 1.4, 'center');
  drawGauge(ctx, gx, gy, 74, data.total == null ? 0 : data.total, tone);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = C.ink;
  ctx.font = mono(64, 600);
  ctx.fillText(data.total == null ? '—' : String(data.total), gx, gy - 7);
  ctx.fillStyle = C.ink3;
  ctx.font = mono(12, 500);
  ctx.fillText('/ 100', gx, gy + 38);
  ctx.textBaseline = 'alphabetic';
  pill(ctx, gx, gy + 64, `等级 ${data.grade}`, {
    center: true,
    font: sans(13, 700),
    fg: tone,
    bg: hexA(tone, 0.13),
    border: hexA(tone, 0.36),
    h: 28,
    px: 14,
    maxWidth: 180,
  });

  // 竖分隔线
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 288, y + 28);
  ctx.lineTo(x + 288, y + h - 28);
  ctx.stroke();

  // 中：模型、结论、Top 发现、渠道
  const mx = x + 324;
  const midW = 860;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = C.gold;
  ctx.font = mono(10.5, 700);
  spacedText(ctx, '目标模型 · TARGET MODEL', mx, y + 38, 1.2);
  ctx.fillStyle = C.ink;
  ctx.font = serif(32, 700);
  ctx.fillText(fitText(ctx, data.model, midW - 20), mx, y + 52);

  // 结论标签
  const vTop = y + 100;
  ctx.fillStyle = tone;
  ctx.beginPath();
  ctx.arc(mx + 13, vTop + 16, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#14110d';
  ctx.font = sans(15, 800);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const vi = { ok: '✓', warn: '!', bad: '✕', muted: '?', info: 'i' }[data.verdictTone] || '?';
  ctx.fillText(vi, mx + 13, vTop + 16.5);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = tone;
  ctx.font = serif(28, 700);
  ctx.fillText(fitText(ctx, data.verdictLabel, midW), mx + 38, vTop + 0);

  // 一句话结论
  ctx.fillStyle = C.ink2;
  ctx.font = sans(14.5, 500);
  ctx.fillText(fitText(ctx, data.verdictHeadline, midW), mx, y + 144);

  // 套餐 / 协议 / 实测消耗
  const bits = [`套餐 ${data.suiteLabel}`, `协议 ${data.protocol}`];
  if (data.tokens) bits.push(`实测 ${fmtNum(data.tokens)} token${data.requests ? ` · ${data.requests} 次请求` : ''}`);
  if (data.coverage != null) bits.push(`覆盖率 ${data.coverage}%`);
  ctx.fillStyle = C.ink3;
  ctx.font = sans(12, 500);
  ctx.fillText(fitText(ctx, bits.join('   ·   '), midW), mx, y + 170);

  // Top 发现
  let fy = y + 196;
  const list = data.findings;
  if (list.length) {
    for (const f of list) {
      const dot = f.tone === 'bad' ? TONE_HEX.bad : f.tone === 'warn' ? TONE_HEX.warn : f.tone === 'ok' ? TONE_HEX.ok : TONE_HEX.info;
      ctx.fillStyle = dot;
      ctx.beginPath();
      ctx.arc(mx + 5, fy + 9, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = C.ink;
      ctx.font = sans(13.5, 500);
      ctx.fillText(fitText(ctx, f.text, midW - 22), mx + 18, fy);
      fy += 24;
    }
  } else {
    ctx.fillStyle = C.ink3;
    ctx.font = sans(13.5, 500);
    ctx.fillText(data.failed ? '这次检测没有完成，未能取得可用于鉴定的结论。' : '本次检测没有需要特别说明的发现。', mx, fy);
  }

  // 渠道与官 Key 标记
  const ch = data.channel;
  const off = data.official;
  const chanTone = TONE_HEX[off.tone] || TONE_HEX.muted;
  let chanText = ch.missing ? '渠道  未鉴定 / 无法判定' : `渠道  ${ch.label}${off.tag && off.tag !== ch.label ? `  ·  ${off.tag}` : ''}`;
  if (!ch.missing && ch.channelMode) chanText += `  ·  ${channelModeLabel(ch.channelMode)}`;
  if (!ch.missing && ch.serviceTier) chanText += `  ·  档位 ${ch.serviceTier}`;
  pill(ctx, mx, y + 282, chanText, {
    font: sans(13, 600),
    fg: chanTone,
    bg: hexA(chanTone, 0.12),
    border: hexA(chanTone, 0.36),
    h: 28,
    px: 14,
    maxWidth: midW,
  });

  // 右：印章
  drawStamp(ctx, x + w - 150, y + 164, 84, data);
}

function drawDims(ctx, data) {
  const y = 572;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.ink;
  ctx.font = sans(16, 700);
  ctx.fillText('维度得分', 72, y);
  ctx.fillStyle = C.gold;
  ctx.font = mono(10.5, 700);
  spacedText(ctx, 'DIMENSION SCORES', 152, y, 1.3);

  ctx.textAlign = 'right';
  ctx.fillStyle = C.ink3;
  ctx.font = sans(12, 500);
  ctx.fillText(data.dims.length ? `共 ${data.dims.length} 个维度` : data.failed ? '检测未完成' : '本报告不计算维度得分', W - 72, y);

  if (!data.dims.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = C.ink3;
    ctx.font = sans(13, 500);
    ctx.fillText(
      data.failed ? '检测未完成，没有维度得分。' : '绘图对比报告只比较画作精细度，不计算综合得分与维度得分。',
      72,
      y + 40,
    );
    return;
  }

  const colW = (W - 144 - 56) / 2;
  const rows = Math.ceil(data.dims.length / 2);
  const rowH = 30;
  const startY = y + 22;
  for (let i = 0; i < data.dims.length; i++) {
    const d = data.dims[i];
    const col = i < rows ? 0 : 1;
    const row = i < rows ? i : i - rows;
    const ix = 72 + col * (colW + 56);
    const iy = startY + row * rowH;
    const st = toneOfScore(d.score);
    const tone = TONE_HEX[st] || TONE_HEX.muted;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = C.ink2;
    ctx.font = sans(13.5, 500);
    ctx.fillText(fitText(ctx, d.title, colW - 86), ix, iy + 13);

    ctx.textAlign = 'right';
    if (d.score == null) {
      ctx.fillStyle = C.ink3;
      ctx.font = sans(12, 600);
      ctx.fillText('不计分', ix + colW, iy + 13);
    } else {
      ctx.fillStyle = tone;
      ctx.font = mono(13, 700);
      const tail = '/100';
      ctx.font = mono(10, 500);
      const tw = ctx.measureText(tail).width;
      ctx.fillStyle = C.ink3;
      ctx.fillText(tail, ix + colW, iy + 13);
      ctx.fillStyle = tone;
      ctx.font = mono(13, 700);
      ctx.fillText(String(d.score), ix + colW - tw - 3, iy + 13);
    }

    // 细条：轨道 + 填充
    const barY = iy + 19;
    roundRect(ctx, ix, barY, colW, 5, 2.5);
    ctx.fillStyle = 'rgba(255, 246, 230, 0.09)';
    ctx.fill();
    if (d.score != null && d.score > 0) {
      roundRect(ctx, ix, barY, Math.max(3, (colW * d.score) / 100), 5, 2.5);
      ctx.fillStyle = tone;
      ctx.fill();
    }
  }
}

function drawShield(ctx, x, y, s) {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = C.gold;
  ctx.lineWidth = 1.9;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(s / 2, 1);
  ctx.lineTo(s - 1, 4.2);
  ctx.lineTo(s - 1, s * 0.55);
  ctx.quadraticCurveTo(s - 1, s - 3, s / 2, s - 1);
  ctx.quadraticCurveTo(1, s - 3, 1, s * 0.55);
  ctx.lineTo(1, 4.2);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(s * 0.3, s * 0.5);
  ctx.lineTo(s * 0.45, s * 0.66);
  ctx.lineTo(s * 0.72, s * 0.36);
  ctx.stroke();
  ctx.restore();
}

/** 把二维码矩阵画进 Canvas（白底由调用方先铺好）。返回是否绘制成功。 */
function drawQR(ctx, text, x, y, size, dark) {
  let m = null;
  try {
    m = qrMatrix(text);
  } catch (e) {
    m = null;
  }
  if (!m || !m.length) return false;
  const n = m.length;
  const quiet = 4;
  const total = n + quiet * 2;
  const cell = size / total;
  ctx.fillStyle = dark || C.qrDark;
  for (let r = 0; r < n; r++) {
    const row = m[r];
    for (let c = 0; c < n; c++) {
      if (!row[c]) continue;
      const x0 = Math.round(x + (c + quiet) * cell);
      const y0 = Math.round(y + (r + quiet) * cell);
      const x1 = Math.round(x + (c + quiet + 1) * cell);
      const y1 = Math.round(y + (r + quiet + 1) * cell);
      ctx.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    }
  }
  return true;
}

function drawProvenance(ctx, data, o) {
  const x = 64;
  const y = 762;
  const w = W - 128;
  const h = 284;
  roundRect(ctx, x, y, w, h, 16);
  ctx.fillStyle = C.panel;
  ctx.fill();
  ctx.strokeStyle = C.panelLine;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  const lx = x + 32;
  drawShield(ctx, lx, y + 26, 22);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.ink;
  ctx.font = sans(17, 700);
  ctx.fillText('验真与防伪', lx + 34, y + 44);
  ctx.fillStyle = C.gold;
  ctx.font = mono(10, 700);
  spacedText(ctx, 'VERIFY & PROVENANCE', lx + 34 + 96, y + 43, 1.2);

  const qrBox = 204;
  const qrBoxX = x + w - qrBox - 24;
  const qrBoxY = y + 26;
  const rx = qrBoxX - 26;
  const labelW = 84;
  const vx = lx + labelW;
  const vw = rx - vx;

  const rows = [
    { k: '证书编号', v: data.meta.certNo, mono: true },
    {
      k: '防伪签章',
      v: data.meta.signed ? `${(data.seal && data.seal.alg) || 'HMAC-SHA256'} · ${data.seal && data.seal.keyId ? `${data.seal.keyId} · ` : ''}${data.meta.sig}` : '未附服务端签章（本地快照）',
      mono: Boolean(data.meta.signed),
    },
    { k: '签发方', v: data.meta.issuer || '星辰模型检测', mono: false },
    { k: '检测时间', v: data.meta.issuedAt, mono: false },
  ];

  let ty = y + 82;
  for (const row of rows) {
    ctx.fillStyle = C.ink3;
    ctx.font = sans(11.5, 600);
    ctx.textAlign = 'left';
    ctx.fillText(row.k, lx, ty + 13);
    ctx.fillStyle = row.mono ? C.ink : C.ink2;
    ctx.font = row.mono ? mono(12, 500) : sans(12.5, 500);
    ctx.fillText(fitText(ctx, row.v, vw), vx, ty + 13);
    ty += 27;
  }

  // 验真链接（最多两行）
  ctx.fillStyle = C.ink3;
  ctx.font = sans(11.5, 600);
  ctx.textAlign = 'left';
  ctx.fillText('验真链接', lx, ty + 13);
  ctx.fillStyle = C.ink;
  ctx.font = mono(11.5, 500);
  const urlLines = wrapText(ctx, data.meta.verifyUrl, vw, 2);
  let uy = ty;
  for (const ln of urlLines) {
    ctx.fillText(ln, vx, uy + 13);
    uy += 18;
  }

  // 扫码说明
  ctx.fillStyle = C.ink2;
  ctx.font = sans(12, 500);
  ctx.fillText(
    fitText(ctx, '扫码或打开验真链接，可核对报告签名、证书编号与分数是否被改过。', vw),
    lx,
    y + h - 24,
  );

  // 右：白底二维码卡片
  roundRect(ctx, qrBoxX, qrBoxY, qrBox, qrBox, 12);
  ctx.fillStyle = C.white;
  ctx.fill();
  ctx.strokeStyle = C.panelLine;
  ctx.lineWidth = 1;
  ctx.stroke();

  const qrSize = 172;
  const qrPad = Math.floor((qrBox - qrSize) / 2);
  const qrX = qrBoxX + qrPad;
  const qrY = qrBoxY + qrPad;
  let drawn = drawQR(ctx, data.meta.verifyUrl, qrX, qrY, qrSize, C.qrDark);
  if (!drawn) {
    // 链接太长放不进二维码时，去掉签名参数再试一次；还不行就留文字说明
    const shorter = String(data.meta.verifyUrl || '').replace(/&sig=[^&]*/g, '');
    if (shorter && shorter !== data.meta.verifyUrl) drawn = drawQR(ctx, shorter, qrX, qrY, qrSize, C.qrDark);
  }
  if (!drawn) {
    ctx.fillStyle = C.qrDark;
    ctx.textAlign = 'center';
    ctx.font = sans(13, 600);
    ctx.fillText('验真链接过长', qrBoxX + qrBox / 2, qrBoxY + 82);
    ctx.font = sans(12, 500);
    ctx.fillText('请手动打开下方链接', qrBoxX + qrBox / 2, qrBoxY + 104);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.ink2;
  ctx.font = sans(12, 600);
  ctx.fillText('扫码验真', qrBoxX + qrBox / 2, qrBoxY + qrBox + 22);
  ctx.fillStyle = C.ink3;
  ctx.font = mono(9.5, 600);
  spacedText(ctx, 'SCAN TO VERIFY', qrBoxX + qrBox / 2, qrBoxY + qrBox + 38, 1.4, 'center');
}

function drawFooter(ctx, data) {
  const y = 1076;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.ink3;
  ctx.font = sans(11.5, 500);
  ctx.fillText(
    fitText(ctx, `本证书由 ${data.meta.issuer || '星辰模型检测'} 依据检测报告自动签发 · 证书编号 ${data.meta.certNo}`, 930),
    72,
    y,
  );
  ctx.textAlign = 'right';
  ctx.fillStyle = C.ink3;
  ctx.font = mono(10.5, 500);
  ctx.fillText(fitText(ctx, `REPORT ${data.reportId || 'LOCAL'}  ·  ${data.meta.issuedAt}`, 430), W - 72, y);
}

/**
 * 画出证书并返回 canvas（逻辑尺寸 1600×1120，实际 3200×2240）。
 * @param {object} report
 * @param {{siteName?: string, siteUrl?: string|null, cert?: object|null}} [o]
 * @returns {HTMLCanvasElement}
 */
export function renderCertificateCanvas(report, o = {}) {
  if (typeof document === 'undefined') throw new Error('证书只能在浏览器里绘制。');
  const opts = { ...o };
  // 二维码必须是能扫的绝对地址：没有站点地址时用当前页面的 origin + 目录兜底
  const data = certificateData(report, opts);
  if (!/^https?:\/\//i.test(data.meta.verifyUrl || '') && typeof location !== 'undefined' && location.origin) {
    const base = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`;
    data.meta.verifyUrl = joinSite(base, data.meta.verifyHash || data.meta.verifyUrl);
  }

  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  canvas.className = 'cert-canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute(
    'aria-label',
    `模型鉴定证书：${data.model}，综合得分 ${data.total == null ? '无' : data.total}，等级 ${data.grade}，结论 ${data.verdictLabel}，证书编号 ${data.meta.certNo}`,
  );
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D，无法生成证书图片。');
  ctx.scale(SCALE, SCALE);

  drawBackground(ctx, data);
  drawFrame(ctx);
  drawMasthead(ctx, data);
  drawHero(ctx, data);
  drawDims(ctx, data);
  drawProvenance(ctx, data, opts);
  drawFooter(ctx, data);
  return canvas;
}

/** canvas → PNG Blob（旧内核没有 toBlob 时退回 toDataURL）。 */
export function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('证书图片编码失败，请重试。'));
      }, 'image/png');
      return;
    }
    try {
      const url = canvas.toDataURL('image/png');
      const bin = atob(String(url).split(',')[1] || '');
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      resolve(new Blob([buf], { type: 'image/png' }));
    } catch (e) {
      reject(new Error('证书图片编码失败，请重试。'));
    }
  });
}

/** 证书文件名：relaylens-cert-<模型>-<证书编号>.png。 */
export function certificateFileName(report, o = {}) {
  const meta = certMeta(report, o);
  const model = String((report && report.target && report.target.model) || 'model').toLowerCase();
  const slug = model.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'model';
  const no = String(meta.certNo || 'cert').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'cert';
  return `relaylens-cert-${slug}-${no}.png`;
}

/** 把 canvas 存成 PNG 下载。 */
export async function downloadCanvasPng(canvas, name) {
  const blob = await canvasToBlob(canvas);
  const url = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : '';
  const a = document.createElement('a');
  if (url) a.href = url;
  else a.href = canvas.toDataURL('image/png');
  a.download = name || 'relaylens-cert.png';
  a.className = 'offscreen';
  document.body.append(a);
  a.click();
  a.remove();
  if (url) {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (e) {
        /* 释放失败不影响下载 */
      }
    }, 30000);
  }
  return a.download;
}

/** 一步生成并下载证书 PNG。返回文件名。 */
export async function downloadCertificate(report, o = {}) {
  const canvas = renderCertificateCanvas(report, o);
  const name = certificateFileName(report, o);
  return downloadCanvasPng(canvas, name);
}
