// 推理题（下）的复核，以及判分对各种答题写法的容忍度。和上半部分一样：只读题面，换一套算法重解。
import test from 'node:test';
import assert from 'node:assert/strict';

import { Rng } from '../server/util/rng.mjs';
import { candyLine, socks, candyRing, bridge, stones } from '../server/lib/puzzles-optim.mjs';
import { culprit } from '../server/lib/puzzles-logic.mjs';
import { intCheck, fracCheck, frac } from '../server/lib/puzzle-kit.mjs';

const SEEDS = Array.from({ length: 120 }, (_, i) => (i + 1) * 6101 + 7);
const each = (gen, fn) => SEEDS.forEach((seed) => fn(gen(new Rng(seed)), seed));
const numbers = (s) => s.split('、').map(Number);
const sum = (list) => list.reduce((a, b) => a + b, 0);

/** 从"人人拿下限"出发，哪条规则不满足就补到刚好满足，直到全部满足：得到的是每个人都最少的分法。 */
function relaxCandies(ratings, { base, gap, ring, tie }) {
  const n = ratings.length;
  const c = new Array(n).fill(base);
  const pairs = [];
  for (let i = 0; i + 1 < n; i++) pairs.push([i, i + 1]);
  if (ring) pairs.push([n - 1, 0]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [i, j] of pairs) {
      for (const [hi, lo] of [[i, j], [j, i]]) {
        if (ratings[hi] > ratings[lo] && c[hi] < c[lo] + gap) {
          c[hi] = c[lo] + gap;
          changed = true;
        }
      }
      if (tie && ratings[i] === ratings[j] && c[i] !== c[j]) {
        c[i] = c[j] = Math.max(c[i], c[j]);
        changed = true;
      }
    }
  }
  return c;
}

test('分糖果：逐条规则补到刚好满足，总数与答案一致', () => {
  each(candyLine, (p, seed) => {
    const ratings = numbers(/评分依次是：([\d、]+)。/.exec(p.prompt)[1]);
    assert.equal(ratings.length, Number(/^(\d+) 个孩子/.exec(p.prompt)[1]), `seed ${seed}`);
    assert.equal(String(sum(relaxCandies(ratings, { base: 1, gap: 1, ring: false, tie: false }))), p.answer, `seed ${seed}`);
  });
});

test('环形分糖：逐条规则补到刚好满足，总数与答案一致', () => {
  each(candyRing, (p, seed) => {
    const ratings = numbers(/评分依次是：([\d、]+)（/.exec(p.prompt)[1]);
    const base = Number(/每个孩子至少 (\d+) 颗/.exec(p.prompt)[1]);
    const gap = Number(/至少要比对方多 (\d+) 颗/.exec(p.prompt)[1]);
    assert.equal(ratings.length, Number(/^(\d+) 个孩子/.exec(p.prompt)[1]), `seed ${seed}`);
    const c = relaxCandies(ratings, { base, gap, ring: true, tie: true });
    assert.equal(String(sum(c)), p.answer, `seed ${seed}`);
    // 三条规则逐条核对一遍这个分法本身
    c.forEach((x, i) => {
      const j = (i + 1) % c.length;
      assert.ok(x >= base);
      if (ratings[i] > ratings[j]) assert.ok(x >= c[j] + gap);
      if (ratings[i] < ratings[j]) assert.ok(c[j] >= x + gap);
      if (ratings[i] === ratings[j]) assert.equal(x, c[j]);
    });
  });
});

test('抽屉配对：枚举手里每种颜色各有几只，找出"还没达成目标"时最多能有多少只', () => {
  each(socks, (p, seed) => {
    const counts = [...p.prompt.split('\n')[0].matchAll(/色 (\d+) 只/g)].map((m) => Number(m[1]));
    assert.equal(counts.length, Number(/有 (\d) 种颜色的袜子/.exec(p.prompt)[1]), `seed ${seed}`);
    const goalText = p.prompt.split('\n')[1];
    let reached;
    let m;
    if ((m = /一定有 (\d+) 双袜子/.exec(goalText))) reached = (x) => sum(x.map((v) => Math.floor(v / 2))) >= Number(m[1]);
    else if ((m = /一定能凑出 (\d+) 双颜色互不相同的袜子/.exec(goalText))) reached = (x) => x.filter((v) => v >= 2).length >= Number(m[1]);
    else if ((m = /一定有 (\d+) 只颜色相同的袜子/.exec(goalText))) reached = (x) => Math.max(...x) >= Number(m[1]);
    assert.ok(reached, `读不懂的目标，seed ${seed}`);
    let worst = -1;
    const hand = counts.map(() => 0);
    const walk = (i) => {
      if (i === counts.length) {
        if (!reached(hand)) worst = Math.max(worst, sum(hand));
        return;
      }
      for (hand[i] = 0; hand[i] <= counts[i]; hand[i]++) walk(i + 1);
      hand[i] = 0;
    };
    walk(0);
    assert.equal(String(worst + 1), p.answer, `seed ${seed}`);
    assert.ok(worst + 1 <= sum(counts), `目标根本达不成，seed ${seed}`);
  });
});

test('限时过桥：对 64 个局面反复松弛到不再变化，最短时间与答案一致', () => {
  each(bridge, (p, seed) => {
    const names = ['甲', '乙', '丙', '丁', '戊'];
    const times = names.map((w) => Number(new RegExp(`${w} (\\d+) 分钟`).exec(p.prompt)[1]));
    const ban = /限制：(.)和(.)不能同行/.exec(p.prompt).slice(1).map((w) => names.indexOf(w));
    assert.ok(ban[0] >= 0 && ban[1] >= 0 && ban[0] !== ban[1], `seed ${seed}`);
    // 局面 = 五个人各在哪一岸 + 手电筒在哪一岸；一次过桥 = 手电筒那一岸的一个人或两个人（不含被禁止同行的那一对）换到对岸
    const key = (side, torch) => side.join('') + torch;
    const best = new Map([[key([0, 0, 0, 0, 0], 0), 0]]);
    const moves = [];
    for (let a = 0; a < 5; a++) {
      moves.push([a]);
      for (let b = a + 1; b < 5; b++) if (!(ban.includes(a) && ban.includes(b))) moves.push([a, b]);
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const [k, t] of [...best]) {
        const side = [...k.slice(0, 5)].map(Number);
        const torch = Number(k[5]);
        for (const mv of moves) {
          if (!mv.every((i) => side[i] === torch)) continue;
          const next = side.slice();
          mv.forEach((i) => (next[i] = 1 - torch));
          const nk = key(next, 1 - torch);
          const nt = t + Math.max(...mv.map((i) => times[i]));
          if (!best.has(nk) || nt < best.get(nk)) {
            best.set(nk, nt);
            changed = true;
          }
        }
      }
    }
    assert.equal(String(best.get(key([1, 1, 1, 1, 1], 1))), p.answer, `seed ${seed}`);
  });
});

test('取子博弈：用 SG 值（mex）判定必败态，个数与答案一致', () => {
  each(stones, (p, seed) => {
    const moves = /每次只能取走 (\d+) 颗、(\d+) 颗或 (\d+) 颗/.exec(p.prompt).slice(1).map(Number);
    const limit = Number(/1 到 (\d+) 之间的任何一个整数/.exec(p.prompt)[1]);
    const sg = [];
    for (let n = 0; n <= limit; n++) {
      const seen = new Set(moves.filter((m) => m <= n).map((m) => sg[n - m]));
      let g = 0;
      while (seen.has(g)) g++;
      sg.push(g);
    }
    assert.equal(String(sg.slice(1).filter((g) => g === 0).length), p.answer, `seed ${seed}`);
  });
});

test('判分：整数答案容忍单位、加粗、千分位和"第几个是多少"的写法', () => {
  const ok = intCheck(12345);
  for (const text of ['答案: 12345', '推导……\n**答案：12345**', '最终答案：12,345。', '所以\n答案: 第 5 个是 12345', '答案: 12345（各位数字之和 15，能被 5 整除）', '算了半天\n所以结果是 12345', 'Answer: 12345 小时']) assert.ok(ok(text), text);
  for (const text of ['答案: 12346', '答案: 1234', '答案: 约 12000', '中间出现过 12345\n答案: 99', '', '答案: 1 2 3 4 12345 6']) assert.ok(!ok(text), text);
  // 题面要求的格式在模型复述时也会出现一次"答案:"，以最后一次为准
  assert.ok(intCheck(7)('题目要求最后一行写 答案: <结果>。\n答案: 7'));
  assert.ok(intCheck(7)('答案: 7 枚金币'));
});

test('判分：概率答案接受等值分数、小数、百分数和 LaTeX 写法，不接受"差不多"', () => {
  const ok = fracCheck(frac(1, 40));
  for (const text of ['答案: 1/40', '答案：2/80', '答案: 2.5%', '答案: 0.025', '答案: $\\frac{1}{40}$', '答案: \\dfrac{3}{120}', '答案: 1 / 40（即 2.5%）', '答案: 1／40']) assert.ok(ok(text), text);
  for (const text of ['答案: 1/41', '答案: 1/4', '答案: 0.03', '答案: 3%', '答案: 40', '答案: 1', '答案: 无法确定']) assert.ok(!ok(text), text);
  assert.ok(fracCheck(frac(1, 18))('答案: 5.56%'));
  assert.ok(fracCheck(frac(1, 18))('答案: 0.056'));
  assert.ok(!fracCheck(frac(1, 18))('答案: 1/16'));
});

test('判分：口供题不计较分隔符和说假话者的顺序，但人不能多也不能少', () => {
  const p = culprit(new Rng(20261208));
  const [who, liars] = p.answer.split('-');
  const shuffled = [...liars].reverse().join('');
  for (const text of [`答案: ${p.answer}`, `答案：${who} - ${[...liars].join('、')}`, `答案: ${who}-${shuffled}`, `**答案: ${who}—${liars}**`, `答案: 作案者 ${who}，说假话的是 ${[...liars].join(' 和 ')}`]) assert.ok(p.check(text), text);
  const other = 'ABCDEF'.split('').find((x) => !liars.includes(x));
  const wrongWho = 'ABCDEF'.split('').find((x) => x !== who);
  for (const text of [`答案: ${who}-${liars}${other}`, `答案: ${who}-${liars.slice(1)}`, `答案: ${wrongWho}-${liars}`, `答案: ${who}`, '答案: 不确定']) assert.ok(!p.check(text), text);
});
