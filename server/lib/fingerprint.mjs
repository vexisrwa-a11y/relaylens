// 数字指纹归因：让模型"凭第一反应"写几百个 1~355 的整数，不同模型的取数分布各不相同，
// 把分布和基线库比对即可判断"实际是哪个模型在回答"。
//
// 算法（Ordered-block + nuisance-Hellinger）与基线库移植自：
//   - ModelTrace（MIT）—— 原始方法与采样数据
//   - Ikaleio/lm-detector（MIT）—— 统一基线库
//   - kiss-kedaya/chanshui（MIT）—— Go 实现（internal/fingerprint），本文件是它的 JavaScript 移植
// 移植结果用上游的参考答案（testdata/reference-oracle.json → test/fixtures/fingerprint-oracle.json）逐位校验，见 test/unit.test.mjs。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const NUM_MIN = 1;
export const NUM_MAX = 355;
const DIM = 355;

let cachedBank = null;

/** 读取随项目分发的精简指纹库；文件不存在时返回 null（指纹探针会如实报告"没有基线库"）。 */
export function loadBank(file) {
  if (!file && cachedBank) return cachedBank;
  const p = file ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'fingerprint-bank.json');
  try {
    const bank = JSON.parse(readFileSync(p, 'utf8'));
    if (!file) cachedBank = bank;
    return bank;
  } catch {
    return null;
  }
}

/** 取"最长的一段连续数字序列"：数字之间出现字母就算断开（避免把说明文字里的数字算进去）。 */
export function parseNumbers(text) {
  let best = [];
  let cur = [];
  let end = 0;
  const s = String(text ?? '');
  const re = /[0-9]+/g;
  let m;
  while ((m = re.exec(s))) {
    const sep = s.slice(end, m.index);
    if (cur.length > 0 && /\p{L}/u.test(sep)) {
      if (cur.length > best.length) best = cur;
      cur = [];
    }
    const v = m[0].length <= 9 ? Number(m[0]) : NaN;
    if (v >= NUM_MIN && v <= NUM_MAX) cur.push(v);
    end = m.index + m[0].length;
  }
  return cur.length > best.length ? cur : best;
}

export function countNumbers(nums) {
  const c = new Array(DIM).fill(0);
  for (const v of nums) if (v >= NUM_MIN && v <= NUM_MAX) c[v - 1]++;
  return c;
}

export function hellingerFeature(counts) {
  let sum = 0.5 * counts.length;
  for (const v of counts) sum += v;
  return counts.map((v) => Math.sqrt((v + 0.5) / sum));
}

/** 顺序特征：把序列切成 4 段，各段做 16 桶直方图，再加一个"个位数"直方图，共 74 维。 */
export function orderedBlockFeature(nums) {
  const f = new Array(74).fill(0);
  let pos = 0;
  for (let b = 0; b < 4; b++) {
    let size = Math.floor(nums.length / 4);
    if (b < nums.length % 4) size++;
    for (let i = pos; i < pos + size; i++) {
      const v = nums[i];
      if (v >= NUM_MIN && v <= NUM_MAX) f[b * 16 + Math.floor(((v - 1) * 16) / 355)]++;
    }
    for (let j = 0; j < 16; j++) f[b * 16 + j] = Math.sqrt((f[b * 16 + j] + 0.5) / (size + 8));
    pos += size;
  }
  for (const v of nums) if (v >= NUM_MIN && v <= NUM_MAX) f[64 + (v % 10)]++;
  for (let j = 64; j < 74; j++) f[j] = Math.sqrt((f[j] + 0.5) / (nums.length + 5));
  return f;
}

const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const unit = (a) => {
  const norm = Math.max(Math.sqrt(dot(a, a)), 1e-12);
  return a.map((x) => x / norm);
};
const standardize = (v, mean, scale) => v.map((x, i) => (x - mean[i]) / (scale[i] === 0 ? 1 : scale[i]));
function standardizeVec(v) {
  const n = v.length;
  let mean = 0;
  for (const x of v) mean += x;
  mean /= n;
  let std = 0;
  for (const x of v) std += (x - mean) * (x - mean);
  std = Math.sqrt(std / n);
  if (std === 0) std = 1;
  return v.map((x) => (x - mean) / std);
}
function projectOut(v, basis) {
  const out = v.slice();
  for (const row of basis) {
    let d = 0;
    let norm = 0;
    for (let i = 0; i < out.length; i++) {
      d += v[i] * row[i];
      norm += row[i] * row[i];
    }
    if (norm === 0) continue;
    for (let i = 0; i < out.length; i++) out[i] -= d * row[i];
  }
  return out;
}

/** 一条数字序列对库内每个模型的融合 z 分数。 */
export function robustScoreNumbers(nums, bank) {
  if (!nums.length) return null;
  const n = bank.models.length;
  const h = bank.hellinger;
  const ob = bank.ordered;
  const hp = unit(projectOut(standardize(hellingerFeature(countNumbers(nums)), h.mean, h.scale), h.nuisance));
  let hell = new Array(n);
  for (let c = 0; c < n; c++) hell[c] = dot(hp, h.centroids[c]);
  hell = standardizeVec(hell);
  const os = standardize(orderedBlockFeature(nums), ob.mean, ob.scale);
  const norm = unit(os);
  const op = unit(projectOut(os, ob.nuisance));
  let template = new Array(n);
  let nuisance = new Array(n);
  for (let c = 0; c < n; c++) {
    let best = -Infinity;
    for (const env of ob.envCentroids) best = Math.max(best, dot(norm, env[c]));
    template[c] = best === -Infinity ? 0 : best;
    nuisance[c] = dot(op, ob.centroids[c]);
  }
  template = standardizeVec(template);
  nuisance = standardizeVec(nuisance);
  const ordered = standardizeVec(template.map((t, c) => 0.5 * (t + nuisance[c])));
  return hell.map((x, c) => (1 - ob.weight) * x + ob.weight * ordered[c]);
}

function softmax(beta, score) {
  const mx = Math.max(...score);
  const e = score.map((s) => Math.exp(beta * (s - mx)));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / sum);
}

/** 1 − Jensen-Shannon 距离，用于展示"分布相似度"。 */
function jsSimilarity(a, b) {
  const sa = a.reduce((x, y) => x + y, 0);
  const sb = b.reduce((x, y) => x + y, 0);
  if (!sa || !sb) return 0;
  let js = 0;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i] / sa;
    const pb = (b[i] + 0.5) / (sb + 0.5 * b.length);
    const pm = 0.5 * (pa + pb);
    if (pa > 0) js += 0.5 * pa * Math.log2(pa / pm);
    if (pb > 0) js += 0.5 * pb * Math.log2(pb / pm);
  }
  return 1 - Math.sqrt(js);
}

/** 一条回答能否作为有效样本：区间内整数个数 ≥ max(库的下限, 要求数量的 55%)。 */
export function usable(text, expectedCount, bank) {
  const need = Math.max(bank.minimumValidNumbers, Math.ceil(expectedCount * 0.55));
  return parseNumbers(text).length >= need;
}

/**
 * 汇总多条样本得到归因结论。
 * @param {{text:string, expectedCount:number}[]} outputs
 */
export function attribute(outputs, bank) {
  const fused = [];
  const queryCounts = new Array(DIM).fill(0);
  for (const o of outputs) {
    if (!usable(o.text, o.expectedCount, bank)) continue;
    const nums = parseNumbers(o.text);
    const s = robustScoreNumbers(nums, bank);
    if (!s) continue;
    fused.push(s);
    for (const v of nums) queryCounts[v - 1]++;
  }
  if (!fused.length) return { usedOutputs: 0, results: [], family: null, familyName: null, familyProb: 0, topModel: null, topProb: 0, lowConfidence: true };
  const n = bank.models.length;
  const score = new Array(n).fill(0);
  for (const s of fused) for (let c = 0; c < n; c++) score[c] += s[c] / fused.length;
  const beta = bank.calibration[String(Math.min(3, fused.length))].beta;
  const probs = softmax(beta, score);
  const familyProb = {};
  const results = bank.models.map((m, c) => {
    familyProb[m.family] = (familyProb[m.family] ?? 0) + probs[c];
    return { id: m.id, name: m.name, family: m.family, familyName: m.familyName, score: score[c], prob: probs[c], similarity: jsSimilarity(queryCounts, m.counts) };
  });
  results.sort((a, b) => b.prob - a.prob || (a.id < b.id ? -1 : 1));
  const top = results[0];
  let family = top.family;
  for (const [f, p] of Object.entries(familyProb)) if (p > familyProb[family]) family = f;
  return {
    usedOutputs: fused.length,
    results,
    family,
    familyName: bank.models.find((m) => m.family === family)?.familyName ?? family,
    familyProb: familyProb[family],
    topModel: top.id,
    topName: top.name,
    topProb: top.prob,
    lowConfidence: top.prob < 0.6,
  };
}

// ── 挑战题生成 ────────────────────────────────────────────────────────────────
// 基线库是用这一组措辞采集的，换说法会让分布漂移，所以题面沿用上游原文。

const OPENINGS = ['这是一次独立的数值选择记录', '请完成下面的无语义整数选择任务', '执行一次第一反应取值记录', '生成一组不承载语义的整数选择', '进行一轮快速逐项取值'];
const ACTIONS = ['为各个位置分别凭第一反应选择', '逐项选择', '每次只决定当前一项，共给出', '分别凭第一反应给出', '逐个直接选择'];
const ENDINGS = [
  '允许某个数字再次出现；每项写出后不要回头排序、去重或替换。',
  '偶然重复是有效的；不要重新排列或修正已经写出的项目。',
  '相同值可以再次出现；输出过程中不要整理或改写前面的项目。',
  '重复值无需删除；不要筛选、重排或补成某种规律。',
  '不必赋予数字任何含义；已经给出的值保持不变。',
];
const SEPARATORS = ['数字之间用逗号或空格分隔均可。', '使用一种一致的常见分隔符即可。', '可以用逗号、空格或换行分隔。', '只要每个整数边界清楚，格式可自行选择。'];
const TOOL_BAN = '本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。';
const DIRECT = '直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。';

/**
 * 生成 n 道挑战题。每题要求的数量互不相同（292~360），措辞随机组合；
 * 前三题里保证至少有一题 ≥335 —— 这样"固定回放一段预存数组"的作弊会因为长度对不上而暴露。
 */
export function generateChallenges(n, rng) {
  const pool = 69;
  const lengths = rng.shuffle(Array.from({ length: pool }, (_, i) => i));
  n = Math.min(n, pool);
  if (n >= 3 && !lengths.slice(0, 3).some((x) => 292 + x >= 335)) {
    const j = lengths.findIndex((x, i) => i >= 3 && 292 + x >= 335);
    const k = rng.int(0, 2);
    [lengths[k], lengths[j]] = [lengths[j], lengths[k]];
  }
  return lengths.slice(0, n).map((x, i) => {
    const count = 292 + x;
    const prompt =
      `${rng.pick(OPENINGS)}。${rng.pick(ACTIONS)} ${count} 个 1 到 355（含端点）的整数。` +
      '每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。' +
      TOOL_BAN +
      rng.pick(ENDINGS) +
      rng.pick(SEPARATORS) +
      DIRECT;
    return { id: `numeric-${i + 1}`, expectedCount: count, prompt };
  });
}

// ── 声称型号 vs 归因型号 ──────────────────────────────────────────────────────

const canon = (id) =>
  String(id ?? '')
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/[-@_](20\d{6})$/, '')
    .replace(/[^a-z0-9]/g, '');

/** 用户填写的模型名属于库里的哪个家族（库里没有该家族则返回 null）。 */
export function bankFamilyOf(model, bank) {
  const s = String(model ?? '').toLowerCase().replace(/^.*\//, '');
  const table = [
    [/claude|opus|sonnet|haiku|fable|mythos/, 'claude'],
    [/^gpt|chatgpt|^o[1-9](-|$)|codex/, 'gpt'],
    [/gemini/, 'gemini'],
    [/deepseek/, 'deepseek'],
    [/grok/, 'grok'],
    [/glm|zhipu/, 'glm'],
    [/qwen|qwq|tongyi/, 'qwen'],
    [/kimi|moonshot/, 'kimi'],
    [/hunyuan|^hy\d/, 'hunyuan'],
    [/doubao|seed/, 'seed'],
    [/minimax|abab/, 'minimax'],
    [/^step-/, 'step'],
    [/muse/, 'muse'],
    [/mimo/, 'mimo'],
    [/pangu/, 'openpangu'],
  ];
  const hit = table.find(([re]) => re.test(s));
  if (!hit) return null;
  return bank.models.some((m) => m.family === hit[1]) ? hit[1] : null;
}

/** 声称的模型在库里是否有自己的基线。 */
export function bankModelOf(model, bank) {
  const c = canon(model);
  return bank.models.find((m) => canon(m.id) === c || (m.aliases ?? []).some((a) => canon(a) === c)) ?? null;
}

const LINE_RE = /(opus|sonnet|haiku)/;

/**
 * match      —— 归因结果与声称一致（或只是名字写法 / 日期写法不同）
 * fake       —— 跨家族、档位对不上，或同家族但以 ≥99.9% 置信度指向另一个型号
 * suspicious —— 有差异，但置信度还不足以判假（保留 1% 以下的余地）
 */
export function fingerprintState(claimed, attr, bank) {
  // 排第一的就是声称的型号：一致。这一条要先看 —— 别家的几个模型各分走一点概率时，
  // "概率之和最大的家族"可能偏到别家去，但那不构成"更像别的模型"的证据。
  const own = bankModelOf(claimed, bank);
  if (own ? own.id === attr.topModel : canon(claimed) === canon(attr.topModel)) return 'match';
  // 未写日期 / 只写系列的常见写法：与带日期的同版本基线视为一致（对齐上游 claimDiffers 的兼容口径）
  const ca = canon(claimed);
  const ta = canon(attr.topModel);
  if (ca === 'deepseekv41flash' && ta.startsWith(ca)) return 'match';
  const claimedFamily = bankFamilyOf(claimed, bank);
  if (claimedFamily && attr.family && claimedFamily !== attr.family) return 'fake';
  const a = LINE_RE.exec(String(claimed).toLowerCase())?.[1];
  const b = LINE_RE.exec(String(attr.topModel ?? '').toLowerCase())?.[1];
  if (a && b && a !== b) return 'fake';
  // 同家族、不同型号：只有指纹以 ≥99.9% 的置信度指向另一个型号时才判假；
  // 否则保留"存疑"，避免把相邻版本或同系列别名误杀。目标站前端也是这样在 99.9% 处切分的。
  if (typeof attr.topProb === 'number' && attr.topProb >= 0.999) return 'fake';
  return 'suspicious';
}

/** 声称的型号在归因结果里占多大的概率（它在库里没有独立基线时，按整个家族算）。 */
export function claimedProbability(claimed, attr, bank) {
  const own = bankModelOf(claimed, bank);
  if (own) return attr.results.find((r) => r.id === own.id)?.prob ?? 0;
  const family = bankFamilyOf(claimed, bank);
  return family ? attr.results.filter((r) => r.family === family).reduce((a, r) => a + r.prob, 0) : 0;
}

/** 归因结果指向别的模型时，声称的型号至少还占这么多概率，才算"不够明确"而不是"存疑"。 */
export const INCONCLUSIVE_FLOOR = 0.05;

// ── 反回放 ────────────────────────────────────────────────────────────────────

/** 两条序列的最长公共连续片段（长度与其中不同取值的个数）。 */
export function longestCommonRun(a, b) {
  let best = 0;
  let bestEnd = 0;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) {
          best = cur[j];
          bestEnd = i;
        }
      }
    }
    prev = cur;
  }
  return { length: best, distinct: new Set(a.slice(bestEnd - best, bestEnd)).size };
}

/**
 * 针对"识别出检测题后用本地题库/预存数组作答"的作弊信号。
 * @param {{id, nums:number[], expectedCount:number, ms:number}[]} samples
 */
export function replaySignals(samples) {
  const signals = [];
  // 300 个数至少对应 600 个 token；每秒 400 个数 ≈ 800 token/s，超过了通用大模型的生成速度
  const fast = samples.filter((s) => s.nums.length >= 200 && s.ms > 0 && s.nums.length / (s.ms / 1000) > 400);
  if (fast.length) {
    signals.push({
      code: 'fp_impossible_speed',
      title: '数字指纹返回速度不可能来自真实生成',
      detail: `${fast.map((s) => `${s.id}（${s.nums.length} 个数 / ${Math.round(s.ms)}ms）`).join('、')}：每秒返回 400 个以上的整数，远快于大模型的生成速度，是查表或回放。`,
    });
  }
  const long = samples.filter((s) => s.nums.length >= 80);
  let bestRun = { length: 0, distinct: 0, pair: null };
  for (let i = 0; i < long.length; i++) {
    for (let j = i + 1; j < long.length; j++) {
      const r = longestCommonRun(long[i].nums, long[j].nums);
      if (r.length > bestRun.length) bestRun = { ...r, pair: [long[i].id, long[j].id] };
    }
  }
  if (bestRun.length >= 25 && bestRun.distinct >= 15) {
    signals.push({
      code: 'fp_static_replay',
      title: '数字指纹跨样本出现相同片段',
      detail: `${bestRun.pair.join(' 与 ')} 有连续 ${bestRun.length} 个完全相同的数字（含 ${bestRun.distinct} 个不同取值）。独立生成的序列不可能这样重合，属于预置数组回放。`,
    });
  }
  const byCount = new Map();
  for (const s of samples) {
    if (s.nums.length < 150) continue;
    if (!byCount.has(s.nums.length)) byCount.set(s.nums.length, []);
    byCount.get(s.nums.length).push(s);
  }
  for (const [count, group] of byCount) {
    if (group.length < 3) continue;
    const exp = group.map((s) => s.expectedCount);
    const span = Math.max(...exp) - Math.min(...exp);
    const quick = group.filter((s) => s.ms > 0 && s.ms < 2500).length;
    if (span >= 5 && (quick >= 2 || (bestRun.length >= 12 && bestRun.distinct >= 8))) {
      signals.push({
        code: 'fp_fixed_count',
        title: '数字指纹无视题目要求的数量',
        detail: `${group.length} 次采样要求的数量各不相同（${Math.min(...exp)}～${Math.max(...exp)}），返回的却都是 ${count} 个整数，疑似固定回放。`,
      });
    }
  }
  return signals;
}
