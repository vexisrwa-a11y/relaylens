// 误报压测：对着模拟的"诚实中转站"反复跑检测，任何一次不是满分 / 未发现异常都算误报。
// 题目和图片每次都随机生成，所以单跑一次看不出的小概率误判要靠多跑才能暴露。
//   node scripts/soak.mjs [--runs 30] [--suite deep] [--model claude-opus-5-5] [--parallel 3]
import { startMockRelay } from '../mock/mock-relay.mjs';
import { runAudit } from '../server/engine/runner.mjs';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((s) => s.trim().split(/\s+/)).map(([k, v]) => [k, v ?? true]));
const runs = Number(args.runs ?? 30);
const suite = String(args.suite ?? 'deep');
const model = String(args.model ?? 'claude-opus-5-5');
const parallel = Number(args.parallel ?? 3);

const mock = await startMockRelay();
const bad = [];
let done = 0;
const started = Date.now();

async function one(i) {
  const r = await runAudit({ baseUrl: mock.url('honest'), apiKey: 'mock-key', model, suite, allowPrivate: true, oracle: true, concurrency: 6 });
  done++;
  const issues = r.probes.filter((p) => ['fail', 'warn', 'error'].includes(p.status));
  if (r.status !== 'done' || r.score.total !== 100 || r.verdict.level !== 'trusted' || issues.length || r.signals.length) {
    bad.push({ run: i, seed: r.seed, status: r.status, total: r.score.total, level: r.verdict.level, issues: issues.map((p) => `${p.id}[${p.status}] ${p.summary}`), signals: r.signals.map((s) => `${s.code}: ${s.detail}`) });
  }
  if (done % 10 === 0 || done === runs) console.log(`  ${done}/${runs} 完成，误报 ${bad.length}`);
}

const queue = Array.from({ length: runs }, (_, i) => i + 1);
await Promise.all(Array.from({ length: parallel }, async () => {
  while (queue.length) await one(queue.shift());
}));
await mock.close();

console.log(`\n${suite} × ${runs} 次（${model}），用时 ${((Date.now() - started) / 1000).toFixed(0)}s：${bad.length ? `${bad.length} 次误报` : '全部满分，没有误报'}`);
for (const b of bad) {
  console.log(`\n■ 第 ${b.run} 次 seed=${b.seed} ${b.status} ${b.total} ${b.level}`);
  for (const line of [...b.issues, ...b.signals]) console.log(`   · ${line.slice(0, 200)}`);
}
process.exit(bad.length ? 1 : 0);
