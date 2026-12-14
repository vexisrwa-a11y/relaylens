// 推理题：十个领域各出一道，全部参数化、现场出题、由程序算出唯一的标准答案。
// 题目没有固定题库可背；每道题都需要多步精确推理，小模型冒充旗舰模型时在这里最容易露怯。
// 出题与解题的代码在 puzzles-logic.mjs / puzzles-optim.mjs；test/puzzles.test.mjs 用另一套独立算法逐题复核答案。
import { culprit, workshop, residueLock, pedigree, forbiddenSteps } from './puzzles-logic.mjs';
import { candyLine, socks, candyRing, bridge, stones } from './puzzles-optim.mjs';

/** 出题顺序即报告里的 Q1～Q10。 */
export const GENERATORS = [culprit, workshop, residueLock, pedigree, forbiddenSteps, candyLine, socks, candyRing, bridge, stones];

/**
 * 十个领域的清单（顺序与出题一致）。id、标题、分值与随机数无关，文档和首页直接引用这里。
 * @type {{id: string, title: string, domain: string, points: number}[]}
 */
export const PUZZLE_DOMAINS = [
  { id: 'culprit', title: '真假口供', domain: '逻辑推断', points: 10 },
  { id: 'workshop', title: '工序排程', domain: '调度优化', points: 12 },
  { id: 'residue', title: '同余锁定', domain: '数论', points: 10 },
  { id: 'pedigree', title: '伴性遗传', domain: '遗传概率', points: 12 },
  { id: 'steps', title: '禁区寻路', domain: '状态搜索', points: 10 },
  { id: 'candy', title: '分糖果', domain: '序列优化', points: 10 },
  { id: 'socks', title: '抽屉配对', domain: '抽屉原理', points: 10 },
  { id: 'ring', title: '环形分糖', domain: '约束优化', points: 12 },
  { id: 'bridge', title: '限时过桥', domain: '方案搜索', points: 12 },
  { id: 'stones', title: '取子博弈', domain: '组合博弈', points: 12 },
];

export const PUZZLE_POINTS = PUZZLE_DOMAINS.reduce((a, d) => a + d.points, 0);

/**
 * @param {import('../util/rng.mjs').Rng} rng
 * @returns {{id: string, title: string, domain: string, points: number, prompt: string, answer: string, check: (text: string) => boolean, spec: object}[]}
 */
export function generatePuzzles(rng) {
  // 每道题用各自分叉出来的随机源：改动某一道题的出题逻辑，不会连带改变其它题
  return GENERATORS.map((gen, i) => gen(rng.fork(PUZZLE_DOMAINS[i].id)));
}
