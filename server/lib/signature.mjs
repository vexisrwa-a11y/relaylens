// 思维链签名的静态检查。
//
// Claude 的每个 thinking 块都带一个由官方后端生成的签名，下一轮把这个块带回去时官方会验签。
// 这里只做"看得见的"检查（格式、长度、随机性、明文痕迹）；真正有分量的证据来自行为测试：
// 原样带回必须被接受、改掉一个字符必须被拒绝（见 capability 探针里的"思维链签名"一项）。
//
// Claude 的签名是一个双层 base64 的 protobuf 信封：外层 field2 → payload.field1 → channel，
// channel.field21 内嵌 Unix 时间戳、channel.field2 是服务基础设施。官方没有公开文档，但
// 社区（chanshui 的 signatureAnatomy）已用大量真实签名验证过这个布局：
//   - 签名内嵌时间戳距采样时刻超过 300 秒 → 历史/缓存签名（复签池），不是这次现签的；
//   - v4 信封不会内嵌明文时间戳；v4 + f21 是典型的仿 protobuf 假信封。
// 这里只解析字段做"时间戳 / 信封"层面的辅助判断，不据此单独判定模型真假；真正有分量的证据
// 仍然来自原样回放被接受、改一个字符被拒绝的行为测试。

const FORGED_PREFIXES = ['thinking_local_', 'local_thinking', 'fake_sig', 'mock_sig', 'aws-quick-thinking', 'quickwork'];
const SIG_SKEW_SECONDS = 300;

/** 读一个 protobuf varint。返回 [value, nextIndex]；越界或超过 10 字节时返回 null。 */
function readVarint(buf, start) {
  let value = 0;
  let shift = 0;
  let i = start;
  for (let n = 0; n < 10 && i < buf.length; n++) {
    const b = buf[i++];
    value += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return [value, i];
    shift += 7;
  }
  return null;
}

/** 解析一层 protobuf 字段（只处理 wire type 0/1/2/5，足够读信封）。 */
function parseProtoFields(buf) {
  const fields = [];
  let i = 0;
  while (i < buf.length) {
    const key = readVarint(buf, i);
    if (!key) return null;
    i = key[1];
    const num = Math.floor(key[0] / 8);
    const wire = key[0] & 7;
    if (!num) return null;
    if (wire === 0) {
      const v = readVarint(buf, i);
      if (!v) return null;
      fields.push({ num, wire, value: v[0] });
      i = v[1];
    } else if (wire === 2) {
      const len = readVarint(buf, i);
      if (!len) return null;
      const n = len[0];
      if (n < 0 || len[1] + n > buf.length) return null;
      fields.push({ num, wire, data: buf.subarray(len[1], len[1] + n) });
      i = len[1] + n;
    } else if (wire === 1) {
      if (i + 8 > buf.length) return null;
      i += 8;
    } else if (wire === 5) {
      if (i + 4 > buf.length) return null;
      i += 4;
    } else return null;
    if (fields.length > 256) return null;
  }
  return fields;
}

const lastBytes = (fields, num) => {
  for (let i = fields.length - 1; i >= 0; i--) if (fields[i].num === num && fields[i].wire === 2) return fields[i].data;
  return null;
};

/**
 * 从解码后的签名里找 channel.field21 时间戳。
 * @returns {{version:number, hasTimestamp:boolean, timestamp:number|null}|null}
 */
function signatureTimestamp(buf) {
  const outer = parseProtoFields(buf);
  if (!outer) return null;
  let version = 0;
  for (const f of outer) if (f.num === 1 && f.wire === 0 && f.value < 100) version = f.value;
  const container = lastBytes(outer, 2);
  if (!container) return null;
  const middle = parseProtoFields(container);
  if (!middle) return null;
  let fields = middle;
  // 规范布局把 channel 放在 payload.field1；只有它看起来像一个完整 channel 时才跟进去
  const ch = lastBytes(middle, 1);
  if (ch) {
    const cf = parseProtoFields(ch);
    if (cf && (cf.length >= 6 || cf.some((f) => (f.num === 21 && f.wire === 0) || (f.num === 2 && f.wire === 0)) || cf.some((f) => f.num === 5 && f.wire === 2 && f.data.length >= 64))) fields = cf;
  }
  let ts = null;
  for (const f of fields) if (f.num === 21 && f.wire === 0 && f.value > 1_600_000_000) ts = f.value;
  if (ts == null) for (const f of middle) if (f.num === 21 && f.wire === 0 && f.value > 1_600_000_000) ts = f.value;
  return { version, hasTimestamp: ts != null, timestamp: ts };
}

function decodeBase64(s) {
  const t = s.replace(/\s+/g, '');
  if (!t || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) return null;
  try {
    const buf = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    // Buffer.from 对非法输入不会报错，只会悄悄丢字符，所以按长度反算一遍
    return buf.length >= Math.floor((t.replace(/=+$/, '').length * 3) / 4) - 1 ? buf : null;
  } catch {
    return null;
  }
}

/** 字节熵（bit/字节）。密文接近 8，可读文本通常在 4~5。 */
function byteEntropy(buf) {
  if (!buf.length) return 0;
  const counts = new Array(256).fill(0);
  for (const b of buf) counts[b]++;
  let h = 0;
  for (const c of counts) {
    if (!c) continue;
    const p = c / buf.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** 缓冲区里长度 ≥ min 的可打印 ASCII 片段。 */
function printableRuns(buf, min = 6) {
  const out = [];
  let cur = '';
  for (const b of buf) {
    if (b >= 0x20 && b < 0x7f) cur += String.fromCharCode(b);
    else {
      if (cur.length >= min) out.push(cur);
      cur = '';
    }
  }
  if (cur.length >= min) out.push(cur);
  return out;
}

/**
 * @param {string|null} signature
 * @returns {{present, forged, reason, base64, bytes, entropy, signedModel, cls, suspicious}}
 */
export function inspectSignature(signature) {
  const sig = String(signature ?? '');
  const out = { present: Boolean(sig), forged: false, reason: null, base64: false, bytes: 0, chars: sig.length, entropy: null, signedModel: null, cls: '没有签名', suspicious: false, version: null, hasTimestamp: false, timestamp: null, ageSeconds: null, fresh: false, stale: false };
  if (!sig) return out;
  const lower = sig.toLowerCase();
  const prefix = FORGED_PREFIXES.find((p) => lower.startsWith(p));
  if (prefix || /(^|[_-])(mock|fake|dummy|placeholder|local|replay)([_-]|$)/.test(lower)) {
    out.forged = true;
    out.reason = `签名带有本地伪造/回放的标记（${prefix ?? lower.slice(0, 24)}…）`;
    out.cls = '伪造签名';
    return out;
  }
  let buf = decodeBase64(sig);
  if (!buf) {
    out.suspicious = true;
    out.reason = '签名不是 base64 编码';
    out.cls = '未识别格式（不是 base64）';
    return out;
  }
  // 有的渠道会再包一层 base64
  const inner = /^[A-Za-z0-9+/=_-]+$/.test(buf.toString('latin1')) ? decodeBase64(buf.toString('latin1')) : null;
  if (inner && inner.length >= 32) buf = inner;
  out.base64 = true;
  out.bytes = buf.length;
  out.entropy = Math.round(byteEntropy(buf) * 100) / 100;
  const runs = printableRuns(buf);
  const model = runs.map((r) => /claude-[a-z0-9._-]{3,40}/i.exec(r)?.[0]).find(Boolean);
  if (model) out.signedModel = model.toLowerCase();
  if (runs.some((r) => /mock|fake|dummy|replay|local[-_ ]?thinking|placeholder/i.test(r))) {
    out.forged = true;
    out.reason = '签名内容里有本地伪造/回放的明文标记';
    out.cls = '伪造签名';
    return out;
  }
  // 时间戳 / 信封结构：只做辅助判断，不单独下"假"的结论
  const tsInfo = signatureTimestamp(buf);
  if (tsInfo) {
    out.version = tsInfo.version;
    if (tsInfo.hasTimestamp) {
      out.hasTimestamp = true;
      out.timestamp = tsInfo.timestamp;
      out.ageSeconds = Math.round(Date.now() / 1000 - tsInfo.timestamp);
      out.stale = Math.abs(out.ageSeconds) > SIG_SKEW_SECONDS;
      out.fresh = !out.stale;
      // 真实 v4 信封不会内嵌明文时间戳；v4 + f21 是社区已确认的伪造结构
      if (tsInfo.version === 4) {
        out.forged = true;
        out.fresh = false;
        out.stale = false;
        out.reason = '签名是 v4 信封却内嵌明文时间戳（f21）：这是仿 protobuf 的伪造结构';
        out.cls = '伪造信封（v4 + 时间戳）';
        return out;
      }
    }
  }
  if (buf.length < 48) {
    out.suspicious = true;
    out.reason = `签名只有 ${buf.length} 字节，远短于官方签名（通常数百字节以上）`;
    out.cls = `过短（${buf.length} 字节）`;
    return out;
  }
  // 256 字节以上的密文熵应当很高；明显偏低说明是人为拼出来的内容
  if (buf.length >= 256 && out.entropy < 6) {
    out.suspicious = true;
    out.reason = `签名内容的随机性偏低（熵 ${out.entropy} bit/字节），不像密文`;
    out.cls = '低熵内容';
    return out;
  }
  out.cls = `格式正常（${buf.length} 字节）${out.hasTimestamp ? (out.stale ? '（历史签）' : '（现签）') : ''}`;
  return out;
}

/**
 * 只改动签名里的一个字符（取后半段的第一个字母或数字），用于"篡改必须被拒绝"测试。
 * 改后仍是合法的 base64，长度不变 —— 网关若只做格式检查是拦不住的，必须真的验签。
 */
export function tamperSignature(signature) {
  const s = String(signature ?? '');
  const flip = (ch) => {
    if (ch === 'A') return 'B';
    if (ch === 'a') return 'b';
    if (ch === '0') return '1';
    if (/[B-Z]/.test(ch)) return 'A';
    if (/[b-z]/.test(ch)) return 'a';
    if (/[1-9]/.test(ch)) return '0';
    return null;
  };
  const tryAt = (i) => {
    const f = flip(s[i]);
    return f ? s.slice(0, i) + f + s.slice(i + 1) : null;
  };
  for (let i = Math.floor(s.length / 2); i < s.length; i++) {
    const t = tryAt(i);
    if (t) return t;
  }
  for (let i = s.length - 1; i >= 0; i--) {
    const t = tryAt(i);
    if (t) return t;
  }
  return s;
}

/** 篡改/乱码签名被拒时，报错是不是本地模拟器伪造的。 */
export function isLocalSimulatorError(text) {
  return /local thinking|replay service|mock signature|simulated signature/i.test(String(text ?? ''));
}
