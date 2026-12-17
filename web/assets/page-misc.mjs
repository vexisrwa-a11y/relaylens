// "我的报告"与"验真中心"两个页面。
import { api } from './api.mjs';
import { listMine, removeMine } from './local.mjs';
import { html, fmtTime, SUITE_TITLE, tableOf, verdictChip } from './util.mjs';
import { icon } from './icons.mjs';

export async function minePage(view, alive) {
  const mine = listMine();
  if (!mine.length) {
    view.innerHTML = String(html`<header class="pg-head"><p class="eyebrow">本机记录</p><h1 class="h1">我的报告</h1></header>
<section class="card empty"><span class="feat-ico">${icon('report')}</span><h2>这个浏览器还没有发起过检测</h2><p class="muted">检测完成后，报告会出现在这里；列表只保存在你当前的浏览器里。</p><p class="lp-cta"><a class="btn primary" href="#/">开始检测${icon('arrow', 16)}</a><a class="btn" href="#/draw">试试绘图对比</a></p></section>`);
    return undefined;
  }
  // 带上各自的所有者令牌：令牌对得上的，服务端才返回被测的域名
  const tokens = {};
  for (const m of mine) if (m.token) tokens[m.id] = m.token;
  const { reports } = await api('reports/lookup', { method: 'POST', body: { ids: mine.map((m) => m.id), tokens } });
  if (!alive()) return undefined;
  const byId = new Map(reports.map((r) => [r.id, r]));
  // 没有报告的条目：可能还在跑，问一下任务状态
  const pending = new Map();
  await Promise.all(
    mine
      .filter((m) => !byId.has(m.id) && Date.now() - Date.parse(m.createdAt) < 45 * 60000)
      .slice(0, 8)
      .map(async (m) => {
        const job = await api(`jobs/${m.id}`, { token: m.token }).catch(() => null);
        if (job && (job.status === 'queued' || job.status === 'running')) pending.set(m.id, job);
      }),
  );
  if (!alive()) return undefined;

  const row = (m) => {
    const r = byId.get(m.id);
    const job = pending.get(m.id);
    const target = r?.host ?? m.host ?? '—';
    if (r) {
      // 绘图对比没有总分：这一格放画作"相对官方的比例"
      const score = r.suite !== 'draw' ? html`<strong>${r.total ?? '—'}</strong> <span class="muted">${r.grade ?? ''}</span>` : r.ratio != null ? html`<strong>${Math.round(r.ratio * 100)}%</strong> <span class="muted">相对官方</span>` : '';
      return [fmtTime(r.createdAt), html`<a href="#/r/${m.id}">${target}</a>`, r.model, SUITE_TITLE[r.suite] ?? r.suite, score, verdictChip(r.tone, r.label), html`<a href="#/r/${m.id}">查看</a>`];
    }
    if (job) return [fmtTime(m.createdAt), html`<a href="#/job/${m.id}">${target}</a>`, m.model ?? '—', SUITE_TITLE[m.suite] ?? '—', '', `进行中（${job.done} / ${job.total}）`, html`<a href="#/job/${m.id}">看进度</a>`];
    return { cls: 'muted', cells: [fmtTime(m.createdAt), target, m.model ?? '—', SUITE_TITLE[m.suite] ?? '—', '', '没有报告（已取消、已删除或已过期）', html`<button class="link" type="button" data-remove="${m.id}">移除</button>`] };
  };

  view.innerHTML = String(html`<header class="pg-head"><p class="eyebrow">本机记录</p><h1 class="h1">我的报告</h1>
<p class="pg-lead">这个列表只保存在你当前的浏览器里；换一台设备或清除浏览器数据后就看不到了，但报告链接在过期前一直有效。被测的接口地址也只有这个浏览器看得到，分享出去的链接里没有。</p></header>
<section class="card">${tableOf(['时间', '目标', '模型', '套餐', '得分', '结论', '操作'], mine.map(row), { mode: 'rows', rowHead: 1 })}</section>`);

  const onClick = (e) => {
    const id = e.target.closest?.('[data-remove]')?.dataset.remove;
    if (!id) return;
    removeMine(id);
    e.target.closest('tr').remove();
  };
  view.addEventListener('click', onClick);
  return () => view.removeEventListener('click', onClick);
}

/** 验真只需要参与封印的那些字段：不上传测试图和请求明细，文件再大也只发几十 KB。 */
function sealedFields(r) {
  return {
    id: r.id,
    version: r.version,
    scoringVersion: r.scoringVersion,
    createdAt: r.createdAt,
    suite: r.suite,
    target: { host: r.target?.host, model: r.target?.model, protocol: r.target?.protocol },
    control: r.control ? { host: r.control.host } : null,
    status: r.status,
    verdict: { level: r.verdict?.level },
    score: { total: r.score?.total, raw: r.score?.raw, coverage: r.score?.coverage },
    dimensions: (r.dimensions ?? []).map((d) => ({ id: d.id, score: d.score })),
    probes: (r.probes ?? []).map((p) => ({ id: p.id, status: p.status, score: p.score, excused: p.excused })),
    findings: (r.findings ?? []).map((f) => ({ tone: f.tone, text: f.text })),
    seal: r.seal,
  };
}

/** 读出文件的文本。旧内核没有 file.text()，退回到 FileReader。 */
const readText = (file) =>
  typeof file.text === 'function'
    ? file.text()
    : new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = () => reject(new Error('文件读取失败。'));
        fr.readAsText(file);
      });

export async function verifyPage(view, alive, query) {
  // `#/verify?id=<id>&sig=<mac>`：证书二维码 / 验真链接打开时带参数，自动调用验真接口，不用上传文件。
  // 没有参数时保持原来的"上传报告 JSON"流程。
  const q = query || {};
  const autoId = typeof q.id === 'string' ? q.id.trim() : '';
  const autoSig = typeof q.sig === 'string' ? q.sig.trim() : '';
  const auto = autoId ? { id: autoId, sig: autoSig } : null;
  view.innerHTML = String(html`<header class="pg-head"><p class="eyebrow">防篡改</p><h1 class="h1">验真中心</h1></header>
${auto ? html`<section class="card" id="v-auto">
<h2>证书核验</h2>
<p>正在核对这份证书对应的报告记录与签章。报告编号和签章来自链接或二维码，不需要上传文件。</p>
<div id="v-auto-result" aria-live="polite"><p class="muted">正在核验…</p></div>
</section>` : ''}
<section class="card">
<h2>${auto ? '上传报告文件验真' : '报告文件验真'}</h2>
<p>每份报告出具时，检测站都用自己的密钥对结论、总分和每一项的状态做了签名（封印）。收到别人发来的报告时，把它的 <strong>JSON 版</strong>传到这里，可以确认分数和结论有没有被改过。</p>
<label class="filepick" for="v-file"><input class="offscreen" id="v-file" type="file" accept="application/json,.json"><span class="feat-ico">${icon('seal')}</span>
<span class="filepick-text"><strong>选择报告的 JSON 文件</strong><span id="v-name">在报告页点"下载 JSON"得到的文件，也可以直接拖到这里</span></span><span class="btn">选择文件</span></label>
<div id="v-result" aria-live="polite"></div>
<p class="muted">封印只能说明"这份报告确实出自本站且没有被改动"，不能说明被测的中转站现在还是这个表现。截图和 HTML 版无法验真，请向对方要 JSON 版，或直接要报告链接。</p></section>`);
  const out = view.querySelector('#v-result');
  const show = (el, tone, title, lines) => {
    el.innerHTML = String(html`<div class="verify tone-${tone}"><p class="verdict-label"><span class="chip-ico" aria-hidden="true">${tone === 'ok' ? '✓' : '✕'}</span>${title}</p>${lines.map((l) => html`<p>${l}</p>`)}</div>`);
  };
  // 证书链接自动核验：只展示结果，不写任何文件；失败（404/409/410/400）时把服务端的说明显示出来
  const autoOut = view.querySelector('#v-auto-result');
  if (auto && autoOut) {
    const linkId = /^[a-f0-9]{24}$/.test(auto.id) ? auto.id : '';
    const withLinks = (el) => {
      if (linkId) el.insertAdjacentHTML('beforeend', String(html`<p><a href="#/r/${linkId}">查看这份报告</a> · <a href="#/verify">换一份报告验真</a></p>`));
    };
    try {
      const r = await api(`verify/${encodeURIComponent(auto.id)}${auto.sig ? `?sig=${encodeURIComponent(auto.sig)}` : ''}`);
      if (alive && !alive()) return undefined;
      const s = r.summary || {};
      if (r.valid) {
        show(autoOut, 'ok', '证书有效', [
          r.reason,
          `证书编号：${r.cert_no ?? '—'} · 模型 ${s.model ?? '—'} · ${s.score ?? '—'} 分 · ${s.label ?? '—'}`,
          `检测于 ${fmtTime(s.createdAt)}${r.sig_matches === true ? ' · 签章一致' : ''}`,
        ]);
      } else {
        const lines = [r.reason];
        if (r.sig_matches === false) lines.push('链接里的签章与本站记录不一致：请向对方确认链接或二维码有没有被替换。');
        else if (r.summary) lines.push(`本站记录：${s.model ?? '—'} · ${s.score ?? '—'} 分 · ${s.label ?? '—'} · 检测于 ${fmtTime(s.createdAt)}`);
        if (r.cert_no) lines.push(`证书编号：${r.cert_no}`);
        show(autoOut, 'bad', '证书校验未通过', lines);
      }
      withLinks(autoOut);
    } catch (err) {
      if (alive && !alive()) return undefined;
      show(autoOut, 'bad', '校验失败', [err && err.message ? err.message : '连不上检测站，请稍后重试。']);
      withLinks(autoOut);
    }
  }
  const input = view.querySelector('#v-file');
  const pick = view.querySelector('.filepick');
  // 拖放：把文件拖到选择框上也可以
  for (const type of ['dragenter', 'dragover']) pick.addEventListener(type, (e) => { e.preventDefault(); pick.classList.add('over'); });
  for (const type of ['dragleave', 'drop']) pick.addEventListener(type, (e) => { e.preventDefault(); pick.classList.remove('over'); });
  pick.addEventListener('drop', (e) => check(e.dataTransfer?.files?.[0]));
  input.addEventListener('change', (e) => check(e.target.files?.[0]));
  async function check(file) {
    if (!file) return;
    view.querySelector('#v-name').textContent = file.name;
    out.textContent = '正在校验…';
    let report;
    try {
      if (file.size > 40 * 1024 * 1024) throw new Error('文件太大，不像是本站导出的报告。');
      report = JSON.parse(await readText(file));
      if (!report || typeof report !== 'object' || !report.id) throw new Error('这个文件不是检测报告的 JSON。');
    } catch (err) {
      return show(out, 'bad', '无法读取这个文件', [err instanceof SyntaxError ? '文件内容不是合法的 JSON。' : err.message]);
    }
    try {
      const r = await api('verify', { method: 'POST', body: sealedFields(report) });
      if (r.valid) {
        return show(out, 'ok', '封印有效', [
          r.reason,
          `文件里记录的结论：${report.target?.host || (report.redacted ? '接口地址已隐藏' : '—')} · ${report.target?.model ?? '—'} · ${report.score?.total ?? '—'} 分 · ${report.verdict?.label ?? '—'} · 检测于 ${fmtTime(report.createdAt)}`,
          r.stored ? '本站仍保存着这份报告的原件。' : '本站已不再保存这份报告的原件（已过期或被删除），但封印本身仍然可以验证。',
        ]);
      }
      return show(out, 'bad', '封印无效', [r.reason, '不要相信这份文件里的分数和结论。']);
    } catch (err) {
      return show(out, 'bad', '校验失败', [err.message]);
    }
  }
  return undefined;
}
