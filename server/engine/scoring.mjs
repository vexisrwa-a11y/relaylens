// 评分、结论与对照组比较。
//
// 设计原则（多数来自参考项目踩过的坑）：
//   - "没测出来"不等于"没通过"：上游临时故障的探针记为"未完成"，只降低覆盖率，不扣分。
//   - "仅记录"的探针（没有官方基线）不参与评分。
//   - 分数是加权平均，一个硬伤可能被一堆通过项淹没。所以另设"结论"一层：
//     只要有确凿的掺水证据，结论直接定为高风险，分数同时封顶，二者不会互相矛盾。
//   - 配了官方对照组时，以对照组的实际行为为准：对照组也这样，就不算中转站的问题。
import { DIMENSIONS, VERDICTS, gradeOf } from './defs.mjs';

const sumTokens = (list) => list.reduce((a, p) => ({ input: a.input + (p.tokens?.input ?? 0), output: a.output + (p.tokens?.output ?? 0), ms: a.ms + (p.durationMs ?? 0) }), { input: 0, output: 0, ms: 0 });

const JUDGED = new Set(['pass', 'warn', 'fail']);
const DEFAULT_VALUE = { pass: 1, warn: 0.5, fail: 0 };
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/** 探针结果在评分里的取值（0..1），不参与评分时返回 null。 */
export function probeValue(p) {
  if (!JUDGED.has(p.status) || p.excused) return null;
  return clamp01(typeof p.score === 'number' ? p.score : DEFAULT_VALUE[p.status]);
}

/**
 * 用对照组校正目标站的结果。
 * 对照组在同一项上也没通过、且目标站不比它差 → 标记为 excused（模型本身的行为，不算中转站的问题）。
 */
export function applyControl(probes, controlProbes) {
  const byId = new Map(controlProbes.map((p) => [p.id, p]));
  const rows = [];
  for (const p of probes) {
    const c = byId.get(p.id);
    if (!c) continue;
    p.control = { status: c.status, summary: c.summary, score: c.score ?? null, metrics: c.metrics ?? {}, art: c.art ?? null };
    const cv = JUDGED.has(c.status) ? clamp01(typeof c.score === 'number' ? c.score : DEFAULT_VALUE[c.status]) : null;
    const tv = JUDGED.has(p.status) ? clamp01(typeof p.score === 'number' ? p.score : DEFAULT_VALUE[p.status]) : null;
    if (tv != null && cv != null && p.status !== 'pass' && c.status !== 'pass' && tv >= cv - 0.1) {
      p.excused = true;
      p.excuseNote = '官方对照组在这一项上表现相同，判定为模型本身的行为，不计为中转站的异常。';
    }
    let relation = 'same';
    if (p.relation) relation = p.relation; // 探针自己比过了（例如绘图对比按精细度的比例判断）
    else if (tv == null || cv == null) relation = p.status === c.status ? 'same' : 'na';
    else if (tv < cv - 0.1) relation = 'worse';
    else if (tv > cv + 0.1) relation = 'better';
    const keys = [...new Set([...Object.keys(p.metrics ?? {}), ...Object.keys(c.metrics ?? {})])];
    const metrics = keys
      .map((k) => ({ key: k, target: p.metrics?.[k] ?? null, control: c.metrics?.[k] ?? null }))
      .map((m) => ({ ...m, same: JSON.stringify(m.target) === JSON.stringify(m.control) }));
    rows.push({ id: p.id, title: p.title, group: p.group, target: p.status, control: c.status, relation, metrics });
  }
  const worse = rows.filter((r) => r.relation === 'worse');
  // 同一套题两边各花了多少：只算两边都跑完了的项目，这样才是"同题同量"的比较
  const both = probes.filter((p) => p.status !== 'error' && p.status !== 'skip' && byId.has(p.id) && !['error', 'skip'].includes(byId.get(p.id).status));
  return {
    rows,
    totals: { probes: both.length, target: sumTokens(both), control: sumTokens(both.map((p) => byId.get(p.id))) },
    worse: worse.length,
    same: rows.filter((r) => r.relation === 'same').length,
    summary: worse.length ? `${rows.length} 项可比检测中，有 ${worse.length} 项目标站比官方对照组差：${worse.map((r) => r.title).join('、')}。` : `${rows.length} 项可比检测中，目标站与官方对照组没有出现明显差距。`,
  };
}

/**
 * @param {object[]} probes 探针结果
 * @param {object[]} signals 跨探针的反作弊信号
 * @param {{failed?: string, dimensions?: object[]}} [opts] dimensions：实验项用自己的"维度"表
 */
export function buildScore(probes, signals = [], opts = {}) {
  const dimensions = (opts.dimensions ?? DIMENSIONS).map((d) => {
    const list = probes.filter((p) => p.group === d.id);
    const counts = { pass: 0, warn: 0, fail: 0, info: 0, skip: 0, error: 0 };
    let wSum = 0;
    let wScore = 0;
    let wError = 0;
    for (const p of list) {
      counts[p.excused ? 'info' : p.status]++;
      const v = probeValue(p);
      if (v != null) {
        wSum += p.weight;
        wScore += p.weight * v;
      } else if (p.status === 'error') {
        wError += p.weight;
      }
    }
    return {
      id: d.id,
      title: d.title,
      desc: d.desc,
      weight: d.weight,
      score: wSum > 0 ? Math.round((wScore / wSum) * 100) : null,
      coverage: wSum + wError > 0 ? Math.round((wSum / (wSum + wError)) * 100) : null,
      judgedWeight: wSum,
      errorWeight: wError,
      counts,
      probes: list.map((p) => p.id),
    };
  });

  const scored = dimensions.filter((d) => d.score != null);
  const raw = scored.length ? Math.round(scored.reduce((a, d) => a + d.weight * d.score, 0) / scored.reduce((a, d) => a + d.weight, 0)) : null;
  const judged = dimensions.reduce((a, d) => a + d.judgedWeight * d.weight, 0);
  const errored = dimensions.reduce((a, d) => a + d.errorWeight * d.weight, 0);
  const coverage = judged + errored > 0 ? Math.round((judged / (judged + errored)) * 100) : 0;

  // ── 发现列表 ────────────────────────────────────────────────────────────────
  const findings = [];
  for (const s of signals) findings.push({ tone: 'bad', text: `${s.title}：${s.detail}`, probe: s.probe ?? null, dimension: s.dimension ?? 'security', critical: true, code: s.code });
  for (const p of probes) {
    if (p.excused) continue;
    if (p.finding && (p.status === 'fail' || p.status === 'warn')) {
      findings.push({ tone: p.finding.tone ?? (p.status === 'fail' ? 'bad' : 'warn'), text: p.finding.text, probe: p.id, dimension: p.group, critical: Boolean(p.critical) && p.status === 'fail', key: p.finding.key ?? null });
    } else if (p.status === 'fail') {
      findings.push({ tone: p.severity === 'hard' ? 'bad' : 'warn', text: `${p.title}未通过：${p.summary}`, probe: p.id, dimension: p.group, critical: Boolean(p.critical) });
    }
  }
  const errors = probes.filter((p) => p.status === 'error');
  if (errors.length) findings.push({ tone: 'note', text: `${errors.length} 项检测因请求失败未能完成（${errors.slice(0, 4).map((p) => p.title).join('、')}${errors.length > 4 ? ' 等' : ''}），不计入分数。`, probe: null, dimension: null });
  // 同一条证据被两个探针各报一次时只算一次（保留"确凿"的那条）
  for (let i = findings.length - 1; i >= 0; i--) {
    const j = findings.findIndex((f) => f.text === findings[i].text);
    if (j !== i) {
      findings[j].critical = Boolean(findings[j].critical || findings[i].critical);
      findings.splice(i, 1);
    }
  }
  // 同一个根因（例如"隐藏提示词"既量出了大小、又读出了内容）会有两条发现，但只算一条确凿证据：后一条降为"异常"
  const seenKeys = new Set();
  for (const f of findings) {
    if (!f.critical || !f.key) continue;
    if (seenKeys.has(f.key)) f.critical = false;
    else seenKeys.add(f.key);
  }
  const toneRank = { bad: 0, warn: 1, note: 2 };
  findings.sort((a, b) => Number(b.critical ?? false) - Number(a.critical ?? false) || toneRank[a.tone] - toneRank[b.tone]);

  // ── 封顶与结论 ──────────────────────────────────────────────────────────────
  const criticals = findings.filter((f) => f.critical);
  let total = raw;
  let capped = null;
  // 加权平均会让一两个硬伤被几十个通过项淹没，所以按"疑点指数"（异常 ×2 + 疑点 ×1）给总分设上限：
  // 有任何疑点就拿不到 S，疑点越多上限越低；确凿证据直接压到及格线以下。
  const issueIndex = findings.filter((f) => !f.critical && f.tone === 'bad').length * 2 + findings.filter((f) => !f.critical && f.tone === 'warn').length;
  if (raw != null) {
    let cap = 100;
    let reason = null;
    if (criticals.length) {
      cap = criticals.length >= 2 ? 39 : 59;
      reason = `存在 ${criticals.length} 项确凿的异常证据，总分封顶 ${cap} 分`;
    } else if (issueIndex > 0) {
      cap = issueIndex >= 6 ? 64 : issueIndex >= 4 ? 77 : issueIndex >= 2 ? 87 : 94;
      reason = `存在 ${findings.filter((f) => f.tone !== 'note').length} 处疑点，总分封顶 ${cap} 分`;
    }
    if (raw > cap) {
      total = cap;
      capped = { to: cap, from: raw, reason: `${reason}（按加权平均原本是 ${raw} 分）。` };
    }
  }

  let level;
  if (opts.failed) level = 'failed';
  else if (raw == null) level = 'unknown';
  else if (criticals.length || total < 60) level = 'risky';
  else if (coverage < 60) level = 'unknown';
  else if (findings.some((f) => f.tone === 'bad' || f.tone === 'warn') || total < 85) level = 'caution';
  else level = 'trusted';

  const bad = findings.filter((f) => f.tone === 'bad').length;
  const warn = findings.filter((f) => f.tone === 'warn').length;
  const headline = {
    failed: opts.failed ?? '检测未能进行',
    unknown: raw == null ? '没有拿到任何可判定的结果' : `只有 ${coverage}% 的检测项拿到了结果，证据不足以下结论`,
    risky: criticals.length ? `发现 ${criticals.length} 项确凿的异常证据，不建议使用` : `综合得分只有 ${total} 分，问题较多`,
    caution: `有 ${bad + warn} 处疑点需要留意`,
    trusted: '各项检测均未发现掺水或篡改的迹象',
  }[level];

  return {
    dimensions: dimensions.map(({ judgedWeight, errorWeight, ...d }) => d),
    findings,
    score: { total, raw, grade: gradeOf(total), coverage, capped },
    verdict: { level, label: VERDICTS[level].label, tone: VERDICTS[level].tone, headline, reasons: findings.filter((f) => f.tone !== 'note').slice(0, 5).map((f) => f.text) },
  };
}
