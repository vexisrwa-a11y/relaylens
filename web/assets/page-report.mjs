// 报告页：页眉里的操作（分享、公开、删除）、下载与打印、鉴定证书弹层 + 报告正文。
// 发起检测的浏览器带着所有者令牌来取报告，看到的是完整版；别人打开同一个链接，拿到的是服务端去掉了接口地址的版本。
import { api, getMeta } from './api.mjs';
import { tokenOf, removeMine } from './local.mjs';
import { html, fmtTime, HIDDEN_NOTE } from './util.mjs';
import { icon } from './icons.mjs';
import { renderReport } from './report-view.mjs';
import { attachChartHover } from './chart-hover.mjs';
import { reveal } from './form-kit.mjs';
import { qrSvg } from './qr.mjs';
import { renderCertificateCanvas, certificateFileName, downloadCanvasPng, certMeta } from './certificate.mjs';

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    ta.setAttribute('readonly', '');
    ta.className = 'offscreen';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/**
 * 下载导出文件。用 fetch 而不是普通链接：所有者要带上令牌（令牌只放在请求头里，不进地址），才能拿到含接口地址的完整版。
 * 文件名用服务端给的（Content-Disposition）。
 */
async function download(id, format, token, redact) {
  let res;
  try {
    res = await fetch(`api/reports/${id}/export?format=${format}${redact ? '&redact=1' : ''}`, { headers: token ? { 'X-Owner-Token': token } : {}, cache: 'no-store' });
  } catch {
    throw new Error('连不上检测站，请检查网络后重试。');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `下载失败（HTTP ${res.status}）`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `report-${id}.${format}`;
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.className = 'offscreen';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return name;
}

/** 报告还没出来、检测还在跑（比如别人发来的链接点得太早）：转到进度页。 */
async function stillRunning(id) {
  const job = await api(`jobs/${id}`).catch(() => null);
  return Boolean(job && (job.status === 'queued' || job.status === 'running'));
}

const FORMATS = [
  ['html', 'HTML', '离线也能打开的网页，和这里看到的一样'],
  ['md', 'Markdown', '纯文本，方便贴进文档或工单'],
  ['json', 'JSON', '完整数据，可以拿去验真中心核对'],
];

/** 当前页面的站点根地址（用于验真链接与证书二维码）：保留子路径、不带哈希。 */
function siteBase() {
  let dir = location.pathname;
  if (!/\/$/.test(dir)) {
    if (/\.(?:html?|php|aspx?)$/i.test(dir)) dir = dir.replace(/[^/]*$/, '');
    else dir += '/';
  }
  return `${location.origin}${dir}`;
}

/**
 * 鉴定证书弹层：div[role=dialog][aria-modal]（不用 <dialog>.showModal，旧内核也能用）。
 * 打开时把焦点移到弹层、锁住页面滚动；Esc / 点遮罩 / 关闭按钮都能关闭；关闭后把焦点还给触发按钮并恢复滚动。
 * 预览直接挂 Canvas（2 倍绘制），"下载 PNG"复用同一张画布。
 * @param {object} report
 * @param {() => {siteName?: string, siteUrl?: string|null, cert?: object|null}} getOpts
 */
function createCertModal(report, getOpts) {
  const host = document.createElement('div');
  host.innerHTML = String(html`<div class="cert-modal" id="cert-modal" hidden>
<div class="cert-dialog" role="dialog" aria-modal="true" aria-labelledby="cert-modal-title" aria-describedby="cert-modal-desc" tabindex="-1">
<div class="cert-dialog-h">
<p class="cert-dialog-kicker">${icon('seal', 15)}鉴定证书 · CERTIFICATE</p>
<h2 class="cert-dialog-title" id="cert-modal-title">模型鉴定证书 · ${report.target?.model ?? '—'}</h2>
<button class="cert-x" type="button" data-cert-close aria-label="关闭证书预览">${icon('close', 20)}</button>
</div>
<p class="cert-dialog-desc" id="cert-modal-desc">证书包含证书编号、模型、分数与等级、结论、渠道与官 Key 标记、Top 发现、维度得分、检测时间与验真二维码；下载的是 2 倍高清 PNG（3200 × 2240）。</p>
<div class="cert-stage" data-cert-stage><p class="cert-stage-note">正在绘制证书…</p></div>
<div class="cert-dialog-f">
<p class="cert-dialog-note" data-cert-note role="status"></p>
<div class="cert-dialog-actions"><button class="btn primary" type="button" data-cert-download>${icon('download', 15)}下载 PNG</button><button class="btn" type="button" data-cert-close>关闭</button></div>
</div>
</div>
</div>`);
  const modal = host.firstElementChild;
  if (!modal) throw new Error('证书弹层没能创建出来');
  document.body.append(modal);

  const stage = modal.querySelector('[data-cert-stage]');
  const note = modal.querySelector('[data-cert-note]');
  const dialog = modal.querySelector('.cert-dialog');
  let canvas = null;
  let lastFocus = null;

  const isOpen = () => !modal.hidden;
  const say = (text) => {
    if (note) note.textContent = text;
  };

  function ensureCanvas() {
    if (canvas) return canvas;
    try {
      canvas = renderCertificateCanvas(report, getOpts());
      if (stage) {
        stage.innerHTML = '';
        stage.append(canvas);
      }
      return canvas;
    } catch (err) {
      canvas = null;
      if (stage) {
        stage.innerHTML = '';
        const p = document.createElement('p');
        p.className = 'cert-stage-note';
        p.textContent = `证书生成失败：${err?.message ?? '未知原因'}`;
        stage.append(p);
      }
      throw err;
    }
  }

  function onKey(e) {
    if (!isOpen()) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    // 焦点留在弹层里：Tab 在首尾之间循环
    const list = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(
      (el) => !el.disabled && !el.hidden && el.offsetParent !== null,
    );
    if (!list.length) {
      e.preventDefault();
      dialog.focus({ preventScroll: true });
      return;
    }
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || active === dialog || !dialog.contains(active)) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      }
    } else if (active === last || !dialog.contains(active)) {
      e.preventDefault();
      first.focus({ preventScroll: true });
    }
  }

  function open(trigger) {
    if (isOpen()) return;
    // 触发按钮在 onClick 里会先被 disabled（焦点会掉到 body），所以优先记传进来的按钮；关闭后把焦点还给它
    lastFocus = trigger || document.activeElement;
    modal.hidden = false;
    document.documentElement.classList.add('cert-open');
    say('');
    try {
      ensureCanvas();
    } catch {
      /* 错误信息已经显示在 stage 里 */
    }
    dialog.focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    modal.hidden = true;
    document.documentElement.classList.remove('cert-open');
    say('');
    const back = lastFocus;
    lastFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) back.focus({ preventScroll: true });
  }

  async function save() {
    const btn = modal.querySelector('[data-cert-download]');
    if (btn) btn.disabled = true;
    try {
      const c = ensureCanvas();
      const name = certificateFileName(report, getOpts());
      await downloadCanvasPng(c, name);
      say(`已开始下载 ${name}（3200 × 2240 PNG）。`);
    } catch (err) {
      say(`下载失败：${err?.message ?? '请重试。'}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  const onClick = (e) => {
    const el = e.target && typeof e.target.closest === 'function' ? e.target : null;
    if (!el) return;
    if (el.closest('[data-cert-close]')) {
      e.preventDefault();
      close();
      return;
    }
    if (el.closest('[data-cert-download]')) {
      e.preventDefault();
      void save();
      return;
    }
    if (e.target === modal) close(); // 点遮罩关闭
  };

  modal.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);

  return {
    modal,
    open,
    close,
    ensureCanvas,
    save,
    destroy() {
      document.removeEventListener('keydown', onKey);
      modal.removeEventListener('click', onClick);
      close();
      modal.remove();
      canvas = null;
    },
  };
}

export async function reportPage(view, id, alive) {
  const token = tokenOf(id);
  let doc;
  let meta;
  try {
    [doc, meta] = await Promise.all([api(`reports/${id}`, { token }), getMeta()]);
  } catch (e) {
    if (!alive()) return undefined;
    if (e.status === 404 && (await stillRunning(id))) {
      if (alive()) location.replace(`#/job/${id}`);
      return undefined;
    }
    if (!alive()) return undefined;
    view.innerHTML = String(html`<section class="card"><h2>打不开这份报告</h2><p>${e.message}</p><p><a href="#/mine">我的报告</a> · <a href="#/reports">全站报告</a> · <a href="#/">重新检测</a></p></section>`);
    return undefined;
  }
  if (!alive()) return undefined;
  const { report } = doc;
  const owner = Boolean(doc.owner && token);
  // 只有完成的正式检测才签发鉴定证书（失败、取消、绘图对比、演示数据不签发）
  const canCert = report.status === 'done' && report.suite !== 'draw' && !report.demo;
  // 绘图对比没有总分，不进全站报告；只选了部分维度的检测由服务端说明原因。被管理员撤下的报告不能再公开
  const canPublish = owner && meta.publicFeed && !report.demo && report.status === 'done' && report.suite !== 'draw' && !doc.locked;
  const link = `${location.origin}${location.pathname}#/r/${id}`;
  const siteUrl = siteBase();
  // 证书元信息优先用服务端 doc.cert；接口还没返回时由 certMeta 按编号规则兜底
  const opts = () => ({ siteName: meta.name, siteUrl, cert: doc.cert && typeof doc.cert === 'object' ? doc.cert : null });

  const ops = html`<div class="rp-actions" role="group" aria-label="报告操作">
<button class="btn primary" type="button" data-act="share" aria-expanded="false" aria-controls="share-box">${icon('share', 15)}分享</button>
${canPublish ? html`<button class="btn" type="button" data-act="publish" data-public="${doc.public ? 'true' : 'false'}">${doc.public ? '取消公开' : '公开结果'}</button>` : ''}
${owner ? html`<button class="btn danger" type="button" data-act="delete">删除</button>` : ''}
</div>`;
  const privacy = report.demo ? '这是演示报告，检测的是本站内置的模拟中转站。' : owner ? '接口地址只有你（这个浏览器）看得到：分享出去的链接、别人下载的文件里都没有它。' : '你看到的是分享版：被测的接口地址、域名和 IP 已隐藏，只有发起检测的人看得到。';
  const listed = owner ? (doc.public ? '结果已公开：模型、得分和这份报告出现在"全站报告"里（不含接口地址）。' : doc.locked ? '管理员已经把它从全站报告里撤下。' : '它没有出现在全站报告里。') : '';
  const tools = html`<div class="toolbar rp-tools" role="group" aria-label="下载与打印">
${canCert ? html`<button class="btn primary" type="button" data-act="cert" title="预览鉴定证书，可下载 2 倍高清 PNG">${icon('seal', 15)}鉴定证书</button>
<button class="btn" type="button" data-act="cert-download" title="直接下载 3200 × 2240 的鉴定证书 PNG">${icon('download', 15)}下载证书 PNG</button>` : ''}
${FORMATS.map(([f, label, tip]) => html`<button class="btn" type="button" data-act="download" data-format="${f}" title="${tip}">${icon('download', 15)}下载 ${label}</button>`)}
<button class="btn" type="button" data-act="print" title="用浏览器的打印功能，可以另存为 PDF">${icon('printer', 15)}打印 / PDF</button>
</div>
${owner && !report.demo ? html`<label class="check rp-redact"><input type="checkbox" data-redact><span>下载的文件里隐藏接口地址（要转发给别人时勾上）</span></label>` : ''}
<div class="share-box" id="share-box" hidden>
<div class="share-main">
<p class="share-h">分享这份报告</p>
<div class="input-row"><input class="share-url" type="text" value="${link}" readonly aria-label="报告链接" spellcheck="false"><button class="btn primary" type="button" data-act="copy">${icon('copy', 15)}复制链接</button></div>
<p class="share-tip">${icon('hide', 14)}<span>${report.demo ? '演示报告里没有真实的地址。' : HIDDEN_NOTE}拿到链接的人能看到完整的结论和证据。</span></p>
<p class="share-more" data-native hidden><button class="btn" type="button" data-act="native">${icon('share', 15)}用其他应用分享…</button></p>
</div>
<figure class="share-qr">${qrSvg(link, { label: '报告链接的二维码' })}<figcaption>手机扫码打开</figcaption></figure>
</div>
<p class="toolbar-note" id="toolbar-note" role="status">报告保存到 ${fmtTime(doc.expiresAt)}。${privacy}${listed}</p>`;
  const probeTools = report.probes.length ? html`<span class="probe-tools" role="group" aria-label="筛选检测项"><button class="btn" type="button" data-act="issues" aria-pressed="false">只看有问题的</button><button class="btn" type="button" data-act="expand">全部展开</button><button class="btn" type="button" data-act="collapse">全部收起</button></span>` : '';
  view.innerHTML = renderReport(report, { siteName: meta.name, siteUrl, cert: doc.cert && typeof doc.cert === 'object' ? doc.cert : null, metrics: meta.draw?.metrics, actions: ops, tools, probeTools, art: (probeId, side) => `api/reports/${id}/art/${encodeURIComponent(probeId)}${side === 'control' ? '?side=control' : ''}` });

  const note = view.querySelector('#toolbar-note');
  const box = view.querySelector('#share-box');
  const say = (text) => {
    note.textContent = text;
  };
  if (typeof navigator.share === 'function') view.querySelector('[data-native]').hidden = false;
  attachChartHover(view);
  const stopReveal = reveal(view);
  let certUi = null;
  if (canCert) {
    try {
      certUi = createCertModal(report, opts);
    } catch (err) {
      // 弹层创建失败（极旧内核等）：不影响报告阅读，下载按钮会给出错误提示
      certUi = null;
    }
  }

  const probes = () => [...view.querySelectorAll('details.probe')];
  const actions = {
    issues(btn) {
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      for (const p of probes()) p.hidden = on && !['fail', 'warn'].includes(p.dataset.status);
      for (const d of view.querySelectorAll('section.dim')) d.hidden = on && ![...d.querySelectorAll('details.probe')].some((p) => !p.hidden);
      say(on ? '只显示"未通过"和"存疑"的检测项。再点一次恢复全部。' : '已恢复显示全部检测项。');
    },
    expand() {
      for (const p of probes()) p.open = true;
    },
    collapse() {
      for (const p of probes()) p.open = false;
    },
    share(btn) {
      const open = box.hidden;
      box.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) {
        const input = box.querySelector('.share-url');
        input.focus({ preventScroll: true });
        input.select();
        if (box.getBoundingClientRect().bottom > window.innerHeight) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    },
    async copy() {
      say((await copyText(link)) ? '报告链接已复制。拿到链接的人能看到结论和证据，看不到接口地址。' : '复制失败，请手动复制上面的链接。');
    },
    async native() {
      try {
        await navigator.share({ title: document.title, text: `${report.target.model} 的检测报告`, url: link });
      } catch (err) {
        if (err?.name !== 'AbortError') say('系统分享没有成功，请改用"复制链接"。');
      }
    },
    cert(btn) {
      if (!certUi) {
        say('当前浏览器无法打开证书预览，请改用"下载证书 PNG"。');
        return;
      }
      certUi.open(btn);
    },
    async 'cert-download'() {
      if (!certUi) throw new Error('当前浏览器不支持生成证书图片，请换一个浏览器再试。');
      const canvas = certUi.ensureCanvas();
      const name = certificateFileName(report, opts());
      await downloadCanvasPng(canvas, name);
      say(`已开始下载 ${name}（3200 × 2240 PNG）。证书编号 ${certMeta(report, opts()).certNo}。`);
    },
    async download(btn) {
      const redact = !owner || Boolean(view.querySelector('[data-redact]')?.checked);
      const name = await download(id, btn.dataset.format, owner ? token : null, owner && redact);
      say(`已开始下载 ${name}。${redact ? '文件里不含接口地址，可以放心转发。' : '这是完整版，含接口地址，请只发给信任的人；要转发给别人，先勾选"下载的文件里隐藏接口地址"。'}`);
    },
    print() {
      // 打印前把所有检测项展开，纸面上也能看到证据
      for (const p of probes()) p.open = true;
      window.print();
    },
    async publish(btn) {
      // 按钮的文字就是它要做的事（"公开结果" / "取消公开"），当前状态记在 data-public 上
      const next = btn.dataset.public !== 'true';
      const r = await api(`reports/${id}/publish`, { method: 'POST', token, body: { public: next } });
      btn.dataset.public = String(r.public);
      btn.textContent = r.public ? '取消公开' : '公开结果';
      say(r.public ? '结果已公开：模型、得分和这份报告会出现在"全站报告"里，不含接口地址。' : '已取消公开：它不再出现在全站报告里。');
      document.dispatchEvent(new Event('relaylens:feed'));
    },
    async delete() {
      if (!window.confirm('删除后无法恢复，分享出去的链接也会失效。确定删除这份报告吗？')) return;
      await api(`reports/${id}`, { method: 'DELETE', token });
      removeMine(id);
      document.dispatchEvent(new Event('relaylens:feed'));
      location.hash = '#/mine';
    },
  };

  const onClick = async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn || !actions[btn.dataset.act]) return;
    btn.disabled = true;
    try {
      await actions[btn.dataset.act](btn);
    } catch (err) {
      say(err.message);
    } finally {
      btn.disabled = false;
    }
  };
  view.addEventListener('click', onClick);
  return () => {
    view.removeEventListener('click', onClick);
    certUi?.destroy();
    stopReveal?.();
  };
}
