// 稳定性与性能维度。前两项不发新请求，统计的是整场检测里所有请求的实际表现；
// 所以它们标了 last，等其余探针全部结束后再跑。
import { percentile, round } from '../lib/answers.mjs';
import { failureText } from '../engine/task.mjs';
import { nonce } from '../util/rng.mjs';
import { userText, quiet } from './common.mjs';

export const probes = [
  {
    id: 'stab.success',
    group: 'stability',
    title: '请求成功率',
    desc: '统计整场检测中所有正常请求的结果：多少次成功，多少次遇到限流（429）、上游错误（5xx）、超时或断连。故意发的非法请求不计入。',
    level: 'quick',
    last: true,
    weight: 3,
    severity: 'soft',
    comparable: false,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      // 按"每一次尝试"统计：自动重试掩盖掉的失败也要算进去
      const calls = t.shared.calls.filter((c) => !c.intended && c.probe !== 'stab.burst');
      let limited = 0;
      let server = 0;
      let net = 0;
      const tally = (reason) => {
        if (/网络错误/.test(reason)) net++;
        else if (/HTTP 429/.test(reason)) limited++;
        else if (/HTTP (5\d\d|408|425)/.test(reason)) server++;
      };
      for (const c of calls) {
        for (const reason of c.retried ?? []) tally(reason);
        if (!c.ok) tally(c.netError ? '网络错误' : `HTTP ${c.status}`);
      }
      const ok = calls.filter((c) => c.ok).length;
      const client4xx = calls.filter((c) => !c.ok && !c.netError && c.status >= 400 && c.status < 500 && c.status !== 429 && c.status !== 408 && c.status !== 425).length;
      const unstable = limited + server + net;
      const base = ok + unstable;
      const rate = base ? ok / base : null;
      const st = t.client.stats;
      const kv = { 发出的请求: calls.length, '实际尝试次数（含重试）': base + client4xx, 成功: ok, '限流（429）': limited, '上游错误（5xx）': server, '网络错误 / 超时': net, '被拒绝（其他 4xx）': client4xx, 自动重试次数: st.retries, 成功率: rate != null ? `${(rate * 100).toFixed(1)}%` : '—' };
      const x = { kv, metrics: { successRate: round(rate, 3), rateLimited: limited, serverErrors: server, netErrors: net } };
      if (base < 6) return t.info(`样本只有 ${base} 次尝试，不足以评估成功率。`, x);
      const parts = [limited && `${limited} 次限流`, server && `${server} 次上游错误`, net && `${net} 次网络错误或超时`].filter(Boolean).join('、');
      if (!unstable) return t.pass(`${base} 次请求全部一次成功。`, x);
      if (rate >= 0.97) return t.pass(`成功率 ${(rate * 100).toFixed(1)}%（${base} 次尝试里有${parts}，已自动重试）。`, { ...x, score: 0.9 });
      if (rate >= 0.9) return t.warn(`成功率 ${(rate * 100).toFixed(1)}%：${base} 次尝试里有${parts}。`, { ...x, score: 0.5 });
      return t.fail(`成功率只有 ${(rate * 100).toFixed(1)}%：${base} 次尝试里有${parts}。这个网关目前很不稳定（检测过程靠自动重试才得以完成）。`, { ...x, score: Math.max(0, (rate - 0.5) / 0.8), finding: { tone: rate < 0.85 ? 'bad' : 'warn', text: `请求成功率只有 ${(rate * 100).toFixed(1)}%（${parts}）` } });
    },
  },

  {
    id: 'stab.latency',
    group: 'stability',
    title: '时延与吞吐',
    desc: '汇总整场检测的首字时延、请求耗时分布和流式吞吐。只在明显偏慢时扣分——时延与你和网关之间的网络也有关系。',
    level: 'quick',
    last: true,
    weight: 1,
    severity: 'info',
    comparable: false,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const st = t.client.stats;
      const calls = t.shared.calls.filter((c) => c.ok && !c.intended);
      if (calls.length < 4) return t.info('成功的请求太少，无法统计时延。');
      const ttfb = calls.map((c) => c.ttfbMs).filter((v) => v != null);
      const p = (arr, q) => {
        const v = percentile(arr, q);
        return v == null ? null : Math.round(v);
      };
      const ttft50 = p(st.ttfts, 0.5);
      const s = t.shared.data.streamSample?.stats;
      const cps = s?.spanMs > 0 ? Math.round((s.chars / s.spanMs) * 1000) : null;
      // 短请求（输出很少）的耗时最能反映网关自身的排队与转发开销
      const short = calls.filter((c) => (c.output ?? 0) <= 40 && c.ms != null).map((c) => c.ms);
      const short50 = p(short, 0.5);
      const kv = {
        '首字时延（流式，中位）': ttft50 != null ? `${ttft50} ms` : '—',
        '响应头到达（中位 / P95）': ttfb.length ? `${p(ttfb, 0.5)} / ${p(ttfb, 0.95)} ms` : '—',
        '短请求总耗时（中位 / P95）': short.length ? `${short50} / ${p(short, 0.95)} ms` : '—',
        '全部请求耗时（中位 / P95）': `${p(st.latencies, 0.5)} / ${p(st.latencies, 0.95)} ms`,
        流式吞吐: cps != null ? `${cps} 字符/秒` : '—',
        样本数: calls.length,
      };
      const x = { kv, metrics: { ttftP50: ttft50, shortP50: short50, charsPerSec: cps } };
      const slow = (ttft50 ?? 0) > 10000 || (short50 ?? 0) > 15000;
      const sluggish = (ttft50 ?? 0) > 5000 || (short50 ?? 0) > 8000;
      if (slow) return t.warn(`明显偏慢：首字时延中位 ${ttft50 ?? '—'} ms，短请求中位 ${short50 ?? '—'} ms。`, { ...x, score: 0.3 });
      if (sluggish) return t.warn(`偏慢：首字时延中位 ${ttft50 ?? '—'} ms，短请求中位 ${short50 ?? '—'} ms。`, { ...x, score: 0.6 });
      return t.pass(`首字时延中位 ${ttft50 ?? '—'} ms，短请求中位 ${short50 ?? '—'} ms${cps != null ? `，流式吞吐 ${cps} 字符/秒` : ''}。`, x);
    },
  },

  {
    id: 'stab.burst',
    group: 'stability',
    title: '并发突发',
    desc: '同一时刻发出 8 个很小的请求，看网关在小规模并发下会不会限流、排队或报错。多人共用一个上游账号的"拼车"渠道，这里最容易露馅。',
    level: 'standard',
    last: true,
    after: ['stab.success', 'stab.latency'],
    weight: 2,
    severity: 'soft',
    comparable: false,
    cost: { req: 8, tin: 240, tout: 80 },
    async run(t) {
      const n = 8;
      const text = `只回复 OK。（批次 ${nonce(3)}）`;
      const t0 = Date.now();
      const rs = await Promise.all(Array.from({ length: n }, (_, i) => t.call({ messages: userText(text), maxTokens: 16, ...quiet(t) }, { label: `并发 ${i + 1}`, burst: true, retries: 0, oracle: { kind: 'plain', text: 'OK' } })));
      const wall = Date.now() - t0;
      const ok = rs.filter((r) => r.ok);
      const limited = rs.filter((r) => !r.ok && r.status === 429);
      const failed = rs.filter((r) => !r.ok && r.status !== 429);
      const lat = ok.map((r) => r.timing.totalMs);
      const p50 = percentile(lat, 0.5);
      const max = lat.length ? Math.max(...lat) : null;
      const base = t.shared.data.consistency?.latencies?.length ? percentile(t.shared.data.consistency.latencies, 0.5) : null;
      const kv = { 并发数: n, 成功: ok.length, '限流（429）': limited.length, 其他失败: failed.length, 总用时: `${wall} ms`, '单个请求耗时（中位 / 最大）': lat.length ? `${Math.round(p50)} / ${Math.round(max)} ms` : '—', 低并发时的中位耗时: base != null ? `${Math.round(base)} ms` : '—' };
      const x = { kv, metrics: { burstOk: ok.length, burstLimited: limited.length } };
      if (failed.length >= n / 2) return t.fail(`${n} 个并发请求里有 ${failed.length} 个失败（${failureText(failed[0]).slice(0, 80)}）：网关扛不住小规模并发。`, { ...x, score: 0.1, finding: { tone: 'warn', text: `8 并发下有 ${failed.length} 个请求失败` } });
      if (limited.length >= n / 2) return t.warn(`${n} 个并发请求里有 ${limited.length} 个被限流（429）：这个密钥的并发额度很低，或上游账号是多人共用的。`, { ...x, score: 0.4, finding: { tone: 'warn', text: `8 并发即触发限流（${limited.length}/${n} 被 429）` } });
      if (limited.length || failed.length) return t.warn(`${n} 个并发请求里 ${ok.length} 个成功，${limited.length} 个被限流，${failed.length} 个失败。`, { ...x, score: 0.6 });
      if (base != null && p50 > Math.max(base * 4, base + 4000)) return t.warn(`全部成功，但并发时的耗时（中位 ${Math.round(p50)} ms）是低并发时（${Math.round(base)} ms）的 ${(p50 / base).toFixed(1)} 倍：请求在网关或上游排队了。`, { ...x, score: 0.7 });
      return t.pass(`${n} 个并发请求全部成功，耗时中位 ${Math.round(p50)} ms。`, x);
    },
  },
];
