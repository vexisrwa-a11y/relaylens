// 报告的 Markdown 导出：适合贴到工单、群聊或文档里。完整证据请看 HTML / JSON 版。
import { STATUS_LABEL, SUITES } from '../engine/defs.mjs';
import { HIDDEN } from '../redact.mjs';

const ICON = { pass: '✅', warn: '⚠️', fail: '❌', info: 'ℹ️', skip: '➖', error: '❔' };
const cell = (v) => String(v ?? '—').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim() || '—';
const table = (head, rows) => [`| ${head.map(cell).join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');
const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n)}…` : String(s ?? ''));
const fmtTime = (iso) => (iso ? new Date(iso).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '—');

function probeBlock(p) {
  const out = [`#### ${ICON[p.status]} ${p.title}（${STATUS_LABEL[p.status]}${p.excused ? '，对照组豁免' : ''}）`, '', p.summary ?? ''];
  if (p.excuseNote) out.push('', `> ${p.excuseNote}`);
  if (p.expected != null || p.observed != null) out.push('', `- 标准答案：\`${clip(p.expected ?? '—', 200)}\``, `- 模型回答：\`${clip(p.observed ?? '—', 200)}\``);
  if (p.kv && Object.keys(p.kv).length) out.push('', table(['指标', '值'], Object.entries(p.kv).map(([k, v]) => [k, clip(typeof v === 'object' ? JSON.stringify(v) : v, 300)])));
  for (const t of [p.table, ...(p.tables ?? [])].filter(Boolean)) {
    if (t.title) out.push('', `**${t.title}**`);
    out.push('', table(t.head, t.rows.slice(0, 40).map((r) => r.map((c) => clip(c, 160)))));
    if (t.rows.length > 40) out.push('', `（共 ${t.rows.length} 行，其余见完整报告）`);
  }
  if (p.details?.length) out.push('', ...p.details.map((d) => `- ${d}`));
  if (p.control) out.push('', `- 官方对照组：${STATUS_LABEL[p.control.status]} —— ${p.control.summary}`);
  return out.join('\n');
}

/** @param {object} report @param {{siteName: string, reportUrl?: string}} o */
export function renderMarkdown(report, { siteName, reportUrl = null } = {}) {
  const t = report.target;
  const s = report.score;
  const draw = report.suite === 'draw';
  const suite = draw ? '绘图对比' : (SUITES.find((x) => x.id === report.suite)?.title ?? report.suite);
  // 标题用模型名（和网页上一致）；别人拿到的版本（report.redacted）里没有接口地址
  const out = [`# ${draw ? '绘图对比报告' : '中转站检测报告'}：${t.model}`, ''];
  if (report.redacted) out.push(`> 被测的接口地址、域名和 IP ${HIDDEN}。`, '');
  if (report.demo) out.push(`> **演示数据**：这份报告检测的是本站内置的模拟中转站（角色：${report.demo.persona}），不代表任何真实服务。`, '');
  out.push(
    table(
      ['项目', '内容'],
      [
        ['接口地址', t.baseUrl || HIDDEN],
        ['模型', `${t.model}${t.family?.known ? `（${t.family.label}）` : '（未收录的型号，部分检测没有官方基线）'}`],
        ['协议', t.protocolLabel ?? '未能确定'],
        ['套餐', suite],
        ['检测时间', fmtTime(report.createdAt)],
        ['用时', `${(report.durationMs / 1000).toFixed(1)} 秒`],
        ['官方对照组', report.control ? (report.control.ok ? `${report.control.host || `官方接口（${HIDDEN}）`}（${report.control.model}）` : `未能使用：${report.control.error}`) : '未配置'],
        ['报告编号', report.id],
      ],
    ),
    '',
    `## 结论：${report.verdict.label}`,
    '',
    `**${report.verdict.headline}**`,
    '',
  );
  if (report.status === 'failed') {
    out.push('检测没有进行下去。各协议的尝试结果：', '', table(['协议', '状态', '说明'], (report.failure?.attempts ?? []).map((a) => [a.label, a.status ?? '无响应', a.error ?? '成功'])), '');
  } else if (draw) {
    // 绘图对比：不谈总分，只列每幅画相对官方的比例。画作本身请看在线报告或 HTML 版
    const pct = (r) => (r == null ? '—' : `${Math.round(r * 100)}%`);
    out.push(
      table(['画作', '结果', '相对官方', '中转站精细度', '官方精细度', '题目', '校验码'], report.probes.map((p) => [p.title, `${ICON[p.status]} ${STATUS_LABEL[p.status]}`, pct(p.ratio), p.metrics?.detail ?? '—', p.control?.metrics?.detail ?? '—', p.subject ?? '—', p.code ?? '—'])),
      '',
    );
    const hard = (report.signals ?? []).filter((x) => !x.fromProbe);
    if (hard.length) out.push('## 请求流水里的异常', '', '这些不是从画面里看出来的，而是从请求记录里发现的，与画得好不好无关。', '', ...hard.map((x) => `- **[确凿]** ${x.title}：${x.detail}`), '');
    for (const p of report.probes) out.push(probeBlock(p), '');
    out.push('> 画作本身（中转站与官方接口的并排对比）请看在线报告或导出的 HTML 版。', '');
  } else {
    out.push(`- 综合得分：**${s.total ?? '—'}**（等级 ${s.grade}）`, `- 覆盖率：${s.coverage}%（拿到判定结果的检测项占比）`);
    if (s.capped) out.push(`- ${s.capped.reason}`);
    out.push('');
    if (report.findings.length) {
      out.push('## 主要发现', '');
      for (const f of report.findings) out.push(`- **[${f.critical ? '确凿' : f.tone === 'bad' ? '异常' : f.tone === 'warn' ? '疑点' : '说明'}]** ${f.text}`);
      out.push('');
    }
    const ch = report.probes.find((p) => p.channel && p.status !== 'skip')?.channel;
    if (ch) {
      out.push('## 渠道判定', '', `**${ch.title}：${ch.label}**${ch.confidence && ch.confidence !== 'none' ? `（把握：${ch.confidenceLabel}）` : ''}`, '', ch.summary, '', table(['指标', '结果', '说明'], ch.rows.map((r) => [r.label, r.value, r.note])), '');
      if (ch.evidence.length) out.push('判定依据：', '', ...ch.evidence.map((e) => `- ${e.text}${e.deltas.length ? `（${e.deltas.map((d) => `${d.label} ${d.delta > 0 ? '+' : '−'}${Math.abs(d.delta)}`).join('，')}）` : ''}`), '');
      out.push(`> ${ch.caveat}`, '');
    }
    const quiz = report.probes.find((p) => p.quiz?.items?.length)?.quiz;
    if (quiz) {
      out.push('## 推理表现', '', quiz.possible != null ? `十个领域的现场出题，拿到 **${quiz.earned} / ${quiz.possible}** 分，答对 ${quiz.right} / ${quiz.judged} 道。` : '可判分的回答太少，这一项没有给出结论。', '');
      out.push(table(['题目', '领域', '得分'], quiz.items.map((q) => [`Q${q.n} · ${q.title}`, q.domain, q.state === 'right' || q.state === 'wrong' ? `${q.earned} / ${q.points}` : q.label])), '');
    }
    out.push('## 各维度得分', '', table(['维度', '得分', '通过', '存疑', '未通过', '仅记录', '不适用', '未完成'], report.dimensions.map((d) => [d.title, d.score ?? '—', d.counts.pass, d.counts.warn, d.counts.fail, d.counts.info, d.counts.skip, d.counts.error])), '');
    if (report.comparison) out.push('## 与官方对照组比较', '', report.comparison.summary, '');
    out.push('## 检测明细', '');
    for (const d of report.dimensions) {
      const list = report.probes.filter((p) => p.group === d.id);
      if (!list.length) continue;
      out.push(`### ${d.title}${d.score != null ? `（${d.score} 分）` : ''}`, '', table(['检测项', '结果', '结论'], list.map((p) => [p.title, `${ICON[p.status]} ${STATUS_LABEL[p.status]}`, clip(p.summary, 220)])), '');
      for (const p of list.filter((x) => x.status === 'fail' || x.status === 'warn')) out.push(probeBlock(p), '');
    }
    const u = report.usage;
    const pf = report.performance;
    out.push('## 消耗与性能', '', table(['指标', '值'], [['请求次数', u.requests], ['输入 token', u.inputTokens], ['输出 token', u.outputTokens], ['限流 / 上游错误 / 超时', `${u.rateLimited} / ${u.serverErrors} / ${u.timeouts}`], ['请求耗时 中位 / P95', `${pf.latencyP50 ?? '—'} / ${pf.latencyP95 ?? '—'} ms`], ['首字时延 中位', pf.ttftP50 != null ? `${pf.ttftP50} ms` : '—']]), '');
  }
  out.push(
    '## 说明',
    '',
    ...(draw ? ['- 绘图对比是辅助信号：模型作画本身有随机性，同一个模型两次的精细度可以差出一倍，所以单凭画作最多只会给出"存在疑点"；请求流水里的确凿证据不受这个限制。要下结论，请再做一次完整的接口检测。'] : []),
    '- 这份报告只反映检测当时、这一把密钥、这一个模型的表现。中转站可以随时切换渠道，结论不代表它以前或以后的表现。',
    '- "存疑"不等于"作弊"：部分差异来自模型自身的随机性或协议差异。配置官方对照组可以排除模型自身的因素。',
    '- "未完成"的检测项是因为请求失败没有拿到结果，不计入分数。',
  );
  if (report.seal) out.push(`- 报告封印：\`${report.seal.alg}\` \`${report.seal.mac}\`（密钥指纹 ${report.seal.keyId}）。把 JSON 版报告提交到出具它的检测站可以验真。`);
  out.push('', `—— ${siteName ?? '星辰模型检测'}${reportUrl ? ` · ${reportUrl}` : ''}`, '');
  return out.join('\n');
}
