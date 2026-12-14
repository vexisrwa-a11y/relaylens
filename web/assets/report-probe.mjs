// 单个检测项的渲染：结论、测试图、证据表、请求明细。纯字符串，浏览器和导出共用。
import { html, raw, STATUS, clip, fmtDuration, fmtBytes, fmtNum, prettyJson, tableOf } from './util.mjs';
import { streamTimeline } from './report-charts.mjs';

const IMG_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const FORMAT_LABEL = { png: 'PNG', apng: 'APNG（动态 PNG）', jpeg: 'JPEG', gif: 'GIF', webp: 'WebP' };

export function chip(status, extra = '') {
  const s = STATUS[status] ?? STATUS.error;
  return html`<span class="chip tone-${s.tone}"><span class="chip-ico" aria-hidden="true">${s.icon}</span>${s.label}${extra}</span>`;
}

const show = (v) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function kvTable(kv) {
  const rows = Object.entries(kv ?? {});
  if (!rows.length) return '';
  return html`<table class="kv"><tbody>${rows.map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${clip(show(v), 600)}</td></tr>`)}</tbody></table>`;
}

function dataTable(t) {
  if (!t?.head?.length) return '';
  const rows = t.rows ?? [];
  const shown = rows.slice(0, 200);
  return html`${t.title ? html`<h5 class="sub">${t.title}</h5>` : ''}${tableOf(t.head, shown.map((r) => r.map((c) => clip(show(c), 400))), { rowHead: false })}${rows.length > shown.length ? html`<p class="muted">共 ${rows.length} 行，这里显示前 ${shown.length} 行；完整数据见 JSON 版报告。</p>` : ''}`;
}

/** 测试图。动图直接用浏览器播放：你看到的就是发给模型的那个文件。 */
function gallery(p, media) {
  const items = (p.images ?? []).map((k) => media?.[k]).filter((m) => m && IMG_MIME.has(m.mime) && /^[A-Za-z0-9+/=]+$/.test(m.data ?? ''));
  if (!items.length) return '';
  return html`<h5 class="sub">本项发送的测试图（每次检测现场随机生成）</h5><div class="gallery">${items.map((m) => {
    const facts = [FORMAT_LABEL[m.format] ?? m.format, m.width && m.height ? `${m.width}×${m.height}` : null, m.animated ? `${m.frames} 帧动图` : null, fmtBytes(m.sentBytes)].filter(Boolean).join(' · ');
    return html`<figure class="shot"><div class="shot-img"><img src="data:${m.mime};base64,${raw(m.data)}" alt="${m.label}" loading="lazy" decoding="async"></div><figcaption><strong>${m.label}</strong><span>${facts}</span>${m.truth ? html`<span>标准答案：<code>${clip(m.truth, 120)}</code></span>` : ''}${m.preview ? html`<span class="muted">这是预览图，实际发送的文件见上面的格式与大小。</span>` : ''}</figcaption></figure>`;
  })}</div>`;
}

function evidence(ev) {
  if (!ev?.events?.length) return '';
  return html`<details class="fold"><summary>${ev.title ?? '原始证据'}（${ev.events.length} 条）</summary>${tableOf(['时间（毫秒）', '事件', '数据'], ev.events.map((e) => [e.t ?? '—', e.event ?? '—', { v: clip(e.data ?? '', 700), cls: 'brk' }]), { rowHead: false, cls: 'mono' })}</details>`;
}

function usageLine(u) {
  if (!u) return '';
  const parts = [`输入 ${u.input ?? '—'}`, `输出 ${u.output ?? '—'}`];
  if (u.cacheRead) parts.push(`缓存读 ${u.cacheRead}`);
  if (u.cacheWrite) parts.push(`缓存写 ${u.cacheWrite}`);
  if (u.reasoning) parts.push(`思考 ${u.reasoning}`);
  return parts.join(' · ');
}

function trace(r, i) {
  const head = [r.label ?? `请求 ${i + 1}`, r.status ? `HTTP ${r.status}` : '无响应', r.latencyMs != null ? `${r.latencyMs} ms` : null, r.usage ? `${r.usage.input ?? '—'} → ${r.usage.output ?? '—'} token` : null, r.attempts > 1 ? `重试 ${r.attempts - 1} 次` : null].filter(Boolean);
  const facts = [
    ['端点', `${r.protocol ?? ''} ${r.path ?? ''}`.trim()],
    ['响应 ID', r.id],
    ['返回的型号', r.model],
    ['停止原因', r.stopReason],
    ['用量', usageLine(r.usage)],
    ['首包 / 总耗时', r.ttfbMs != null || r.latencyMs != null ? `${r.ttfbMs ?? '—'} / ${r.latencyMs ?? '—'} ms` : null],
    ['请求体大小', r.requestBytes != null ? fmtBytes(r.requestBytes) : null],
    ['流式', r.stream ? `${r.stream.sse ? 'SSE' : '不是 SSE'}，${r.stream.events ?? 0} 个事件，${r.stream.chunks ?? 0} 个内容块，首块 ${r.stream.firstMs ?? '—'} ms，持续 ${r.stream.spanMs ?? '—'} ms` : null],
    ['流的问题', r.stream?.issues?.length ? r.stream.issues.join('；') : null],
    ['自动重试原因', r.retried?.length ? r.retried.join('；') : null],
    ['兼容处理', r.quirks?.length ? r.quirks.join('；') : null],
    ['思考块签名', r.signatureChars ? `${r.signatureChars} 个字符` : null],
  ].filter(([, v]) => v != null && v !== '');
  return html`<details class="trace ${r.ok ? '' : 'trace-bad'}"><summary><span class="trace-dot tone-${r.ok ? 'ok' : 'bad'}" aria-hidden="true"></span>${head.join(' · ')}</summary>
<table class="kv"><tbody>${facts.map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${v}</td></tr>`)}</tbody></table>
${r.error ? html`<h6>错误</h6><pre class="code bad">${r.error}</pre>` : ''}
${r.text ? html`<h6>模型回复</h6><pre class="code">${r.text}</pre>` : ''}
${r.thinking ? html`<h6>思考内容（节选）</h6><pre class="code">${r.thinking}</pre>` : ''}
${r.toolCalls?.length ? html`<h6>工具调用</h6><pre class="code">${JSON.stringify(r.toolCalls, null, 2)}</pre>` : ''}
${r.request ? html`<h6>发出的请求体（图片等二进制内容已省略）</h6><pre class="code">${prettyJson(r.request)}</pre>` : ''}
</details>`;
}

function traces(p) {
  const list = p.requests ?? [];
  if (!list.length) return '';
  return html`<details class="fold"><summary>请求明细（${list.length} 次${p.omittedRequests ? `，另有 ${p.omittedRequests} 次未收录` : ''}）</summary><div class="traces">${list.map(trace)}</div></details>`;
}

export function probeCard(p, media) {
  const s = STATUS[p.status] ?? STATUS.error;
  const open = p.status === 'fail' || p.status === 'warn';
  const metaBits = [p.requestCount ? `${p.requestCount} 次请求` : null, p.tokens?.input || p.tokens?.output ? `${fmtNum(p.tokens.input)} → ${fmtNum(p.tokens.output)} token` : null, p.durationMs != null ? fmtDuration(p.durationMs) : null].filter(Boolean).join(' · ');
  const tables = [p.table, ...(p.tables ?? [])].filter(Boolean);
  return html`<details class="probe tone-${s.tone}${p.excused ? ' excused' : ''}" id="p-${p.id}" data-status="${p.status}"${open ? raw(' open') : ''}>
<summary><span class="probe-head">${chip(p.status, p.excused ? '（对照组豁免）' : '')}<span class="probe-title">${p.title}</span>${p.critical && p.status === 'fail' ? html`<span class="tag tag-critical">确凿证据</span>` : ''}</span><span class="probe-sum">${p.summary}</span></summary>
<div class="probe-body">
<p class="probe-desc"><span class="label">这一项在测什么</span>${p.desc}</p>
${p.excuseNote ? html`<p class="note">${p.excuseNote}</p>` : ''}
${p.expected != null || p.observed != null ? html`<table class="kv answer"><tbody>${p.expected != null ? html`<tr><th scope="row">标准答案</th><td><code>${clip(show(p.expected), 500)}</code></td></tr>` : ''}${p.observed != null ? html`<tr><th scope="row">模型回答</th><td><code>${clip(show(p.observed), 500)}</code></td></tr>` : ''}</tbody></table>` : ''}
${gallery(p, media)}
${p.chart?.type === 'stream-timeline' ? html`<h5 class="sub">${p.chart.title ?? '内容到达时间线'}</h5>${streamTimeline(p.chart)}` : ''}
${kvTable(p.kv)}
${tables.map(dataTable)}
${p.details?.length ? html`<ul class="details">${p.details.map((d) => html`<li>${d}</li>`)}</ul>` : ''}
${p.signals?.length ? html`<ul class="details">${p.signals.map((x) => html`<li><strong>${x.title}</strong>：${x.detail}</li>`)}</ul>` : ''}
${p.control ? html`<p class="control-line"><span class="label">官方对照组</span>${chip(p.control.status)}<span>${p.control.summary}</span></p>` : ''}
${evidence(p.evidence)}
${traces(p)}
<p class="probe-foot">${metaBits}${metaBits ? ' · ' : ''}编号 ${p.id} · 权重 ${p.weight}</p>
</div>
</details>`;
}
