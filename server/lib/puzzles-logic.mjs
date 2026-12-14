// 推理题（上）：真假口供、工序排程、同余锁定、伴性遗传、禁区寻路。
// 每道题的参数都现场随机，标准答案由程序算出且唯一；test/puzzles.test.mjs 用另一套独立的算法逐题复核。
import { TAIL, Frac, frac, attempt, finalAnswer, fracCheck, intCheck, upper } from './puzzle-kit.mjs';

const NAMES = ['A', 'B', 'C', 'D', 'E', 'F'];
const bits = (mask, n) => Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i));

// ── 1. 真假口供 ───────────────────────────────────────────────────────────────

/** 一句口供在"作案者是 c、说假话的人是 liars（位掩码）"这个世界里是真是假。 */
export function statementHolds(s, c, liars) {
  const lies = (i) => Boolean(liars & (1 << i));
  switch (s.type) {
    case 'is':
      return c === s.x;
    case 'not':
      return c !== s.x;
    case 'among':
      return s.set.includes(c);
    case 'liar':
      return lies(s.x);
    case 'honest':
      return !lies(s.x);
    case 'pair':
      return lies(s.x) !== lies(s.y);
    default:
      return lies(c); // culprit-lies：作案者说了假话
  }
}

/** 所有自洽的世界：每个人的话的真假，都与"他是不是说假话的人"一致。 */
export function consistentWorlds(stmts) {
  const n = stmts.length;
  const out = [];
  for (let c = 0; c < n; c++) {
    for (let liars = 0; liars < 1 << n; liars++) {
      if (stmts.every((s, i) => statementHolds(s, c, liars) === !(liars & (1 << i)))) out.push({ c, liars });
    }
  }
  return out;
}

function statementText(s, i) {
  const who = (x) => (x === i ? '我' : NAMES[x]);
  switch (s.type) {
    case 'is':
      return `${NAMES[s.x]} 就是作案者`;
    case 'not':
      return s.x === i ? '作案者不是我' : `${NAMES[s.x]} 不是作案者`;
    case 'among':
      return `作案者在 ${s.set.map(who).join('、')} 之中`;
    case 'liar':
      return `${NAMES[s.x]} 说的是假话`;
    case 'honest':
      return `${NAMES[s.x]} 说的是真话`;
    case 'pair':
      return `${NAMES[s.x]} 和 ${NAMES[s.y]} 两人中恰好有一人说了假话`;
    default:
      return '作案者本人说了假话';
  }
}

export function culprit(rng) {
  const n = 6;
  const others = (i) => NAMES.map((_, k) => k).filter((k) => k !== i);
  return attempt((relaxed) => {
    let usedCulpritLies = false;
    const stmts = NAMES.map((_, i) => {
      const type = rng.pick(['is', 'not', 'not', 'among', 'among', 'liar', 'liar', 'honest', 'pair', 'culprit-lies']);
      if (type === 'is') return { type, x: rng.pick(others(i)) };
      if (type === 'not') return { type, x: rng.int(0, n - 1) };
      if (type === 'among') return { type, set: rng.sample(NAMES.map((_, k) => k), rng.int(2, 3)).sort((a, b) => a - b) };
      if (type === 'liar' || type === 'honest') return { type, x: rng.pick(others(i)) };
      if (type === 'pair') {
        const [x, y] = rng.sample(others(i), 2).sort((a, b) => a - b);
        return { type, x, y };
      }
      if (usedCulpritLies) return { type: 'not', x: rng.int(0, n - 1) };
      usedCulpritLies = true;
      return { type };
    });
    const about = stmts.filter((s) => ['liar', 'honest', 'pair', 'culprit-lies'].includes(s.type)).length;
    if (about < 2 || about > 4) return null;
    const worlds = consistentWorlds(stmts);
    const count = (w) => bits(w.liars, n).length;
    // 找一个"说假话的人数"，使得在这个人数下恰好只有一个自洽的世界
    const ks = [2, 3, 4].filter((k) => worlds.filter((w) => count(w) === k).length === 1);
    if (!ks.length) return null;
    // 不告诉人数时应当有不止一种可能，否则"恰好 K 人说假话"这个条件就成了摆设
    if (!relaxed && worlds.length < 3) return null;
    const k = rng.pick(ks);
    const w = worlds.find((x) => count(x) === k);
    const liarNames = bits(w.liars, n).map((i) => NAMES[i]);
    const answer = `${NAMES[w.c]}-${liarNames.join('')}`;
    const lines = stmts.map((s, i) => `${NAMES[i]} 说："${statementText(s, i)}。"`);
    return {
      id: 'culprit',
      title: '真假口供',
      domain: '逻辑推断',
      points: 10,
      prompt: `一起案件有六名嫌疑人 A、B、C、D、E、F，其中恰好有一人是作案者。六个人各说了一句话：\n${lines.join('\n')}\n已知六个人里恰好有 ${k} 个人说了假话（其余的人说的都是真话；作案者不一定说假话）。\n请问：谁是作案者？哪些人说了假话？\n可以简要写出推导过程，但最后一行必须按这个格式写：先写作案者的字母，再写一个短横线，后面按字母顺序写出所有说假话的人。例如作案者是 C、说假话的是 A 和 D，就写 答案: C-AD`,
      answer,
      check: (text) => {
        const letters = upper(finalAnswer(text)).split(/[^A-Z]+/).filter((t) => /^[A-F]{1,6}$/.test(t)).join('');
        return letters[0] === NAMES[w.c] && [...new Set(letters.slice(1))].sort().join('') === liarNames.join('');
      },
      spec: { stmts, k },
    };
  });
}

// ── 2. 工序排程 ───────────────────────────────────────────────────────────────

/**
 * 有先后约束、工人数有限时的最短工期（精确解）。
 * 只在"0 时刻"和"某道工序完工的时刻"做决定：任何排法都能把每道工序往前挪到这样的时刻而不变差。
 * 每个决定点可以开工任意几道已具备条件的工序，也可以故意让工人空等。
 */
export function minMakespan(dur, preds, workers) {
  const n = dur.length;
  const predMask = preds.map((list) => list.reduce((a, j) => a | (1 << j), 0));
  const full = (1 << n) - 1;
  const memo = new Map();
  const go = (started, running) => {
    if (started === full) return running.reduce((a, [, r]) => Math.max(a, r), 0);
    const key = `${started}|${running.map(([t, r]) => `${t}:${r}`).join(',')}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const busy = running.reduce((a, [t]) => a | (1 << t), 0);
    const done = started & ~busy;
    const ready = [];
    for (let t = 0; t < n; t++) if (!(started & (1 << t)) && (predMask[t] & ~done) === 0) ready.push(t);
    const idle = workers - running.length;
    let best = Infinity;
    for (let pick = 0; pick < 1 << ready.length; pick++) {
      const chosen = ready.filter((_, i) => pick & (1 << i));
      if (chosen.length > idle || (!chosen.length && !running.length)) continue;
      const now = [...running, ...chosen.map((t) => [t, dur[t]])].sort((a, b) => a[0] - b[0]);
      const dt = Math.min(...now.map(([, r]) => r));
      const next = now.map(([t, r]) => [t, r - dt]).filter(([, r]) => r > 0);
      best = Math.min(best, dt + go(started | chosen.reduce((a, t) => a | (1 << t), 0), next));
    }
    memo.set(key, best);
    return best;
  };
  return go(0, []);
}

/** 最直观的排法：一有工人空下来，就按给定的优先顺序开工能做的工序（从不空等）。 */
function greedyMakespan(dur, preds, workers, order) {
  const n = dur.length;
  const end = new Array(n).fill(null);
  const startedAt = new Array(n).fill(null);
  let time = 0;
  for (let guard = 0; guard < 200; guard++) {
    const running = startedAt.filter((s, t) => s !== null && end[t] > time).length;
    let idle = workers - running;
    for (const t of order) {
      if (idle <= 0) break;
      if (startedAt[t] !== null) continue;
      if (!preds[t].every((p) => end[p] !== null && end[p] <= time)) continue;
      startedAt[t] = time;
      end[t] = time + dur[t];
      idle--;
    }
    if (startedAt.every((s) => s !== null)) return Math.max(...end);
    time = Math.min(...end.filter((e) => e !== null && e > time));
  }
  return Infinity;
}

/** 不用排程就能看出的下界：总工时平摊给所有工人，以及最长的一条先后链。 */
export function easyBound(dur, preds, workers) {
  const chain = [];
  dur.forEach((d, j) => {
    chain[j] = d + Math.max(0, ...preds[j].map((i) => chain[i]));
  });
  return Math.max(Math.ceil(dur.reduce((x, y) => x + y, 0) / workers), ...chain);
}

export function workshop(rng) {
  const n = 8;
  const workers = 2;
  const idx = Array.from({ length: n }, (_, i) => i);
  return attempt((relaxed) => {
    const dur = idx.map(() => rng.int(2, 9));
    const preds = idx.map(() => []);
    const ancestors = idx.map(() => new Set());
    for (let j = 1; j < n; j++) {
      const want = rng.pick([0, 1, 1, 1, 2, 2]);
      for (const i of rng.shuffle(idx.slice(0, j)).slice(0, want)) {
        // 已经被别的前置工序间接包含的先后关系不重复写
        if (preds[j].some((p) => ancestors[p].has(i))) continue;
        preds[j] = preds[j].filter((p) => !ancestors[i].has(p));
        preds[j].push(i);
      }
      preds[j].sort((a, b) => a - b);
      for (const p of preds[j]) {
        ancestors[j].add(p);
        for (const a of ancestors[p]) ancestors[j].add(a);
      }
    }
    const edges = preds.reduce((a, p) => a + p.length, 0);
    if (edges < 6 || preds.filter((p) => !p.length).length < 2) return null;
    const best = minMakespan(dur, preds, workers);
    if (!relaxed) {
      // "谁在前就先做谁"和"先做最长的"这两种顺手的排法都得不到最优解的，才留下
      const byLength = [...idx].sort((a, b) => dur[b] - dur[a] || a - b);
      if (greedyMakespan(dur, preds, workers, idx) === best || greedyMakespan(dur, preds, workers, byLength) === best) return null;
      // 多数题目还要求答案高于两个一眼能算出的下界（总工时的一半、最长的一条先后链），免得不排程也能蒙对
      if (best === easyBound(dur, preds, workers) && !rng.bool(0.06)) return null;
    }
    const L = (i) => String.fromCharCode(65 + i);
    const rules = idx.filter((j) => preds[j].length).map((j) => `${L(j)} 必须等 ${preds[j].map(L).join('、')} ${preds[j].length > 1 ? '都' : ''}完成之后才能开始`);
    return {
      id: 'workshop',
      title: '工序排程',
      domain: '调度优化',
      points: 12,
      prompt: `一个项目有 8 道工序，耗时（小时）分别是：${idx.map((i) => `${L(i)} ${dur[i]}`).join('、')}。\n先后关系：\n${rules.join('；\n')}。\n没有列出的工序随时可以开始。现在有 ${workers} 名工人同时开工：每道工序由 1 名工人不间断地做完，一名工人同一时间只能做一道工序，工人可以空等。\n全部工序最早在第几小时完成？${TAIL}`,
      answer: String(best),
      check: intCheck(best),
      spec: { dur, preds, workers },
    };
  }, 400);
}

// ── 3. 同余锁定 ───────────────────────────────────────────────────────────────

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => (a / gcd(a, b)) * b;
export const digitSum = (x) => String(x).split('').reduce((a, c) => a + Number(c), 0);

export function residueLock(rng) {
  const MODS = [6, 8, 9, 10, 12, 14, 15, 16, 18, 20, 21, 22, 24, 25, 26, 27, 28, 30, 33, 35];
  return attempt((relaxed) => {
    const mods = rng.sample(MODS, 4).sort((a, b) => a - b);
    if (mods.some((a, i) => mods.some((b, j) => i !== j && b % a === 0))) return null;
    const L = mods.reduce(lcm, 1);
    if (L < 1500 || L > 30000) return null;
    let shared = 0;
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (gcd(mods[i], mods[j]) > 1) shared++;
    if (!relaxed && shared < 2) return null;
    const x0 = rng.int(1, L);
    const rems = mods.map((m) => x0 % m);
    if (rems.some((r) => r === 0)) return null;
    const first = x0 % L || L;
    const conds = mods.map((m, i) => `除以 ${m} 余 ${rems[i]}`).join('，');
    let answer;
    let ask;
    if (rng.bool(0.55)) {
      const k = rng.int(3, 9);
      answer = first + (k - 1) * L;
      ask = `把所有满足条件的正整数从小到大排列，第 ${k} 个是多少？`;
      return make(answer, ask, { mods, rems, kind: 'kth', k });
    }
    const q = rng.pick([5, 7]);
    let t = 0;
    while (t <= 40 && digitSum(first + t * L) % q !== 0) t++;
    if (t > 40 || (!relaxed && t < 2)) return null;
    answer = first + t * L;
    ask = `在所有满足条件的正整数里，各位数字之和能被 ${q} 整除的最小的那个是多少？`;
    return make(answer, ask, { mods, rems, kind: 'digits', q });

    function make(value, question, spec) {
      return {
        id: 'residue',
        title: '同余锁定',
        domain: '数论',
        points: 10,
        prompt: `一把密码锁的密码是一个正整数 x，它同时满足：${conds}。\n${question}${TAIL}`,
        answer: String(value),
        check: intCheck(value),
        spec,
      };
    }
  });
}

// ── 4. 伴性遗传 ───────────────────────────────────────────────────────────────

const HALF = frac(1, 2);
const pow = (f, k) => {
  let out = frac(1);
  for (let i = 0; i < k; i++) out = out.mul(f);
  return out;
};

/** 按贝叶斯链式推导出的答案（测试里另有一套逐人枚举基因型的算法来复核）。 */
export function pedigreeAnswer(s) {
  // 母亲是携带者的先验：外祖父患病（她又表现正常）或她有患病的儿子时必然是携带者，否则 1/2
  const pm = s.grandfatherAffected || s.affectedBrothers > 0 ? frac(1) : HALF;
  const notPm = frac(1).add(pm.mul(frac(-1)));
  const sons = pow(HALF, s.normalBrothers + s.affectedBrothers); // 母亲是携带者时，她这些儿子的表现出现的概率
  const kids = pow(HALF, s.normalSons + (s.husbandAffected ? s.normalDaughters : 0));
  const wCarrier = pm.mul(sons).mul(HALF).mul(kids);
  const wClean = notPm.add(pm.mul(sons).mul(HALF));
  const p = wCarrier.div(wCarrier.add(wClean)); // 小芸是携带者的后验概率
  const clean = frac(1).add(p.mul(frac(-1)));
  switch (s.ask) {
    case 'affected-boy':
      return p.mul(frac(1, 4));
    case 'son-affected':
      return p.mul(HALF);
    case 'daughter-carrier':
      return s.husbandAffected ? p.mul(HALF).add(clean) : p.mul(HALF);
    default:
      return s.husbandAffected ? p.mul(HALF) : p.mul(frac(1, 4)); // any-affected
  }
}

const ASK = {
  'affected-boy': '他们再生一个孩子，这个孩子是"患病的男孩"的概率是多少？',
  'son-affected': '已知他们的下一个孩子是男孩，这个男孩患病的概率是多少？',
  'daughter-carrier': '已知他们的下一个孩子是女孩，这个女孩是携带者（表现正常但带有致病基因）的概率是多少？',
  'any-affected': '他们再生一个孩子，这个孩子患病（不论男女）的概率是多少？',
};
const CN = ['零', '一', '两', '三', '四'];
/** "三个兄弟里有一个患病"这类描述：total 个人里 affected 个是患者。 */
function group(total, affected) {
  if (!affected) return total > 1 ? '色觉都正常' : '色觉正常';
  if (affected === total) return total > 1 ? '都是红绿色盲患者' : '是红绿色盲患者';
  return `其中${CN[affected]}个是红绿色盲患者，其余色觉正常`;
}

export function pedigree(rng) {
  return attempt((relaxed) => {
    const s = {
      grandfatherAffected: rng.bool(0.3),
      uncles: rng.int(0, 2),
      affectedBrothers: rng.bool(0.2) ? 1 : 0,
      normalBrothers: rng.int(0, 3),
      husbandAffected: rng.bool(0.45),
      normalSons: rng.int(0, 3),
      normalDaughters: rng.int(0, 2),
      ask: rng.pick(Object.keys(ASK)),
    };
    s.affectedUncles = s.uncles ? rng.int(0, s.uncles) : 0;
    const answer = pedigreeAnswer(s);
    // 要用上"已有的正常孩子"这条证据才算得对的题才留下（否则只是背公式）
    const updating = s.normalSons > 0 || (s.husbandAffected && s.normalDaughters > 0) || (!s.grandfatherAffected && !s.affectedBrothers && s.normalBrothers > 0);
    if (!relaxed && (!updating || answer.d < 12n)) return null;
    if (answer.zero || answer.d === 1n) return null;
    const brothers = s.normalBrothers + s.affectedBrothers;
    const kids = s.normalSons + s.normalDaughters;
    const lines = [
      `① 外祖母表现正常，但已经确认是致病基因的携带者；外祖父${s.grandfatherAffected ? '是红绿色盲患者' : '色觉正常'}。`,
      `② 他们的女儿（下称"母亲"）色觉正常，嫁给了一位色觉正常的男性。${s.uncles ? `母亲有${CN[s.uncles]}个兄弟，${group(s.uncles, s.affectedUncles)}。` : ''}`,
      `③ 母亲生有一个色觉正常的女儿小芸${brothers ? `，还有${CN[brothers]}个儿子，${group(brothers, s.affectedBrothers)}` : '，没有儿子'}。`,
      `④ 小芸与一位${s.husbandAffected ? '患红绿色盲的' : '色觉正常的'}男性结婚，${kids ? `已经生了${[s.normalSons ? `${CN[s.normalSons]}个儿子` : '', s.normalDaughters ? `${CN[s.normalDaughters]}个女儿` : ''].filter(Boolean).join('和')}，${kids > 1 ? '全都' : ''}色觉正常` : '还没有孩子'}。`,
    ];
    return {
      id: 'pedigree',
      title: '伴性遗传',
      domain: '遗传概率',
      points: 12,
      prompt: `红绿色盲是伴 X 染色体的隐性遗传病。下面是一个家系的情况（不考虑基因突变；生男生女的概率各为 1/2；从家系外面嫁娶进来的人，除非写明患病，否则都不带致病基因）：\n${lines.join('\n')}\n问：${ASK[s.ask]}\n可以简要写出推导过程，但最后一行必须是：答案: <最简分数>（例如 答案: 3/20）`,
      answer: String(answer),
      check: fracCheck(answer),
      spec: s,
    };
  });
}

// ── 5. 禁区寻路 ───────────────────────────────────────────────────────────────

/** 四种操作；乘法的花费每次出题都不同。 */
export const stepOps = (cost2, cost3) => [
  { label: '加 1', cost: 1, f: (v) => v + 1 },
  { label: '减 1', cost: 1, f: (v) => v - 1 },
  { label: '乘以 2', cost: cost2, f: (v) => v * 2 },
  { label: '乘以 3', cost: cost3, f: (v) => v * 3 },
];

/** 花费最小的走法（按花费从小到大逐个确定）。走不到返回 null。 */
function cheapest(start, target, forbidden, cap, ops) {
  const cost = new Array(cap + 1).fill(Infinity);
  const prev = new Array(cap + 1).fill(-1);
  const done = new Array(cap + 1).fill(false);
  cost[start] = 0;
  for (;;) {
    let v = -1;
    for (let k = 0; k <= cap; k++) if (!done[k] && cost[k] < Infinity && (v < 0 || cost[k] < cost[v])) v = k;
    if (v < 0) return null;
    if (v === target) break;
    done[v] = true;
    for (const op of ops) {
      const w = op.f(v);
      if (w < 0 || w > cap || forbidden.includes(w) || cost[v] + op.cost >= cost[w]) continue;
      cost[w] = cost[v] + op.cost;
      prev[w] = v;
    }
  }
  const path = [];
  for (let v = target; v >= 0; v = prev[v]) path.unshift(v);
  return { cost: cost[target], path };
}

export function forbiddenSteps(rng) {
  const cap = 300;
  return attempt((relaxed) => {
    const start = rng.int(2, 9);
    const target = rng.int(61, 269);
    const [cost2, cost3] = [rng.int(2, 3), rng.int(3, 5)];
    const ops = stepOps(cost2, cost3);
    const free = cheapest(start, target, [], cap, ops);
    if (!free || free.path.length < 6) return null;
    // 每次都把"当前最省的路线"上的一个中间数设为禁区：三个禁区个个都挡在路上
    const forbidden = [];
    for (let i = 0; i < 3; i++) {
      const cur = cheapest(start, target, forbidden, cap, ops);
      const inner = cur ? cur.path.slice(1, -1).filter((v) => !forbidden.includes(v)) : [];
      if (!inner.length) return null;
      forbidden.push(rng.pick(inner));
    }
    const res = cheapest(start, target, forbidden, cap, ops);
    if (!res || res.path.length < 7 || res.path.length > 15) return null;
    if (!relaxed && res.cost <= free.cost) return null;
    forbidden.sort((a, b) => a - b);
    return {
      id: 'steps',
      title: '禁区寻路',
      domain: '状态搜索',
      points: 10,
      prompt: `从整数 ${start} 出发，每一步可以做下面四种操作之一，各有花费：加 1（花 1 枚金币）、减 1（花 1 枚金币）、乘以 2（花 ${cost2} 枚金币）、乘以 3（花 ${cost3} 枚金币）。任何时刻数值都必须在 0 到 ${cap} 之间，而且不允许等于 ${forbidden[0]}、${forbidden[1]} 或 ${forbidden[2]}（这三个数是禁区，中间结果不能落在上面）。\n要恰好得到 ${target}，最少一共要花多少枚金币？${TAIL}`,
      answer: String(res.cost),
      check: intCheck(res.cost),
      spec: { start, target, forbidden, cap, cost2, cost3 },
    };
  });
}

export { Frac };
