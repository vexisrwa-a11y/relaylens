#!/usr/bin/env node
// 按 2026-12 的新指纹规则复核历史报告：
// 旧规则只在"跨家族 / Claude 档位不符"时判假；新规则与目标站报告一致——同家族但指纹以 ≥99.9%
// 置信度指向另一个型号，也判"假"并扣掉指纹分。这个脚本只处理因此从 pass/suspicious 变成 fake 的报告，
// 重算分数、结论、维度并重新封印；其余报告不动。
//
// 用法：node scripts/rescore-fingerprint.mjs [data 目录] [--apply]
// 默认只打印会改哪些报告（dry-run）；加 --apply 才写盘。执行前请自行备份 data/reports。
import { readFileSync, writeFileSync, readdirSync, statSync, chownSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { buildScore } from '../server/engine/scoring.mjs';
import { DIMENSIONS } from '../server/engine/defs.mjs';
import { loadSecret, sealReport } from '../server/engine/seal.mjs';
import { loadBank, fingerprintState } from '../server/lib/fingerprint.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dataDir = path.resolve(args.find((a) => !a.startsWith('--')) ?? 'data');
const bank = loadBank();
if (!bank) throw new Error('没有找到指纹基线库');
const sealKey = loadSecret(dataDir);
const dir = path.join(dataDir, 'reports');
const pct = (p) => `${(p * 100).toFixed(1)}%`;

let changed = 0;
let scanned = 0;
for (const name of readdirSync(dir).sort()) {
  if (!name.endsWith('.json')) continue;
  const file = path.join(dir, name);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const { meta, report } = raw;
  if (!report || report.suite === 'draw' || report.status !== 'done') continue;
  const fp = (report.probes ?? []).find((p) => p.id === 'identity.fingerprint');
  if (!fp) continue;
  scanned++;
  const m = fp.metrics ?? {};
  const claimed = String(m.claimed ?? report.target?.model ?? '');
  const actual = String(m.fpTopName ?? m.fpTop ?? (fp.table?.head?.[0] === '候选模型' ? fp.table.rows?.[0]?.[0] : '') ?? '');
  const prob = typeof m.fpProb === 'number' ? m.fpProb : 0;
  if (!claimed || !actual) continue;
  const state = fingerprintState(claimed, { topModel: actual, topProb: prob, family: m.fpFamily, results: [] }, bank);
  // 只迁移"置信度 ≥99.9% 的假"：低置信度的跨家族结果仍保持 info/warn（target 也只标存疑），不能一键改判。
  if (state !== 'fake' || prob < 0.999 || fp.status === 'fail' || report.verdict?.level === 'risky') continue;
  const before = { total: report.score?.total ?? null, label: report.verdict?.label ?? null, level: report.verdict?.level ?? null };
  const summary = `数字指纹以 ${pct(prob)} 的置信度指向 ${actual}，不是声称的 ${claimed}。`;
  const finding = { tone: 'bad', text: `数字指纹显示实际模型是 ${actual}（${pct(prob)}）` };
  console.log(`${apply ? 'APPLY' : 'DRY  '} ${report.id} ${claimed} -> ${actual} (${pct(prob)}) ${before.total} → 重算`);
  if (!apply) continue;

  fp.status = 'fail';
  fp.critical = true;
  fp.score = 0;
  fp.summary = summary;
  fp.finding = finding;
  fp.metrics = {
    ...m,
    fpTop: m.fpTop ?? actual,
    fpTopName: actual,
    fpProb: prob,
    fpFamily: m.fpFamily ?? null,
    fpFamilyName: m.fpFamilyName ?? null,
    fpFamilyProb: m.fpFamilyProb ?? null,
    fpState: 'fake',
    claimed,
    usedSamples: m.usedSamples ?? null,
    totalSamples: m.totalSamples ?? null,
  };

  const scored = buildScore(report.probes, (report.signals ?? []).filter((s) => !s.fromProbe), { dimensions: DIMENSIONS });
  report.dimensions = scored.dimensions;
  report.findings = scored.findings;
  report.score = scored.score;
  report.verdict = scored.verdict;
  report.rescored = {
    at: new Date().toISOString(),
    rule: 'fingerprint-fake-99.9',
    from: before,
    to: { total: report.score.total, label: report.verdict.label, level: report.verdict.level },
    note: `本报告按新的指纹规则复核：声称 ${claimed}，指纹以 ${pct(prob)} 的置信度指向 ${actual}；指纹按"假"计入，总分由 ${before.total} 更新为 ${report.score.total}。`,
  };
  report.seal = sealReport(report, sealKey);
  const original = statSync(file);
  const text = JSON.stringify({ meta, report });
  writeFileSync(file, text);
  try {
    chownSync(file, original.uid, original.gid);
    chmodSync(file, original.mode);
  } catch {
    /* 非 root 运行且文件属于其他用户时忽略 */
  }
  changed++;
}
console.log(`\n${apply ? '已更新' : '将更新'} ${changed} 份报告（扫描 ${scanned} 份，数据目录 ${dataDir}）。`);
if (apply && changed) console.log('请重启服务（store 会在启动时按新的 SUMMARY_V 重建索引）：systemctl restart relay-lens');
