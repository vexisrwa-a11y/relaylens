// 给"不是检测者本人"看的报告：去掉能认出被测网关的信息。
//
// 接口地址、域名、IP 和证书主体只有发起检测的浏览器（持有所有者令牌）看得到。别人打开报告链接、
// 从全站报告点进来、下载导出文件，拿到的都是这里处理过的副本：这些字段清空，正文里（证据、报错原文）
// 出现的域名和 IP 换成"[已隐藏]"。副本重新封印 —— 拿它去验真照样能通过。
import { sealReport } from './engine/seal.mjs';
import { isOfficialHost } from './public-feed.mjs';

/** 报告里被隐藏的地址显示成这句话。 */
export const HIDDEN = '仅检测者可见';
/** 正文里被换掉的域名、IP。 */
export const MASK = '[已隐藏]';
// 两段式的公共后缀：api.foo.com.cn 的站点名是 foo.com.cn，而不是 com.cn
const TWO_LEVEL = /\.(com|net|org|gov|edu|co|ac|ne|or)\.[a-z]{2}$/;
// 安全检测项的明细里会出现地址的几栏
const KV_HIDE = ['地址', '远端地址', '证书主体'];
// 不往里看的部分：测试图片和模型的画作（二进制数据），以及封印本身（最后重新生成）
const SKIP = new Set(['media', 'seal']);
// 证书和地址对不上时，报错原文会列出证书上的全部名字（"cert's altnames: DNS:a.com, DNS:b.net"）：可能是同一家的其他站
const ALTNAMES = /\b(DNS|IP Address):[^\s,;'"]+/g;
// 接口地址的路径里像账号或令牌的一段（够长、带数字，比如 /t/<令牌>/v1）
const TOKENISH = /^(?=.*\d)[a-z0-9._~%-]{12,}$/i;

/** 一个主机（可能带端口）在正文里可能出现的写法：带端口、不带端口、去掉子域名之后的站点名。 */
export function hostNeedles(host) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!h) return [];
  const out = new Set([h]);
  const v6 = /^\[([0-9a-f:.]+)\](:\d{1,5})?$/.exec(h);
  // 结尾带点的完整域名（api.relay.com.）和不带点的是同一个站
  const name = v6 ? v6[1] : h.replace(/:\d{1,5}$/, '').replace(/\.$/, '');
  out.add(name);
  if (!v6 && /[a-z]/.test(name) && name.includes('.')) {
    const labels = name.split('.');
    const keep = TWO_LEVEL.test(name) ? 3 : 2;
    if (labels.length > keep) out.add(labels.slice(-keep).join('.'));
  }
  return [...out].filter((s) => s.length >= 3);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 返回一个函数：把字符串里出现的这些写法换成 MASK。只在边界上换 —— 前面不能紧挨着字母、数字、连字符；
 * 后面不能紧挨着字母、数字、连字符或"点 + 字母数字"。所以 openai.com 里的 ai.com、1.2.3.45 里的 1.2.3.4 都不会被换。
 * 证书报错里列出的证书名字（DNS:…）不管是什么都换掉。
 */
export function maskerOf(needles) {
  const list = [...new Set(needles.filter(Boolean).map((s) => String(s).toLowerCase()))].sort((a, b) => b.length - a.length);
  const re = list.length ? new RegExp(`(^|[^a-z0-9-])(?:${list.map(escapeRe).join('|')})(?![a-z0-9-]|\\.[a-z0-9])`, 'gi') : null;
  return (s) => (s ? (re ? s.replace(re, (_, pre) => `${pre}${MASK}`) : s).replace(ALTNAMES, `$1:${MASK}`) : s);
}

/** 深拷贝的同时把每个字符串过一遍 fn（SKIP 里的键原样引用，不拷贝）。 */
function walk(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => walk(x, fn));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = SKIP.has(k) ? x : walk(x, fn);
    return out;
  }
  return v;
}

/** 这份报告里能认出被测网关的全部写法（目标的域名和 IP；对照组不是官方接口时，它的也算）。 */
function needlesOf(report) {
  const list = hostNeedles(report.target?.host);
  try {
    const u = new URL(report.target?.baseUrl);
    list.push(...hostNeedles(u.host));
    // 路径里可能带着账号或令牌：域名连同路径整段换掉，不留下半截；像令牌的那一段单独出现时也换（模型名除外）
    const p = u.pathname.replace(/\/+$/, '');
    if (p) list.push(`${u.host}${p}`);
    const model = String(report.target?.model ?? '').toLowerCase();
    for (const seg of p.split('/')) if (TOKENISH.test(seg) && seg.toLowerCase() !== model) list.push(seg);
  } catch {
    /* 地址不完整：上面按 host 已经取过 */
  }
  const remote = report.gateway?.remote?.address;
  if (remote) list.push(String(remote).replace(/^::ffff:/i, ''));
  const control = report.control?.host;
  if (control && !isOfficialHost(control)) list.push(...hostNeedles(control));
  return list;
}

/**
 * 隐藏地址后的副本（原报告不动）。演示报告检测的是本站内置的模拟中转站，没有要隐藏的，原样返回。
 * @param {object} report
 * @param {Buffer|null} sealKey 有的话给副本重新封印
 */
export function redactReport(report, sealKey = null) {
  if (!report || report.demo) return report;
  const r = walk(report, maskerOf(needlesOf(report)));
  r.redacted = true;
  r.target = { ...r.target, baseUrl: '', host: '' };
  if (r.control) r.control = { ...r.control, host: report.control.host && isOfficialHost(report.control.host) ? report.control.host : '' };
  if (r.gateway) r.gateway = { ...r.gateway, remote: null, tls: r.gateway.tls ? { ...r.gateway.tls, subject: null } : r.gateway.tls ?? null };
  for (const p of r.probes ?? []) {
    if (!p || !p.kv) continue;
    for (const k of KV_HIDE) if (k in p.kv) p.kv[k] = HIDDEN;
  }
  r.seal = sealKey ? sealReport(r, sealKey) : null;
  return r;
}

/** 字符串里出现的这些主机写法一律换掉（给检测进度这类零散的文字用）。 */
export function maskHosts(value, hosts) {
  const mask = maskerOf(hosts.flatMap(hostNeedles));
  return walk(value, mask);
}
