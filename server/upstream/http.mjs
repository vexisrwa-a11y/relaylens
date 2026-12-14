// 底层 HTTP 客户端。直接基于 node:http/https 而不是 fetch，原因有三：
//   1. 取证需要原始信息：分块到达时间、原始响应头、TLS 证书、远端地址；
//   2. SSRF 防护要在"DNS 解析之后、建立连接之前"校验 IP，并把连接钉在已校验的地址上；
//   3. 流被中途掐断时，要保留已经收到的部分数据作为证据，而不是只得到一个异常。
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import zlib from 'node:zlib';

export class HttpError extends Error {
  /**
   * @param {'dns'|'connect'|'tls'|'timeout'|'reset'|'blocked'|'too_large'|'aborted'|'protocol'|'invalid_url'} kind
   */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'HttpError';
    this.kind = kind;
    Object.assign(this, extra);
  }
}

// ── SSRF 防护 ────────────────────────────────────────────────────────────────

const blockList = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  blockList.addSubnet(addr, prefix, 'ipv4');
}
for (const [addr, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
]) {
  blockList.addSubnet(addr, prefix, 'ipv6');
}

// 本机网卡上的地址（包括公网 IP）也要拦：从本机连自己的公网 IP 不经过外部防火墙，
// 等于让访客绕过安全组去碰这台机器上只对内开放的服务。
for (const list of Object.values(os.networkInterfaces())) {
  for (const a of list ?? []) {
    try {
      blockList.addAddress(a.address.split('%')[0], a.family === 'IPv6' || a.family === 6 ? 'ipv6' : 'ipv4');
    } catch {
      /* 带作用域的链路本地地址等：已被上面的网段覆盖 */
    }
  }
}

/** 是否为内网 / 回环 / 链路本地 / 保留地址（含云厂商元数据地址 169.254.169.254），或本机自己的地址。 */
export function isPrivateAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) return blockList.check(ip, 'ipv4');
  if (family === 6) {
    // IPv4 映射地址（::ffff:a.b.c.d）按内嵌的 IPv4 判断
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return blockList.check(mapped[1], 'ipv4');
    return blockList.check(ip, 'ipv6');
  }
  return true; // 不是合法 IP → 一律按不可信处理
}

function guardedLookup(allowPrivate) {
  return (hostname, options, callback) => {
    const opts = typeof options === 'object' && options ? options : {};
    dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }];
      if (!allowPrivate) {
        const bad = list.find((a) => isPrivateAddress(a.address));
        if (bad) {
          const e = new Error(`目标主机解析到内网/保留/本机地址 ${bad.address}，已拦截`);
          e.code = 'EBLOCKED';
          return callback(e);
        }
      }
      if (opts.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

/**
 * 校验并规范化一个上游 URL。只允许 http/https；默认拒绝直连内网 IP。
 * （域名的 IP 校验在连接时由 guardedLookup 完成，防 DNS 重绑定。）
 */
export function assertSafeUrl(raw, { allowPrivate = false } = {}) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError('invalid_url', `不是合法的 URL：${String(raw).slice(0, 200)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new HttpError('invalid_url', `只支持 http/https，收到 ${u.protocol}`);
  }
  if (u.username || u.password) throw new HttpError('invalid_url', 'URL 中不允许携带用户名/密码');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    if (net.isIP(host) && isPrivateAddress(host)) {
      throw new HttpError('blocked', `目标地址 ${host} 是内网/保留/本机地址，已拦截`);
    }
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
      throw new HttpError('blocked', `目标主机 ${host} 指向本机/内网，已拦截`);
    }
  }
  return u;
}

// ── 请求 ─────────────────────────────────────────────────────────────────────

function classifyError(err) {
  const code = err?.code ?? '';
  if (code === 'EBLOCKED') return new HttpError('blocked', err.message, { code });
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_FAIL') {
    return new HttpError('dns', `域名解析失败（${code}）`, { code });
  }
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ETIMEDOUT') {
    return new HttpError('connect', `无法连接上游（${code}）`, { code });
  }
  if (
    /^(CERT_|DEPTH_ZERO_|UNABLE_TO_|SELF_SIGNED_|ERR_TLS_|ERR_SSL_)/.test(code) ||
    code === 'EPROTO' ||
    /certificate|self.signed|SSL|TLS/i.test(err?.message ?? '')
  ) {
    return new HttpError('tls', `TLS/证书错误：${err.message}`, { code });
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE' || /socket hang up|aborted/i.test(err?.message ?? '')) {
    return new HttpError('reset', `连接被对端重置（${code || err.message}）`, { code });
  }
  if (code === 'HPE_INVALID_CONSTANT' || /^HPE_/.test(code)) {
    return new HttpError('protocol', `上游返回了非法的 HTTP 报文（${code}）`, { code });
  }
  return new HttpError('connect', err?.message || String(err), { code });
}

/**
 * 发起一次请求。
 *
 * 成功拿到响应头之后一律 resolve —— 哪怕随后流被掐断（此时 interrupted=true 并带上 error），
 * 因为"流中途断开"本身就是需要进报告的证据。只有连响应头都没拿到才 reject(HttpError)。
 *
 * @param {object} o
 * @param {string|URL} o.url
 * @param {string} [o.method='POST']
 * @param {Record<string,string>} [o.headers]
 * @param {string|Buffer|null} [o.body]
 * @param {number} [o.timeoutMs=120000] 总时限
 * @param {number} [o.idleTimeoutMs] 两次数据到达之间的最长静默时间
 * @param {AbortSignal} [o.signal]
 * @param {http.Agent} [o.agent]
 * @param {boolean} [o.allowPrivate=false]
 * @param {boolean} [o.insecureTLS=false]
 * @param {(chunk: Buffer, tMs: number) => void} [o.onData] 解压后的数据块回调
 * @param {number} [o.maxBytes=16MiB]
 */
export function request(o) {
  const {
    method = 'POST',
    headers = {},
    body = null,
    timeoutMs = 120000,
    idleTimeoutMs = 0,
    signal,
    agent,
    allowPrivate = false,
    insecureTLS = false,
    onData,
    maxBytes = 16 * 1024 * 1024,
  } = o;

  return new Promise((resolve, reject) => {
    let url;
    try {
      url = assertSafeUrl(o.url, { allowPrivate });
    } catch (e) {
      return reject(e);
    }
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');

    const reqHeaders = { ...headers };
    if (payload && reqHeaders['content-length'] == null) reqHeaders['content-length'] = String(payload.length);

    const t0 = performance.now();
    const timing = { dnsMs: null, connectMs: null, tlsMs: null, ttfbMs: null, firstDataMs: null, totalMs: null };
    const chunks = [];
    const chunkLog = []; // [tMs, bytes] 每个网络数据块（解压后）的到达时刻
    let received = 0;
    let settled = false;
    let res = null;
    let totalTimer = null;
    let idleTimer = null;
    let remote = null;
    let tlsInfo = null;
    let reusedSocket = false;

    const cleanup = () => {
      clearTimeout(totalTimer);
      clearTimeout(idleTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const finish = (interruptError = null) => {
      if (settled) return;
      settled = true;
      cleanup();
      timing.totalMs = performance.now() - t0;
      if (!res) {
        return reject(interruptError ?? new HttpError('reset', '连接在收到响应头之前关闭'));
      }
      const outHeaders = {};
      for (const [k, v] of Object.entries(res.headers)) outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      resolve({
        status: res.statusCode,
        statusText: res.statusMessage ?? '',
        httpVersion: res.httpVersion,
        headers: outHeaders,
        rawHeaders: res.rawHeaders.slice(),
        body: Buffer.concat(chunks),
        timing,
        chunkLog,
        remote,
        tls: tlsInfo,
        reusedSocket,
        interrupted: Boolean(interruptError),
        error: interruptError,
        url: url.toString(),
      });
    };

    const fail = (err) => {
      const e = err instanceof HttpError ? err : classifyError(err);
      if (res) finish(e);
      else {
        if (settled) return;
        settled = true;
        cleanup();
        timing.totalMs = performance.now() - t0;
        e.timing = timing;
        reject(e);
      }
      req.destroy();
    };

    function onAbort() {
      fail(new HttpError('aborted', '请求已取消'));
    }

    const armIdle = () => {
      if (!idleTimeoutMs) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(new HttpError('timeout', `流静默超过 ${Math.round(idleTimeoutMs / 1000)} 秒`, { phase: 'idle' })), idleTimeoutMs);
    };

    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
        agent,
        lookup: guardedLookup(allowPrivate),
        rejectUnauthorized: !insecureTLS,
        servername: net.isIP(url.hostname) ? undefined : url.hostname,
      },
      (response) => {
        res = response;
        timing.ttfbMs = performance.now() - t0;
        armIdle();

        let stream = response;
        const enc = String(response.headers['content-encoding'] ?? '').toLowerCase();
        if (enc === 'gzip' || enc === 'x-gzip') stream = response.pipe(zlib.createGunzip());
        else if (enc === 'deflate') stream = response.pipe(zlib.createInflate());
        else if (enc === 'br') stream = response.pipe(zlib.createBrotliDecompress());

        stream.on('data', (chunk) => {
          const t = performance.now() - t0;
          if (timing.firstDataMs == null) timing.firstDataMs = t;
          received += chunk.length;
          if (received > maxBytes) {
            return fail(new HttpError('too_large', `响应体超过 ${Math.round(maxBytes / 1048576)} MiB 上限`));
          }
          chunks.push(chunk);
          chunkLog.push([Math.round(t * 10) / 10, chunk.length]);
          armIdle();
          if (onData) {
            try {
              onData(chunk, t);
            } catch (e) {
              fail(new HttpError('protocol', `处理数据块时出错：${e.message}`));
            }
          }
        });
        stream.on('end', () => finish(null));
        stream.on('error', (e) => fail(e));
        response.on('aborted', () => fail(new HttpError('reset', '响应在传输中被对端中断')));
        response.on('error', (e) => fail(e));
      },
    );

    req.on('socket', (socket) => {
      reusedSocket = Boolean(req.reusedSocket);
      const grab = () => {
        remote = { address: socket.remoteAddress ?? null, port: socket.remotePort ?? null, family: socket.remoteFamily ?? null };
        if (isHttps && typeof socket.getPeerCertificate === 'function') {
          try {
            const cert = socket.getPeerCertificate();
            tlsInfo = {
              protocol: socket.getProtocol?.() ?? null,
              alpn: socket.alpnProtocol || null,
              authorized: socket.authorized,
              authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
              subject: cert?.subject?.CN ?? null,
              issuer: cert?.issuer?.O ?? cert?.issuer?.CN ?? null,
              validFrom: cert?.valid_from ?? null,
              validTo: cert?.valid_to ?? null,
            };
          } catch {
            tlsInfo = null;
          }
        }
      };
      if (reusedSocket) {
        grab();
        return;
      }
      socket.once('lookup', () => {
        timing.dnsMs = performance.now() - t0;
      });
      socket.once('connect', () => {
        timing.connectMs = performance.now() - t0;
        if (!isHttps) grab();
      });
      socket.once('secureConnect', () => {
        timing.tlsMs = performance.now() - t0;
        grab();
      });
    });

    req.on('error', (e) => fail(e));

    totalTimer = setTimeout(() => {
      fail(new HttpError('timeout', `请求超过 ${Math.round(timeoutMs / 1000)} 秒未完成`, { phase: res ? 'body' : 'headers' }));
    }, timeoutMs);

    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (payload) req.write(payload);
    req.end();
  });
}

/** 为一次检测任务创建一对 keep-alive Agent。任务结束后调用 destroy()。 */
export function createAgents(maxSockets = 8) {
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets });
  const httpsAgent = new https.Agent({ keepAlive: true, maxSockets });
  return {
    for: (url) => (String(url).startsWith('https:') ? httpsAgent : httpAgent),
    destroy: () => {
      httpAgent.destroy();
      httpsAgent.destroy();
    },
  };
}
