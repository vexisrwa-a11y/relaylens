// 推理题的公共部件：答题格式、判分、精确分数。
import { finalAnswer, finalInt, upper } from './answers.mjs';

export const TAIL = '\n可以简要写出推导过程，但最后一行必须是：答案: <结果>（只写这个数本身，不带单位和解释）';

/**
 * 整数答案的判分：只看结论那一行。
 * 结论行里只有一个整数时就是它；有两三个时（"第 5 个是 12345""23 小时（共 8 道工序）"），
 * 标准答案是其中的第一个或最后一个就算对；数字更多说明模型没有给出明确结论，按最后一个算。
 */
export function intCheck(answer) {
  return (text) => {
    const line = finalAnswer(text).replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1');
    const ints = (line.match(/-?\d+/g) ?? []).map(Number);
    if (!ints.length) return finalInt(text) === answer;
    if (ints.length <= 3) return ints[0] === answer || ints[ints.length - 1] === answer;
    return ints[ints.length - 1] === answer;
  };
}

const gcd = (a, b) => {
  let [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b];
  while (y) [x, y] = [y, x % y];
  return x;
};

/** 精确分数（BigInt 分子分母，始终约到最简、分母为正）。 */
export class Frac {
  constructor(n, d = 1n) {
    let [a, b] = [BigInt(n), BigInt(d)];
    if (b === 0n) throw new Error('分母为零');
    if (b < 0n) [a, b] = [-a, -b];
    const g = gcd(a, b) || 1n;
    this.n = a / g;
    this.d = b / g;
  }

  add(o) {
    return new Frac(this.n * o.d + o.n * this.d, this.d * o.d);
  }

  mul(o) {
    return new Frac(this.n * o.n, this.d * o.d);
  }

  div(o) {
    return new Frac(this.n * o.d, this.d * o.n);
  }

  eq(o) {
    return this.n === o.n && this.d === o.d;
  }

  get zero() {
    return this.n === 0n;
  }

  valueOf() {
    return Number(this.n) / Number(this.d);
  }

  toString() {
    return this.d === 1n ? String(this.n) : `${this.n}/${this.d}`;
  }
}

export const frac = (n, d = 1) => new Frac(n, d);

/**
 * 概率答案的判分。接受：等值的分数（约没约分都行）、小数、百分数。
 * 小数和百分数允许 0.0015 的舍入误差（写成 5.56% 或 0.056 都算对），但不接受"差不多"的另一个分数。
 */
export function fracCheck(answer) {
  const want = Number(answer.n) / Number(answer.d);
  return (text) => {
    const line = finalAnswer(text)
      .replace(/\\[dt]?frac\s*\{\s*(-?\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, '$1/$2') // LaTeX 的 \frac{1}{40}
      .replace(/[，,]/g, '')
      .replace(/\s+/g, ' ');
    const f = /(-?\d+)\s*[/／∕]\s*(\d+)/.exec(line);
    if (f) {
      const [n, d] = [BigInt(f[1]), BigInt(f[2])];
      return d !== 0n && n * answer.d === d * answer.n;
    }
    const p = /(-?\d+(?:\.\d+)?)\s*[%％]/.exec(line);
    if (p) return Math.abs(Number(p[1]) / 100 - want) < 0.0015;
    const x = /-?\d+\.\d+|-?\d+/.exec(line);
    if (!x) return false;
    const v = Number(x[0]);
    // 只写了 0 或 1 这样的整数：只有答案本身就是它时才算对
    if (!x[0].includes('.')) return answer.d === 1n && BigInt(x[0]) === answer.n;
    return Math.abs(v - want) < 0.0015;
  };
}

/** 最后一行里出现的字母集合（去重、排序）。 */
export function lettersOf(text, range = 'A-F') {
  return [...new Set(upper(text).match(new RegExp(`(?<![A-Z])[${range}](?![A-Z])`, 'g')) ?? [])].sort();
}

/**
 * 反复尝试出题，直到 make() 给出一道合格的题；实在凑不出"够难"的，就放宽难度要求再出（答案照样唯一、照样由程序算出）。
 * @param {(relaxed: boolean) => object|null} make
 */
export function attempt(make, tries = 600) {
  for (let i = 0; i < tries; i++) {
    const p = make(false);
    if (p) return p;
  }
  for (let i = 0; i < tries * 4; i++) {
    const p = make(true);
    if (p) return p;
  }
  throw new Error('推理题生成失败');
}

export { finalAnswer, finalInt, upper };
