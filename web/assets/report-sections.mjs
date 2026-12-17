// 报告的次要章节：消耗与性能、网关取证、对照组比较、反作弊信号、说明。
import { html, STATUS, HIDDEN, fmtNum, fmtDuration, clip, tableOf } from './util.mjs';
import { chip } from './report-probe.mjs';
import { ratioChart } from './ratio-chart.mjs';
import { certMeta } from './certificate.mjs';

const tile = (label, value, note = '') => html`<div class="tile"><div class="tile-label">${label}</div><div class="tile-value">${value}</div>${note ? html`<div class="tile-note">${note}</div>` : ''}</div>`;

export function statsSection(report) {
  const u = report.usage;
  const pf = report.performance;
  if (!u) return '';
  const succ = report.probes.find((p) => p.id === 'stab.success')?.metrics?.successRate;
  const flaky = u.rateLimited + u.serverErrors + u.timeouts + u.netErrors;
  return html`<section class="card" id="sec-stats"><h2>消耗与性能</h2>
<div class="tiles">
${tile('发出的请求', fmtNum(u.requests), u.retries ? `其中自动重试 ${u.retries} 次` : '没有发生重试')}
${tile('输入 token', fmtNum(u.inputTokens), '按网关上报的用量累计')}
${tile('输出 token', fmtNum(u.outputTokens), '按网关上报的用量累计')}
${tile('请求成功率', succ != null ? `${(succ * 100).toFixed(1)}%` : '—', flaky ? `限流 ${u.rateLimited} · 上游错误 ${u.serverErrors} · 超时/断连 ${u.timeouts + u.netErrors}` : '没有限流、上游错误或超时')}
${tile('首字时延（中位）', pf?.ttftP50 != null ? `${fmtNum(pf.ttftP50)} ms` : '—', '流式请求从发出到第一块内容')}
${tile('请求耗时（中位）', pf?.latencyP50 != null ? `${fmtNum(pf.latencyP50)} ms` : '—', pf?.latencyP95 != null ? `P95 ${fmtNum(pf.latencyP95)} ms · ${pf.samples} 个样本` : '')}
</div>
<p class="muted">这些 token 会按被测网关的价格从你的密钥里扣费。故意发出的非法请求（协议严格性检测）不产生费用，也不计入成功率。</p>
</section>`;
}

export function gatewaySection(report) {
  const g = report.gateway;
  if (!g) return '';
  const rows = [];
  if (g.signatures?.length) rows.push(['渠道特征', g.signatures.map((s) => s.label).join('、'), '从响应头和报错文本里识别出的网关或上游渠道']);
  if (g.authMode && g.authMode !== 'default') rows.push(['鉴权方式', g.authMode, '默认的鉴权头不被接受，换了一种写法才调通']);
  if (g.remote?.address) rows.push(['服务器地址', `${g.remote.address}${g.remote.port ? `:${g.remote.port}` : ''}`, '检测站实际连接到的 IP']);
  else if (report.redacted) rows.push(['服务器地址', HIDDEN, '检测站实际连接到的 IP，只有发起检测的人看得到']);
  if (g.tls) rows.push(['TLS', `${g.tls.protocol ?? '—'}${g.tls.alpn ? ` / ${g.tls.alpn}` : ''}`, `证书 ${g.tls.subject ?? (report.redacted ? HIDDEN : '—')}，签发方 ${g.tls.issuer ?? '—'}，有效期至 ${g.tls.validTo ?? '—'}${g.tls.authorized === false ? `；校验未通过：${g.tls.authorizationError ?? ''}` : ''}`]);
  else if (report.target?.secure === false) rows.push(['TLS', '未加密（HTTP）', '密钥和对话内容在网络上明文传输']);
  const byStatus = Object.entries(report.usage?.byStatus ?? {}).map(([k, v]) => `${k} × ${v}`).join('，');
  if (byStatus) rows.push(['HTTP 状态分布', byStatus, '包含故意发出的非法请求（应当得到 4xx）']);
  if (!rows.length && !g.quirks?.length) return '';
  return html`<section class="card" id="sec-gateway"><h2>网关取证</h2>
${tableOf(['项目', '观察到的', '说明'], rows.map((r) => [r[0], r[1], { v: r[2], cls: 'muted' }]), { mode: 'stack' })}
${g.quirks?.length ? html`<h3>兼容处理记录</h3><p class="muted">下面这些参数按官方写法发出去会被拒绝，检测站改写后才调通。它们说明这条渠道与官方接口不完全兼容。</p><ul class="details">${g.quirks.map((q) => html`<li><strong>${q.label}</strong>（${q.protocol}）：${clip(q.trigger, 260)}</li>`)}</ul>` : ''}
</section>`;
}

const REL = { same: '相同', worse: '比对照组差', better: '比对照组好', na: '无法比较' };
const showMetric = (v) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function comparisonSection(report) {
  const c = report.control;
  if (!c) return '';
  if (!c.ok) return html`<section class="card" id="sec-control"><h2>官方对照组</h2><p class="note">对照组没能用上：${c.error ?? '未知原因'}。本报告的结论只基于内置的官方行为基线。</p></section>`;
  const cmp = report.comparison;
  if (!cmp) return '';
  const diff = cmp.rows.filter((r) => r.relation !== 'same' || r.metrics.some((m) => !m.same));
  const t = cmp.totals;
  const usage = [
    t ? { label: '输入 token', target: t.target.input, control: t.control.input } : null,
    t ? { label: '输出 token', target: t.target.output, control: t.control.output } : null,
    t ? { label: '同题总耗时', target: t.target.ms, control: t.control.ms, unit: 'ms' } : null,
    { label: '请求耗时中位', target: report.performance?.latencyP50, control: c.performance?.latencyP50, unit: 'ms' },
    { label: '首字时延中位', target: report.performance?.ttftP50, control: c.performance?.ttftP50, unit: 'ms' },
  ];
  const usageChart = ratioChart(usage, { targetName: '目标站', caption: t ? `用量与耗时只统计两边都做完的 ${t.probes} 项。高于 100% 表示目标站比官方用得多、花得久。` : '高于 100% 表示目标站比官方慢。' });
  const dimChart = ratioChart((cmp.dimensions ?? []).map((d) => ({ label: d.title, target: d.target, control: d.control, unit: '分' })), { targetName: '目标站', caption: '只统计两边都做了的检测项（对照组豁免生效之前的原始得分）。低于 100% 表示目标站在这个维度上比官方差。' });
  return html`<section class="card" id="sec-control"><h2>与官方对照组比较</h2>
<p>对照组：<strong>${c.host || `官方接口（${HIDDEN}）`}</strong>，模型 ${c.model}，协议 ${c.protocol ?? '—'}。两边用同一个随机种子，题目和图片完全相同。</p>
<p class="lead">${cmp.summary}</p>
${String(usageChart) ? html`<h3>相对官方的比例：用量与速度</h3>${usageChart}` : ''}
${String(dimChart) ? html`<h3>相对官方的比例：各维度得分</h3>${dimChart}` : ''}
${diff.length ? html`<h3>逐项差异</h3>` : ''}
${diff.length ? tableOf(['检测项', '目标站', '对照组', '关系', '有差异的指标（目标站 / 对照组）'], diff.map((r) => [html`<a href="#p-${r.id}">${r.title}</a>`, chip(r.target), chip(r.control), REL[r.relation] ?? r.relation, { v: r.metrics.filter((m) => !m.same).map((m) => html`<div><code>${m.key}</code>：${clip(showMetric(m.target), 80)} / ${clip(showMetric(m.control), 80)}</div>`), cls: 'cap' }]), { mode: 'stack', wide: [4] }) : html`<p class="muted">${cmp.rows.length} 项可比检测的结论和指标完全一致。</p>`}
${c.performance ? html`<p class="muted">对照组的请求耗时中位 ${c.performance.latencyP50 ?? '—'} ms、首字时延中位 ${c.performance.ttftP50 ?? '—'} ms；共 ${c.usage?.requests ?? '—'} 次请求，这部分费用记在对照组的密钥上。</p>` : ''}
</section>`;
}

export function signalsSection(report) {
  const list = (report.signals ?? []).filter((s) => !s.fromProbe);
  if (!list.length) return '';
  return html`<section class="card tone-bad" id="sec-signals"><h2>反作弊信号</h2>
<p class="muted">有些中转站会识别出"这是检测站发来的题"，改用脚本、题库或旧响应作答。下面的信号来自对整场检测请求流水的交叉核对，单看某一道题的答案是看不出来的。</p>
<ul class="details">${list.map((s) => html`<li><strong>${s.title}</strong>：${s.detail}</li>`)}</ul></section>`;
}

export function failureSection(report) {
  const f = report.failure;
  if (!f) return '';
  return html`<section class="card" id="sec-failure"><h2>为什么没能检测</h2><p class="lead">${f.reason}</p>
${f.attempts?.length ? tableOf(['尝试的协议', 'HTTP 状态', '结果'], f.attempts.map((a) => [a.label, a.status ?? '无响应', a.ok ? '成功' : a.error]), { mode: 'stack' }) : ''}
<p class="muted">常见原因：接口地址多写或少写了 /v1；密钥没有这个模型的权限；模型名与网关上的名字不一致；网关只接受特定的客户端。</p></section>`;
}

export function methodSection(report, { siteName, siteUrl, utc } = {}) {
  const s = report.seal;
  const cert = certMeta(report, { siteName, siteUrl });
  const canCert = report.status === 'done' && report.suite !== 'draw' && !report.demo;
  // 离线文件里没有站点地址时，验真链接只剩 "#/verify?..."（点了没反应），这时只说明证书与在线验真入口
  const linkOk = /^https?:\/\//i.test(cert.verifyUrl) || !utc;
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, report.probes.filter((p) => (p.excused ? 'info' : p.status) === k).length]));
  return html`<section class="card" id="sec-method"><h2>怎么读这份报告</h2>
<ul class="details">
<li><strong>它只代表检测当时。</strong>这份报告反映的是 ${fmtDuration(report.durationMs)} 内、这一把密钥、这一个模型的表现。中转站可以随时切换渠道，也可以对不同的用户给不同的模型。</li>
<li><strong>"存疑"不等于"作弊"。</strong>一部分差异来自模型自身的随机性或协议差异。标了"确凿证据"的才是在技术上很难有别的解释的项。配置官方对照组可以把模型自身的因素排除掉。</li>
<li><strong>"未完成"不扣分。</strong>因为限流、超时等原因没拿到结果的检测项（本次 ${counts.error} 项）只降低覆盖率，不计入分数；"仅记录"（${counts.info} 项）和"不适用"（${counts.skip} 项）同样不计分。</li>
<li><strong>分数怎么合成。</strong>每个维度的得分是该维度内各检测项按权重的平均；维度之间再按权重合成总分（模型真实性 24、计费与注入 16、图片识别 14、参数与能力 14、流式 8、动图 6、连通 6、稳定性 6、安全 6）。</li>
<li><strong>总分有上限。</strong>加权平均会让一两个硬伤被几十个通过项冲淡，所以只要出现确凿证据，总分就封顶在及格线以下；疑点越多，上限越低。</li>
<li><strong>题目是现场生成的。</strong>验证码、图片、动图、随机数每次都不同（本次随机种子 ${report.seed}），预存答案对不上。</li>
</ul>
${s ? html`<h3>报告封印</h3><p class="muted">出具这份报告的检测站用自己的密钥对结论、分数和每一项的状态做了签名。把 JSON 版报告提交到该站的"验真中心"，可以确认它没有被改过分数。</p><p class="seal"><code>${s.alg} · 密钥指纹 ${s.keyId} · ${s.mac}</code></p>` : ''}
${canCert ? (linkOk ? html`<p class="muted">鉴定证书：证书编号 <code>${cert.certNo}</code>，签发方 ${cert.issuer}。在线打开报告时，顶部"鉴定证书"可预览并下载带二维码的高清 PNG；也可以在验真中心打开 <a href="${cert.verifyUrl}" rel="noopener">${cert.verifyUrl}</a>，核对这份报告的封印与证书编号。</p>` : html`<p class="muted">鉴定证书：证书编号 <code>${cert.certNo}</code>，签发方 ${cert.issuer}。在线打开报告时，顶部"鉴定证书"可预览并下载带二维码的高清 PNG，并在验真中心打开验真链接（这份离线文件没有写入站点地址，所以这里不显示链接）。</p>`) : html`<p class="muted">本次检测没有签发鉴定证书（${report.demo ? '演示数据' : report.status === 'done' ? '绘图对比报告' : '检测未完成'}）；报告本身仍可导出和验真。</p>`}
<p class="muted">报告编号 ${report.id} · 检测引擎 ${report.version} · 评分规则 ${report.scoringVersion}${siteName ? ` · ${siteName}` : ''}${siteUrl ? html` · <a href="${siteUrl}" rel="noopener">${siteUrl}</a>` : ''}</p>
</section>`;
}
