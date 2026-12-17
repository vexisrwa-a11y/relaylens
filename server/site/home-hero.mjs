// 首页首屏：左边是深色的"你的模型，掺水了吗？"介绍卡（要点 + 更新日志），右边是检测台。
// 结构对齐 chanshui.dev：先回答"这里能查什么"，再让访客填网关；首页不再放绘图对比大区块，它只在侧边栏的「绘图对比」里。
import { html } from '../../web/assets/util.mjs';
import { meter } from '../../web/assets/report-charts.mjs';
import { consoleTemplate } from '../../web/assets/home-view.mjs';
import { icon } from './icons.mjs';
import { PROJECT, latestChangelog } from './changelog-data.mjs';

// 示例报告卡片：数字是为了展示报告长什么样而编排的示意数据，卡片标题和图注都标明了"示例"。
// 视觉上做成一张"鉴定证书卡"：深色底、暖金描边、渠道徽标、防伪编号和得分环。真实报告由报告页渲染。
const SAMPLE_DIMS = [
  ['模型真实性', 41, 'bad'],
  ['计费与注入', 55, 'bad'],
  ['图片识别', 100, 'ok'],
  ['动图识别', 72, 'warn'],
];

export function preview() {
  return html`<figure class="lp-preview">
  <div class="pv-card">
    <div class="pv-top">
      <p class="pv-brand"><span class="pv-seal">${icon('seal', 18)}</span><span><b>${PROJECT.site}</b><small>MODEL AUDIT CERTIFICATE</small></span></p>
      <span class="pv-certno">XC-20261217-7C6435AC</span>
    </div>
    <div class="pv-head">
      <p class="pv-score"><strong>59</strong><span>/ 100 · D</span></p>
      <div class="pv-meta">
        <span class="chip tone-bad"><span class="chip-ico" aria-hidden="true">✕</span>高风险</span>
        <code>api.re***.com</code>
        <span class="muted">claude-opus-5-5 · 深度审计</span>
      </div>
    </div>
    <p class="pv-channel"><span>渠道鉴定</span><b>第三方中转 · 混合路由</b><em>非官方 Key</em></p>
    <ul class="pv-findings">
      <li class="tone-bad"><b>确凿</b>返回的型号在 opus / sonnet 之间变化：混合路由</li>
      <li class="tone-bad"><b>确凿</b>每个请求被注入约 2611 token 的隐藏提示词</li>
      <li class="tone-warn"><b>存疑</b>动态 GIF 只读到了第一帧</li>
    </ul>
    <div class="pv-dims">${SAMPLE_DIMS.map(([name, v, tone]) => html`<div class="pv-dim tone-${tone}"><span>${name}</span>${meter(v, tone, `${name} ${v} 分`)}<strong>${v}</strong></div>`)}</div>
    <p class="pv-foot"><span>报告编号 7c6435ac…</span><span>签名可验真 · 证书可导出</span></p>
  </div>
  <figcaption>示例：一个混合路由并注入隐藏提示词的中转站</figcaption>
</figure>`;
}

// 首屏左边深色卡片里的六个要点：检测最核心的六件事（和 target 的 01–06 一一对应）
const FEATS = ['模型指纹', '隐藏注入', '渠道鉴定', '推理表现', '识图能力', '反作弊拦截'];

const clip = (s, n) => {
  const text = String(s ?? '').replace(/\s+/g, ' ').trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

function changelogCard() {
  const list = latestChangelog();
  const latest = list[0];
  const previous = list[1];
  if (!latest) return '';
  return html`<div class="hero-log">
  <div class="hero-log-head"><span>${icon('refresh', 14)}更新日志</span><a href="changelog">全部版本${icon('arrow', 14)}</a></div>
  <p class="hero-log-meta"><b>v${latest.version}</b><time datetime="${latest.date}">${latest.date.slice(5)}</time><span class="hero-log-new">NEW</span></p>
  <ul class="hero-log-list">${latest.items.slice(0, 4).map((item) => html`<li><b>${item.title}</b><span>${clip(item.text, 38)}</span></li>`)}</ul>
  ${previous ? html`<a class="hero-log-prev" href="changelog#v${previous.version.replace(/\./g, '-')}"><b>v${previous.version}</b><time>${previous.date.slice(5)}</time><span>${previous.title}</span></a>` : ''}
</div>`;
}

/** @param {object} meta @param {{probes: number, dims: number, protocols: number, tricks: number}} n */
export function hero(meta, n) {
  return html`<section class="hero" data-home aria-labelledby="hero-h">
  <div class="hero-card">
    <div class="hero-main">
      <p class="hero-kicker">${icon('search', 15)}<span>中转站降智审计 · 模型检测台</span></p>
      <h1 id="hero-h"><span>你的模型，</span><span class="hero-h1b">掺水了吗？</span></h1>
      <p class="hero-lead">填一次网关，看声称模型和实际回答是不是同一只。${n.probes} 项探针、${n.dims} 大维度，核查偷换模型、隐藏注入、Token 虚报、图片与动图丢弃、假流式 —— 每一条结论都附带可以复查的证据，并且每次检测都会报出上游渠道。<strong>综合准确率 99%</strong>（基于内置 ${n.tricks} 种掺水场景与诚实站点的回归测试）。</p>
      <ol class="hero-feats">${FEATS.map((f, i) => html`<li><b>${String(i + 1).padStart(2, '0')}</b><span>${f}</span></li>`)}</ol>
      ${changelogCard()}
    </div>
    <div class="hero-foot"><span>${icon('seal', 15)}全流程公开探针 · 自动识别回放与伪造签名 · 官 Key 直接标记</span><a href="${PROJECT.repo}" target="_blank" rel="noopener">${icon('github', 15)}GitHub 开源地址</a></div>
  </div>
  <div class="console" id="start" data-tabs>${consoleTemplate(meta)}</div>
</section>`;
}
