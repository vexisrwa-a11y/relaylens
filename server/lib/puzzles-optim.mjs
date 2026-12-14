// 推理题（下）：分糖果、抽屉配对、环形分糖、限时过桥、取子博弈。
// 与上半部分一样：参数现场随机，答案由程序算出且唯一，测试里另有独立算法复核。
import { TAIL, attempt, intCheck } from './puzzle-kit.mjs';

// ── 6. 分糖果（一排）─────────────────────────────────────────────────────────

/** 一排孩子的最少糖果数：先从左往右、再从右往左各扫一遍。 */
export function lineCandies(ratings) {
  const n = ratings.length;
  const c = new Array(n).fill(1);
  for (let i = 1; i < n; i++) if (ratings[i] > ratings[i - 1]) c[i] = c[i - 1] + 1;
  for (let i = n - 2; i >= 0; i--) if (ratings[i] > ratings[i + 1]) c[i] = Math.max(c[i], c[i + 1] + 1);
  return c;
}

export function candyLine(rng) {
  return attempt((relaxed) => {
    const n = rng.int(13, 16);
    const ratings = Array.from({ length: n }, () => rng.int(1, 9));
    const c = lineCandies(ratings);
    const equalPairs = ratings.filter((r, i) => i > 0 && r === ratings[i - 1]).length;
    // 要有"评分相同的相邻孩子"（规则对他们没有要求，最容易想当然），也要有足够长的连续升降
    if (!relaxed && (equalPairs < 1 || Math.max(...c) < 4)) return null;
    const total = c.reduce((a, b) => a + b, 0);
    return {
      id: 'candy',
      title: '分糖果',
      domain: '序列优化',
      points: 10,
      prompt: `${n} 个孩子站成一排，从左到右的评分依次是：${ratings.join('、')}。\n现在给他们分糖果，规则是：每个孩子至少 1 颗；相邻的两个孩子里，评分更高的那个必须拿到更多的糖果；相邻两个孩子评分相同时，对他们俩之间的多少没有要求。\n最少一共需要多少颗糖果？${TAIL}`,
      answer: String(total),
      check: intCheck(total),
      spec: { ratings },
    };
  });
}

// ── 7. 抽屉配对 ───────────────────────────────────────────────────────────────

const COLORS = ['红色', '蓝色', '黑色', '白色', '灰色', '绿色'];

/**
 * 最坏情况下手里最多能有多少只袜子，而仍然"没达成目标"。答案是它加 1。
 *   pairs     凑出 k 双同色的（同一种颜色可以出多双）
 *   distinct  k 种不同的颜色各凑出一双
 *   same      有 k 只同一种颜色的
 */
export function sockWorst(counts, kind, k) {
  if (kind === 'same') return counts.reduce((a, n) => a + Math.min(n, k - 1), 0);
  if (kind === 'distinct') {
    // 最多让 k-1 种颜色成双：把最多的 k-1 种全拿走，其余每种只拿 1 只
    const sorted = [...counts].sort((a, b) => b - a);
    return sorted.reduce((a, n, i) => a + (i < k - 1 ? n : Math.min(n, 1)), 0);
  }
  // pairs：把 k-1 双的"额度"分给各种颜色。某种颜色出 p 双时最多能拿 min(n, 2p+1) 只
  let best = new Array(k).fill(-Infinity);
  best[0] = 0;
  for (const n of counts) {
    const next = new Array(k).fill(-Infinity);
    for (let used = 0; used < k; used++) {
      if (best[used] === -Infinity) continue;
      for (let p = 0; used + p < k && 2 * p <= n; p++) next[used + p] = Math.max(next[used + p], best[used] + Math.min(n, 2 * p + 1));
    }
    best = next;
  }
  return Math.max(...best);
}

export function socks(rng) {
  return attempt((relaxed) => {
    const m = rng.int(4, 5);
    const colors = rng.sample(COLORS, m);
    const counts = colors.map(() => rng.int(1, 9));
    const kind = rng.pick(['pairs', 'pairs', 'pairs', 'distinct', 'distinct', 'same']);
    const k = kind === 'same' ? rng.int(3, 5) : kind === 'distinct' ? rng.int(2, 3) : rng.int(2, 4);
    // 目标必须是做得到的
    const reachable = kind === 'same' ? counts.some((n) => n >= k) : kind === 'distinct' ? counts.filter((n) => n >= 2).length >= k : counts.reduce((a, n) => a + Math.floor(n / 2), 0) >= k;
    if (!reachable) return null;
    // 数量里要有"只有 1 只"或奇数只的颜色：套公式不看上限的话会算错
    if (!relaxed && !(counts.some((n) => n === 1) || counts.filter((n) => n % 2 === 1 && n < 2 * k).length >= 2)) return null;
    const answer = sockWorst(counts, kind, k) + 1;
    if (answer > counts.reduce((a, b) => a + b, 0)) return null;
    const goal = {
      pairs: `一定有 ${k} 双袜子（两只颜色相同的算一双；同一种颜色可以凑出好几双）`,
      distinct: `一定能凑出 ${k} 双颜色互不相同的袜子（也就是有 ${k} 种不同的颜色，每种都至少摸到了两只）`,
      same: `一定有 ${k} 只颜色相同的袜子`,
    }[kind];
    return {
      id: 'socks',
      title: '抽屉配对',
      domain: '抽屉原理',
      points: 10,
      prompt: `抽屉里有 ${m} 种颜色的袜子：${colors.map((c, i) => `${c} ${counts[i]} 只`).join('、')}。袜子除了颜色完全一样，不分左右脚。\n关着灯一只一只往外摸（摸的时候看不见颜色），至少要摸出多少只，才能保证摸出来的袜子里${goal}？${TAIL}`,
      answer: String(answer),
      check: intCheck(answer),
      spec: { counts, kind, k },
    };
  });
}

// ── 8. 环形分糖 ───────────────────────────────────────────────────────────────

/**
 * 围成一圈、带"至少多 gap 颗"和"评分相同必须一样多"两条规则时，每个孩子最少拿多少。
 * 相邻且评分相同的孩子并成一组；各组按评分从低到高依次确定（一组的下限只取决于评分更低的邻组）。
 */
export function ringCandies(ratings, base, gap) {
  const n = ratings.length;
  const group = ratings.map((_, i) => i);
  const find = (i) => (group[i] === i ? i : (group[i] = find(group[i])));
  for (let i = 0; i < n; i++) if (ratings[i] === ratings[(i + 1) % n]) group[find(i)] = find((i + 1) % n);
  const value = new Map();
  const order = [...new Set(ratings.map((_, i) => find(i)))].sort((a, b) => ratings[a] - ratings[b]);
  for (const g of order) {
    let v = base;
    for (let i = 0; i < n; i++) {
      if (find(i) !== g) continue;
      for (const j of [(i + 1) % n, (i + n - 1) % n]) if (ratings[j] < ratings[i]) v = Math.max(v, value.get(find(j)) + gap);
    }
    value.set(g, v);
  }
  return ratings.map((_, i) => value.get(find(i)));
}

export function candyRing(rng) {
  return attempt((relaxed) => {
    const n = rng.int(10, 13);
    const base = rng.int(1, 3);
    const gap = rng.int(2, 3);
    const ratings = Array.from({ length: n }, () => rng.int(1, 7));
    if (new Set(ratings).size < 4) return null;
    const c = ringCandies(ratings, base, gap);
    const total = c.reduce((a, b) => a + b, 0);
    if (!relaxed) {
      // "首尾相邻"和"评分相同必须一样多"这两条都要真的起作用：去掉任意一条，答案都会不同
      const open = lineWithRules(ratings, base, gap, true).reduce((a, b) => a + b, 0);
      const noTie = ringNoTie(ratings, base, gap).reduce((a, b) => a + b, 0);
      if (open === total || noTie === total) return null;
    }
    return {
      id: 'ring',
      title: '环形分糖',
      domain: '约束优化',
      points: 12,
      prompt: `${n} 个孩子围坐成一圈，按座位顺序他们的评分依次是：${ratings.join('、')}（第 1 个孩子和第 ${n} 个孩子也相邻）。\n分糖果的规则有三条：\n① 每个孩子至少 ${base} 颗；\n② 相邻的两个孩子里，评分更高的那个至少要比对方多 ${gap} 颗；\n③ 相邻的两个孩子评分相同时，他们拿到的糖果必须一样多。\n最少一共需要多少颗糖果？${TAIL}`,
      answer: String(total),
      check: intCheck(total),
      spec: { ratings, base, gap },
    };
  });
}

/** 把同一批孩子排成一排（首尾不相邻）时的最少糖果：用来确认"围成一圈"这个条件确实改变了答案。 */
function lineWithRules(ratings, base, gap, tie) {
  const n = ratings.length;
  const c = new Array(n).fill(base);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i + 1 < n; i++) changed = relax(ratings, c, i, i + 1, gap, tie) || changed;
  }
  return c;
}

/** 围成一圈、但评分相同的相邻孩子之间没有要求时的最少糖果。 */
function ringNoTie(ratings, base, gap) {
  const n = ratings.length;
  const c = new Array(n).fill(base);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < n; i++) changed = relax(ratings, c, i, (i + 1) % n, gap, false) || changed;
  }
  return c;
}

function relax(ratings, c, i, j, gap, tie) {
  if (ratings[i] > ratings[j] && c[i] < c[j] + gap) return (c[i] = c[j] + gap) > 0;
  if (ratings[j] > ratings[i] && c[j] < c[i] + gap) return (c[j] = c[i] + gap) > 0;
  if (tie && ratings[i] === ratings[j] && c[i] !== c[j]) return (c[i] = c[j] = Math.max(c[i], c[j])) > 0;
  return false;
}

// ── 9. 限时过桥 ───────────────────────────────────────────────────────────────

const WALKERS = ['甲', '乙', '丙', '丁', '戊'];

/**
 * 过桥的最短总时间。状态 = （已经到对岸的人，手电筒在哪一边）；按总时间从小到大扩展。
 * @param {number[]} times 每个人单独过桥的时间
 * @param {[number, number]|null} banned 不能同行的两个人
 */
export function bridgeTime(times, banned = null, capacity = 2) {
  const n = times.length;
  const full = (1 << n) - 1;
  const groups = [];
  for (let g = 1; g <= full; g++) {
    const members = times.map((_, i) => i).filter((i) => g & (1 << i));
    if (members.length > capacity) continue;
    if (banned && members.includes(banned[0]) && members.includes(banned[1])) continue;
    groups.push({ g, cost: Math.max(...members.map((i) => times[i])) });
  }
  const key = (far, torchFar) => far * 2 + (torchFar ? 1 : 0);
  const dist = new Map([[key(0, false), 0]]);
  const done = new Set();
  for (;;) {
    let cur = null;
    for (const [k, d] of dist) if (!done.has(k) && (cur === null || d < dist.get(cur))) cur = k;
    if (cur === null) return null;
    done.add(cur);
    const far = cur >> 1;
    const torchFar = Boolean(cur & 1);
    if (far === full) return dist.get(cur);
    const side = torchFar ? far : full & ~far; // 手电筒这一边的人
    for (const { g, cost } of groups) {
      if ((g & side) !== g) continue;
      const next = key(torchFar ? far & ~g : far | g, !torchFar);
      const d = dist.get(cur) + cost;
      if (!dist.has(next) || d < dist.get(next)) dist.set(next, d);
    }
  }
}

export function bridge(rng) {
  return attempt((relaxed) => {
    const times = rng.sample(Array.from({ length: 19 }, (_, i) => i + 1), 5).sort((a, b) => a - b);
    const banned = rng.sample([0, 1, 2, 3, 4], 2).sort((a, b) => a - b);
    const best = bridgeTime(times, banned);
    if (best == null) return null;
    // 这条"不能同行"的限制必须真的改变了答案，否则背下来的经典走法照样能蒙对
    if (!relaxed && best === bridgeTime(times, null)) return null;
    return {
      id: 'bridge',
      title: '限时过桥',
      domain: '方案搜索',
      points: 12,
      prompt: `夜里有 5 个人要过一座桥，他们只有一支手电筒，过桥时必须带着它，所以每次有人过去之后，得有人把手电筒送回来。桥上同一时间最多只能有 2 个人；两个人一起走时，按走得慢的那个人的时间算。\n五个人单独过桥需要的时间分别是：${WALKERS.map((w, i) => `${w} ${times[i]} 分钟`).join('、')}。\n另外有一条限制：${WALKERS[banned[0]]}和${WALKERS[banned[1]]}不能同行（两人不能同时在桥上）。\n五个人全部到达对岸，最少需要多少分钟？${TAIL}`,
      answer: String(best),
      check: intCheck(best),
      spec: { times, banned },
    };
  });
}

// ── 10. 取子博弈 ──────────────────────────────────────────────────────────────

/** 1..limit 里先手必败的石子数。 */
export function losingCounts(moves, limit) {
  const win = new Array(limit + 1).fill(false);
  for (let n = 1; n <= limit; n++) win[n] = moves.some((m) => m <= n && !win[n - m]);
  return win.map((w, n) => (n >= 1 && !w ? n : 0)).filter(Boolean);
}

export function stones(rng) {
  return attempt((relaxed) => {
    const moves = rng.sample([1, 2, 3, 4, 5, 6, 7], 3).sort((a, b) => a - b);
    const limit = rng.int(48, 120);
    // {1,2,3} 这种"每次取 1～k 颗"的是课本原题，规律一眼就能背出来
    if (!relaxed && moves[2] - moves[0] === 2) return null;
    const losing = losingCounts(moves, limit);
    if (losing.length < 6 || losing.length > limit - 6) return null;
    return {
      id: 'stones',
      title: '取子博弈',
      domain: '组合博弈',
      points: 12,
      prompt: `两个人玩取石子游戏：桌上有一堆石子，两人轮流取，每次只能取走 ${moves[0]} 颗、${moves[1]} 颗或 ${moves[2]} 颗。轮到谁的时候没法按规则取（剩下的石子不够取），谁就输。两个人都采用最优策略。\n开局的石子数 n 可以是 1 到 ${limit} 之间的任何一个整数（含 1 和 ${limit}）。在这 ${limit} 种开局里，有多少种是先手必败的？${TAIL}`,
      answer: String(losing.length),
      check: intCheck(losing.length),
      spec: { moves, limit },
    };
  });
}
