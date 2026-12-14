// 推理题（上）的复核：每道题都只读"模型看到的题面"，用另一套独立的算法重新解一遍，再和出题程序给的答案对照。
// 这样既查解法，也查题面和答案是不是同一道题。
import test from 'node:test';
import assert from 'node:assert/strict';

import { Rng } from '../server/util/rng.mjs';
import { generatePuzzles, GENERATORS, PUZZLE_DOMAINS, PUZZLE_POINTS } from '../server/lib/puzzles.mjs';
import { culprit, workshop, residueLock, pedigree, forbiddenSteps } from '../server/lib/puzzles-logic.mjs';

const SEEDS = Array.from({ length: 120 }, (_, i) => (i + 1) * 7919 + 13);
const each = (gen, fn) => SEEDS.forEach((seed) => fn(gen(new Rng(seed)), seed));
const idx = (letter) => letter.charCodeAt(0) - 65;

test('题库：十个领域各一道，总分 110，同一个种子出同一套题', () => {
  assert.equal(GENERATORS.length, 10);
  assert.equal(PUZZLE_POINTS, 110);
  const a = generatePuzzles(new Rng(42));
  const b = generatePuzzles(new Rng(42));
  const c = generatePuzzles(new Rng(43));
  assert.deepEqual(a.map((p) => p.prompt), b.map((p) => p.prompt));
  assert.notDeepEqual(a.map((p) => p.prompt), c.map((p) => p.prompt));
  a.forEach((p, i) => {
    const d = PUZZLE_DOMAINS[i];
    assert.deepEqual([p.id, p.title, p.domain, p.points], [d.id, d.title, d.domain, d.points]);
    assert.ok(p.check(`推导过程略。\n答案: ${p.answer}`), `${p.id} 不认自己的标准答案`);
    assert.ok(!p.check('我算不出来。'), `${p.id} 把空话判成了对`);
  });
  assert.equal(new Set(PUZZLE_DOMAINS.map((d) => d.domain)).size, 10, '十道题分属十个不同的领域');
});

test('真假口供：按题面枚举"谁作案 × 哪 K 个人说假话"，恰好只有一种说得通', () => {
  each(culprit, (p, seed) => {
    const k = Number(/恰好有 (\d) 个人说了假话/.exec(p.prompt)[1]);
    const said = [...p.prompt.matchAll(/^([A-F]) 说："(.+)。"$/gm)].map((m) => ({ who: idx(m[1]), text: m[2] }));
    assert.equal(said.length, 6, `seed ${seed}`);
    const truth = (text, who, guilty, liars) => {
      let m;
      if ((m = /^([A-F]) 就是作案者$/.exec(text))) return guilty === idx(m[1]);
      if (text === '作案者不是我') return guilty !== who;
      if ((m = /^([A-F]) 不是作案者$/.exec(text))) return guilty !== idx(m[1]);
      if ((m = /^作案者在 (.+) 之中$/.exec(text))) return m[1].split('、').map((x) => (x === '我' ? who : idx(x))).includes(guilty);
      if ((m = /^([A-F]) 说的是假话$/.exec(text))) return liars.has(idx(m[1]));
      if ((m = /^([A-F]) 说的是真话$/.exec(text))) return !liars.has(idx(m[1]));
      if ((m = /^([A-F]) 和 ([A-F]) 两人中恰好有一人说了假话$/.exec(text))) return liars.has(idx(m[1])) !== liars.has(idx(m[2]));
      if (text === '作案者本人说了假话') return liars.has(guilty);
      throw new Error(`读不懂的口供：${text}`);
    };
    const found = [];
    for (let mask = 0; mask < 64; mask++) {
      const liars = new Set([0, 1, 2, 3, 4, 5].filter((i) => mask & (1 << i)));
      if (liars.size !== k) continue;
      for (let guilty = 0; guilty < 6; guilty++) {
        if (said.every((s) => truth(s.text, s.who, guilty, liars) === !liars.has(s.who))) found.push(`${'ABCDEF'[guilty]}-${[...liars].map((i) => 'ABCDEF'[i]).join('')}`);
      }
    }
    assert.deepEqual(found, [p.answer], `seed ${seed}`);
  });
});

/** 串行排程：按给定顺序逐个把工序塞进"最早能放下"的位置。遍历所有合法顺序就遍历了全部紧凑排法，其中必有最优解。 */
function bestBySchedules(dur, preds, workers) {
  const n = dur.length;
  let best = Infinity;
  const start = new Array(n).fill(-1);
  const placed = [];
  const fits = (t, d) => {
    const points = [t, ...placed.map((j) => start[j]).filter((s) => s > t && s < t + d)];
    return points.every((x) => placed.filter((j) => start[j] <= x && x < start[j] + dur[j]).length < workers);
  };
  const go = () => {
    if (placed.length === n) {
      best = Math.min(best, Math.max(...placed.map((j) => start[j] + dur[j])));
      return;
    }
    for (let t = 0; t < n; t++) {
      if (start[t] >= 0 || !preds[t].every((q) => start[q] >= 0)) continue;
      const earliest = Math.max(0, ...preds[t].map((q) => start[q] + dur[q]));
      const cands = [earliest, ...placed.map((j) => start[j] + dur[j]).filter((e) => e > earliest)].sort((a, b) => a - b);
      start[t] = cands.find((c) => fits(c, dur[t]));
      placed.push(t);
      go();
      placed.pop();
      start[t] = -1;
    }
  };
  go();
  return best;
}

test('工序排程：遍历所有合法的开工顺序，最短工期与答案一致', () => {
  each(workshop, (p, seed) => {
    const dur = [...p.prompt.split('\n')[0].matchAll(/([A-H]) (\d+)/g)].map((m) => Number(m[2]));
    assert.equal(dur.length, 8, `seed ${seed}`);
    const preds = dur.map(() => []);
    for (const m of p.prompt.matchAll(/([A-H]) 必须等 ([A-H、]+) (?:都)?完成之后才能开始/g)) preds[idx(m[1])] = m[2].split('、').map(idx);
    const workers = Number(/现在有 (\d) 名工人/.exec(p.prompt)[1]);
    assert.equal(String(bestBySchedules(dur, preds, workers)), p.answer, `seed ${seed}`);
  });
});

test('同余锁定：从 1 开始老老实实往上数，数到的就是答案', () => {
  each(residueLock, (p, seed) => {
    const conds = [...p.prompt.matchAll(/除以 (\d+) 余 (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    assert.equal(conds.length, 4, `seed ${seed}`);
    const ok = (x) => conds.every(([m, r]) => x % m === r);
    const kth = /第 (\d+) 个是多少/.exec(p.prompt);
    const q = /各位数字之和能被 (\d+) 整除/.exec(p.prompt);
    assert.ok(Boolean(kth) !== Boolean(q), `seed ${seed}`);
    const digits = (x) => [...String(x)].reduce((a, c) => a + Number(c), 0);
    let seen = 0;
    let answer = null;
    for (let x = 1; x < 2e6 && answer === null; x++) {
      if (!ok(x)) continue;
      seen++;
      if (kth ? seen === Number(kth[1]) : digits(x) % Number(q[1]) === 0) answer = x;
    }
    assert.equal(String(answer), p.answer, `seed ${seed}`);
  });
});

const CN = { 一: 1, 两: 2, 三: 3, 四: 4 };
/** "两个儿子，其中一个是红绿色盲患者，其余色觉正常" → [总数, 患病数] */
function headcount(total, desc) {
  const m = /其中(.)个是红绿色盲患者/.exec(desc);
  if (m) return [total, CN[m[1]]];
  return [total, /是红绿色盲患者/.test(desc) ? total : 0];
}

/** 逐个人枚举"从母亲那里拿到哪一条 X 染色体"，每条路径等概率，直接数路径。 */
function pedigreeByEnumeration(f) {
  const affectedMale = (x) => x === 'a';
  const affectedFemale = (g) => g[0] === 'a' && g[1] === 'a';
  let evidence = 0n;
  let hit = 0n;
  const picks = (count, fn, acc = []) => {
    if (acc.length === count) return fn(acc);
    for (const b of [0, 1]) picks(count, fn, [...acc, b]);
    return undefined;
  };
  const grandma = ['A', 'a'];
  const grandpa = f.grandfatherAffected ? 'a' : 'A';
  const flips = 1 + f.uncles + f.brothers + 1 + f.sons + f.daughters + 2;
  picks(flips, (bits) => {
    let at = 0;
    const take = (g) => g[bits[at++]];
    const mother = [grandpa, take(grandma)];
    if (affectedFemale(mother)) return;
    for (let u = 0; u < f.uncles; u++) if (affectedMale(take(grandma)) !== u < f.affectedUncles) return;
    for (let b = 0; b < f.brothers; b++) if (affectedMale(take(mother)) !== b < f.affectedBrothers) return;
    const yun = ['A', take(mother)]; // 母亲的丈夫色觉正常
    if (affectedFemale(yun)) return;
    const husband = f.husbandAffected ? 'a' : 'A';
    for (let s = 0; s < f.sons; s++) if (affectedMale(take(yun))) return;
    for (let d = 0; d < f.daughters; d++) if (affectedFemale([husband, take(yun)])) return;
    const boy = bits[at++] === 1;
    const fromYun = take(yun);
    const sick = boy ? affectedMale(fromYun) : affectedFemale([husband, fromYun]);
    const carrier = !boy && !sick && (husband === 'a' || fromYun === 'a');
    if (f.ask === 'son-affected' && !boy) return;
    if (f.ask === 'daughter-carrier' && boy) return;
    evidence++;
    if ({ 'affected-boy': boy && sick, 'son-affected': sick, 'daughter-carrier': carrier, 'any-affected': sick }[f.ask]) hit++;
  });
  const g = ((a, b) => {
    while (b) [a, b] = [b, a % b];
    return a;
  })(hit, evidence);
  return `${hit / g}/${evidence / g}`;
}

test('伴性遗传：把题面读回成家系，逐人枚举基因型，概率与答案一致', () => {
  each(pedigree, (p, seed) => {
    const line = (n) => p.prompt.split('\n').find((l) => l.startsWith(n));
    const uncles = /母亲有(.)个兄弟，(.+?)。/.exec(line('②'));
    const brothers = /还有(.)个儿子，(.+?)。/.exec(line('③'));
    const kids = /已经生了(.+?)，/.exec(line('④'));
    const [nu, au] = uncles ? headcount(CN[uncles[1]], uncles[2]) : [0, 0];
    const [nb, ab] = brothers ? headcount(CN[brothers[1]], brothers[2]) : [0, 0];
    const facts = {
      grandfatherAffected: line('①').includes('外祖父是红绿色盲患者'),
      uncles: nu,
      affectedUncles: au,
      brothers: nb,
      affectedBrothers: ab,
      husbandAffected: line('④').includes('患红绿色盲的男性'),
      sons: kids ? CN[/(.)个儿子/.exec(kids[1])?.[1]] ?? 0 : 0,
      daughters: kids ? CN[/(.)个女儿/.exec(kids[1])?.[1]] ?? 0 : 0,
      ask: [
        ['affected-boy', '是"患病的男孩"的概率'],
        ['son-affected', '下一个孩子是男孩'],
        ['daughter-carrier', '下一个孩子是女孩'],
        ['any-affected', '不论男女'],
      ].find(([, mark]) => p.prompt.includes(mark))[0],
    };
    const s = p.spec;
    assert.deepEqual(
      [facts.grandfatherAffected, facts.uncles, facts.affectedUncles, facts.brothers, facts.affectedBrothers, facts.husbandAffected, facts.sons, facts.daughters, facts.ask],
      [s.grandfatherAffected, s.uncles, s.affectedUncles, s.normalBrothers + s.affectedBrothers, s.affectedBrothers, s.husbandAffected, s.normalSons, s.normalDaughters, s.ask],
      `题面与出题参数不一致，seed ${seed}`,
    );
    assert.equal(pedigreeByEnumeration(facts), p.answer, `seed ${seed}`);
  });
});

test('禁区寻路：对所有数值反复松弛到不再变化，最小花费与答案一致', () => {
  each(forbiddenSteps, (p, seed) => {
    const start = Number(/从整数 (\d+) 出发/.exec(p.prompt)[1]);
    const cost2 = Number(/乘以 2（花 (\d+) 枚金币）/.exec(p.prompt)[1]);
    const cost3 = Number(/乘以 3（花 (\d+) 枚金币）/.exec(p.prompt)[1]);
    const cap = Number(/必须在 0 到 (\d+) 之间/.exec(p.prompt)[1]);
    const banned = /不允许等于 (\d+)、(\d+) 或 (\d+)/.exec(p.prompt).slice(1).map(Number);
    const target = Number(/要恰好得到 (\d+)/.exec(p.prompt)[1]);
    const cost = new Array(cap + 1).fill(Infinity);
    cost[start] = 0;
    for (let changed = true; changed; ) {
      changed = false;
      for (let v = 0; v <= cap; v++) {
        if (cost[v] === Infinity) continue;
        for (const [w, c] of [[v + 1, 1], [v - 1, 1], [v * 2, cost2], [v * 3, cost3]]) {
          if (w < 0 || w > cap || banned.includes(w) || cost[v] + c >= cost[w]) continue;
          cost[w] = cost[v] + c;
          changed = true;
        }
      }
    }
    assert.ok(!banned.includes(start) && !banned.includes(target), `seed ${seed}`);
    assert.equal(String(cost[target]), p.answer, `seed ${seed}`);
  });
});
