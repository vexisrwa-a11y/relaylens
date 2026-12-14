// 随机数工具：探针参数必须每次运行都不同（防回放/防背题），
// 但测试需要可复现 —— 所以统一走一个可注入种子的 PRNG。
import crypto from 'node:crypto';

/** mulberry32：小而够用的 32 位 PRNG，种子相同则序列相同。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSeed() {
  return crypto.randomBytes(4).readUInt32LE(0);
}

/** 包一层常用的抽样方法。 */
export class Rng {
  constructor(seed = randomSeed()) {
    this.seed = seed >>> 0;
    this.next = mulberry32(this.seed);
  }

  /** [0,1) */
  float() {
    return this.next();
  }

  /** 闭区间整数 [min, max] */
  int(min, max) {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  pick(list) {
    return list[Math.floor(this.next() * list.length)];
  }

  bool(p = 0.5) {
    return this.next() < p;
  }

  shuffle(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /** 不放回抽 n 个 */
  sample(list, n) {
    return this.shuffle(list).slice(0, n);
  }

  /** 派生一个独立子流，避免探针之间互相影响随机序列。 */
  fork(label = '') {
    let h = this.seed ^ 0x9e3779b9;
    for (let i = 0; i < label.length; i++) {
      h = Math.imul(h ^ label.charCodeAt(i), 0x01000193) >>> 0;
    }
    return new Rng(h);
  }
}

// 验证码字母表：去掉了视觉上容易混淆的字符（0/O/Q/D、1/I/L、2/Z、5/S、8/B、6/G、V/U 留 U）。
export const CODE_LETTERS = 'ACEHJKMNPTUWXY';
export const CODE_DIGITS = '3479';
export const CODE_ALPHABET = CODE_LETTERS + CODE_DIGITS;

/**
 * 生成一个随机验证码。保证至少含 1 个数字和 1 个字母，
 * 这样它不会碰巧是个英文单词（模型容易把"像单词的东西"自动纠正）。
 */
export function randomCode(rng, length = 4) {
  for (;;) {
    let s = '';
    for (let i = 0; i < length; i++) s += rng.pick(CODE_ALPHABET);
    if (/[0-9]/.test(s) && /[A-Z]/.test(s)) return s;
  }
}

/** 生成 n 个互不相同、且两两至少差 2 个字符的验证码（避免"读错一位"刚好撞上别的帧）。 */
export function distinctCodes(rng, n, length = 4) {
  const out = [];
  let guard = 0;
  while (out.length < n && guard++ < 10000) {
    const c = randomCode(rng, length);
    if (out.every((o) => hamming(o, c) >= 2)) out.push(c);
  }
  if (out.length < n) throw new Error('distinctCodes: 无法生成足够的验证码');
  return out;
}

export function hamming(a, b) {
  if (a.length !== b.length) return Math.max(a.length, b.length);
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** URL 安全的随机 ID。 */
export function randomId(bytes = 9) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** 一段随机的十六进制 nonce。 */
export function nonce(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex');
}
