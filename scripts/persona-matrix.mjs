#!/usr/bin/env node
// 把检测站对着模拟中转站的每一种角色各跑一遍，打印"抓到了什么"。开发自检用。
//
//   node scripts/persona-matrix.mjs [--suite deep] [--only injector,inflator] [--model claude-opus-5-5]
import { startMockRelay, PERSONAS } from '../mock/mock-relay.mjs';
import { runAudit } from '../server/engine/runner.mjs';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((s) => s.trim().split(/\s+/)).map(([k, v]) => [k, v ?? true]));
const suite = args.suite ?? 'deep';
const model = args.model ?? 'claude-opus-5-5';
const only = args.only ? String(args.only).split(',') : Object.keys(PERSONAS);

const mock = await startMockRelay();
const rows = [];
for (const persona of only) {
  const t0 = Date.now();
  const report = await runAudit({ baseUrl: mock.url(persona), apiKey: 'mock-key', model, suite, protocol: args.protocol ?? 'auto', allowPrivate: true, oracle: true, concurrency: 6 });
  const bad = report.probes.filter((p) => p.status === 'fail').map((p) => p.id + (p.critical ? '!' : ''));
  const warn = report.probes.filter((p) => p.status === 'warn').map((p) => p.id);
  const err = report.probes.filter((p) => p.status === 'error').map((p) => p.id);
  rows.push({ persona, level: report.verdict.level, total: report.score.total, raw: report.score.raw, bad, warn, err, signals: (report.signals ?? []).map((s) => s.code), ms: Date.now() - t0 });
  console.log(`\n■ ${persona.padEnd(17)} ${report.verdict.level.padEnd(8)} 总分 ${String(report.score.total).padStart(3)}（原始 ${report.score.raw}） 覆盖 ${report.score.coverage}%  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (bad.length) console.log(`  未通过: ${bad.join(' ')}`);
  if (warn.length) console.log(`  存疑:   ${warn.join(' ')}`);
  if (err.length) console.log(`  未完成: ${err.join(' ')}`);
  if (rows.at(-1).signals.length) console.log(`  信号:   ${rows.at(-1).signals.join(' ')}`);
  if (args.findings) for (const f of report.findings.slice(0, 6)) console.log(`    · ${f.critical ? '[确凿] ' : ''}${f.text.slice(0, 110)}`);
}
await mock.close();
