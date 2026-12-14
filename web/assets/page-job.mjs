// 检测进度页：每秒向服务器问一次进度，完成后跳到报告。
import { api, getMeta } from './api.mjs';
import { listMine, tokenOf } from './local.mjs';
import { html, STATUS, SUITE_TITLE, fmtDuration } from './util.mjs';

export async function jobPage(view, id, alive) {
  const meta = await getMeta();
  if (!alive()) return undefined;
  const mine = listMine().find((x) => x.id === id);
  const token = tokenOf(id);
  let timer = null;
  let stopped = false;

  view.innerHTML = String(html`
<section class="card job">
  <p class="eyebrow">检测进行中</p>
  <h1 class="job-h1">${mine?.host ?? '检测任务'}</h1>
  <p class="lead" id="job-stage" aria-live="polite">正在连接…</p>
  <div class="bar" id="job-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="检测进度"><div class="bar-fill"></div></div>
  <p class="muted" id="job-count"></p>
  <div class="job-actions">${token ? html`<button class="btn" id="job-cancel" type="button">取消检测</button>` : ''}<span class="hint">可以关掉这个页面，检测会继续进行；结果在"我的报告"里。</span></div>
  ${mine?.suite === 'draw' ? html`<p class="note">模型正在现场作画：一幅画通常要 1～3 分钟，循环动画更久一些。画完后会与官方接口的同题画作并排展示。</p>` : ''}
</section>
<div id="job-list" class="job-list"></div>`);

  const stage = view.querySelector('#job-stage');
  const bar = view.querySelector('#job-bar');
  const fill = bar.querySelector('.bar-fill');
  const count = view.querySelector('#job-count');
  const list = view.querySelector('#job-list');
  const rows = new Map();

  const build = (job) => {
    list.innerHTML = String(html`${[...meta.dimensions, ...(meta.labs ?? [])].map((d) => {
      const ps = job.probes.filter((p) => p.group === d.id);
      if (!ps.length) return '';
      return html`<section class="card job-dim"><h2>${d.title}</h2><ul class="job-probes">${ps.map((p) => html`<li class="job-probe" data-id="${p.id}"><span class="state" aria-hidden="true"></span><span class="job-name">${p.title}</span><span class="job-sum"></span></li>`)}</ul></section>`;
    })}`);
    for (const li of list.querySelectorAll('.job-probe')) rows.set(li.dataset.id, li);
  };

  const update = (job) => {
    if (!rows.size) build(job);
    // 不是自己发起的检测（别人发来的进度链接）：标题用模型名，看不到被测的地址
    if (!mine && job.model) view.querySelector('.job-h1').textContent = job.model;
    const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
    fill.style.width = `${pct}%`;
    bar.setAttribute('aria-valuenow', String(pct));
    stage.textContent = job.status === 'queued' ? `排队中，前面还有 ${Math.max(0, job.queuePosition - 1)} 个检测` : job.stageText;
    const ctl = job.control && job.control.total ? ` · 对照组 ${job.control.done} / ${job.control.total} 项` : '';
    count.textContent = `${job.model} · ${SUITE_TITLE[job.suite] ?? job.suite} · 已完成 ${job.done} / ${job.total} 项${ctl} · 已用 ${fmtDuration(job.elapsedMs)}`;
    for (const p of job.probes) {
      const li = rows.get(p.id);
      if (!li || li.dataset.state === `${p.state}:${p.status ?? ''}`) continue;
      li.dataset.state = `${p.state}:${p.status ?? ''}`;
      const state = li.querySelector('.state');
      const sum = li.querySelector('.job-sum');
      if (p.state === 'done') {
        const s = STATUS[p.status] ?? STATUS.error;
        state.className = `state chip-ico tone-${s.tone}`;
        state.textContent = s.icon;
        sum.textContent = `${s.label}：${p.summary ?? ''}`;
      } else if (p.state === 'running') {
        state.className = 'state spin';
        state.textContent = '';
        sum.textContent = '检测中…';
      }
    }
  };

  const finish = (title, text) => {
    view.querySelector('.eyebrow').textContent = title;
    stage.textContent = text;
    view.querySelector('#job-cancel')?.remove();
  };

  const tick = async () => {
    try {
      const job = await api(`jobs/${id}`, { token });
      if (stopped || !alive()) return;
      update(job);
      if (job.reportId && (job.status === 'done' || job.status === 'failed')) {
        document.dispatchEvent(new Event('relaylens:feed')); // 侧边栏的检测次数和最近公开的检测跟着刷新
        return void location.replace(`#/r/${job.reportId}`);
      }
      if (job.status === 'cancelled') return void finish('检测已取消', '这次检测被取消了，没有生成报告。');
      if (job.status === 'failed') return void finish('检测没有完成', job.error ?? '检测站内部错误。');
      timer = setTimeout(tick, 1000);
    } catch (e) {
      if (stopped || !alive()) return;
      if (e.status === 404) {
        const found = await api('reports/lookup', { method: 'POST', body: { ids: [id] } }).catch(() => null);
        if (found?.reports?.length) return void location.replace(`#/r/${id}`);
        return void finish('找不到这个检测', '它可能被取消了，或者检测站重启过。请重新发起检测。');
      }
      stage.textContent = `${e.message}（稍后自动重试）`;
      timer = setTimeout(tick, 3000);
    }
  };

  view.querySelector('#job-cancel')?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      await api(`jobs/${id}/cancel`, { method: 'POST', token });
    } catch (err) {
      stage.textContent = err.message;
      e.currentTarget.disabled = false;
    }
  });

  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
