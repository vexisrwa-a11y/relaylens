// 极简 HTTP 工具：JSON 读写、客户端 IP、安全响应头、静态文件。
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

/** 可以直接回给客户端的错误。 */
export class Problem extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const IP_RE = /^[0-9a-fA-F:.]{3,45}$/;

/**
 * 客户端 IP。只有配置了 trustProxy 才读代理头（否则任何人都能伪造这些头绕过限流）。
 *   'proxy'      信任反代写入的 X-Real-IP，其次是 X-Forwarded-For 的最后一段（都是反代自己看到的对端）
 *   'cloudflare' 额外优先信任 CF-Connecting-IP —— 只有源站只接受 Cloudflare 回源时才能用，
 *                否则别人直连源站就能伪造这个头。用项目自带的 nginx 配置时不需要它：
 *                nginx 那边已经核对过对端是不是 Cloudflare，再把真实 IP 写进 X-Real-IP。
 */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const cands = [trustProxy === 'cloudflare' ? req.headers['cf-connecting-ip'] : null, req.headers['x-real-ip'], String(req.headers['x-forwarded-for'] ?? '').split(',').pop()];
    for (const c of cands) {
      const v = String(c ?? '').trim();
      if (v && IP_RE.test(v) && net.isIP(v)) return v;
    }
  }
  return (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
}

/**
 * 限流用的键。IPv4 原样；IPv6 取 /64 前缀——一个宽带或手机用户拿到的是整段 /64，
 * 按单个地址限流的话换一个后缀就绕过去了。IPv4 映射地址（::ffff:a.b.c.d）还原成 IPv4。
 */
export function ipKey(ip) {
  const addr = String(ip ?? '').split('%')[0];
  if (!net.isIPv6(addr)) return addr;
  const expand = (part) =>
    (part ? part.split(':') : []).flatMap((g) => {
      if (!g.includes('.')) return [Number.parseInt(g, 16)];
      const [a, b, c, d] = g.split('.').map(Number);
      return [(a << 8) | b, (c << 8) | d];
    });
  const [head, tail] = addr.split('::');
  const h = expand(head);
  const t = expand(tail);
  const g = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill(0), ...t];
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      return reject(new Problem(413, '请求体太大'));
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Problem(413, '请求体太大'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => reject(new Problem(400, '读取请求失败')));
  });
}

export async function readJson(req, limit = 64 * 1024) {
  const type = String(req.headers['content-type'] ?? '');
  // 只收 JSON：浏览器的"简单请求"（表单、text/plain）发不出这个类型，顺带挡掉跨站伪造
  if (!/^application\/json\b/i.test(type)) throw new Problem(415, '请求体必须是 application/json');
  const buf = await readBody(req, limit);
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v;
  } catch {
    throw new Problem(400, '请求体不是合法的 JSON 对象');
  }
}

const CSP = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "connect-src 'self'", "font-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');

export function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
}

/**
 * 动态内容一律不缓存，也不许 CDN 改写（no-transform）。
 * 后一条不是摆设：站点挂在 Cloudflare 之类的 CDN 后面时，它会改写没有这个标记的 HTML ——
 * 把正文里形似邮箱的文字换成"[email protected]"、往页面里塞自己的脚本。导出的报告是给人离线看的证据，一个字都不能被改。
 */
export const NO_STORE = 'no-store, no-transform';

export function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': NO_STORE, 'Content-Length': Buffer.byteLength(text), ...headers });
  res.end(text);
}

export function sendText(res, status, text, type = 'text/plain; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': NO_STORE, 'Content-Length': Buffer.byteLength(text), ...headers });
  res.end(text);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** 静态文件。只认 webDir 之内、扩展名在白名单里的文件。返回 false 表示没有这个文件。 */
/**
 * 前端资源的内容指纹：web/assets 下全部文件（按文件名排序）的名字和内容一起算 SHA-256，取前 12 位。
 * 页面引用样式和脚本时把它放进路径（assets/v<指纹>/app.mjs）：任何一个文件改了，地址就跟着变，
 * 所以浏览器和 CDN 可以放心长期缓存，部署后也不会出现"新页面配旧样式"。
 * 模块之间只用相对地址互相引用，整组模块自然落在同一个指纹目录下。
 */
export function assetFingerprint(dir) {
  const hash = createHash('sha256');
  for (const name of readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    if (!statSync(file).isFile()) continue;
    hash.update(name).update('\0').update(readFileSync(file)).update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/** 带指纹的资源地址可以长期缓存：内容一变地址就变。 */
export const IMMUTABLE = 'public, max-age=31536000, immutable, no-transform';

/** cache：缓存策略，默认每次都要向服务器确认（no-cache）；no-transform 不许 CDN 改写内容（自动注入脚本、压缩重排之类会撞上 CSP）。 */
export async function serveStatic(req, res, webDir, pathname, cache = 'no-cache, no-transform') {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (rel.includes('\0') || rel.includes('\\')) return false;
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(webDir, `.${rel}`);
  if (file !== webDir && !file.startsWith(webDir + path.sep)) return false;
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type) return false;
  let st;
  try {
    st = await stat(file);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = { 'Content-Type': type, ETag: etag, 'Cache-Control': cache };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') res.end();
  else createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}
