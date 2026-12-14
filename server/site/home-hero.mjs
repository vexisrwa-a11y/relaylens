// 首页首屏：上面是主标题与几个数字，下面是通栏的检测台（带选项卡的表单卡片，浏览器接管）。
import { html } from '../../web/assets/util.mjs';
import { meter } from '../../web/assets/report-charts.mjs';
import { consoleTemplate } from '../../web/assets/home-view.mjs';
import { icon } from './icons.mjs';

// 示例报告卡片：数字是为了展示报告长什么样而编排的示意数据，卡片标题和图注都标明了"示例"
const SAMPLE_DIMS = [
  ['模型真实性', 41, 'bad'],
  ['计费与注入', 55, 'bad'],
  ['图片识别', 100, 'ok'],
  ['动图识别', 72, 'warn'],
];

export function preview() {
  return html`<figure class="lp-preview">
  <div class="pv-card">
    <div class="pv-bar"><span></span><span></span><span></span><b>检测报告 · 示例</b></div>
    <div class="pv-head">
      <p class="pv-score"><strong>59</strong><span>/ 100 · D</span></p>
      <div class="pv-meta">
        <span class="chip tone-bad"><span class="chip-ico" aria-hidden="true">✕</span>高风险</span>
        <code>api.re***.com</code>
        <span class="muted">claude-opus-5-5 · 深度审计</span>
      </div>
    </div>
    <ul class="pv-findings">
      <li class="tone-bad"><b>确凿</b>返回的型号在 opus / sonnet 之间变化：混合路由</li>
      <li class="tone-bad"><b>确凿</b>每个请求被注入约 2611 token 的隐藏提示词</li>
      <li class="tone-warn"><b>存疑</b>动态 GIF 只读到了第一帧</li>
    </ul>
    <div class="pv-dims">${SAMPLE_DIMS.map(([name, v, tone]) => html`<div class="pv-dim tone-${tone}"><span>${name}</span>${meter(v, tone, `${name} ${v} 分`)}<strong>${v}</strong></div>`)}</div>
  </div>
  <figcaption>示例：一个混合路由并注入隐藏提示词的中转站</figcaption>
</figure>`;
}

// 首屏左边深色卡片里的六个要点：检测最核心的六件事
const FEATS = ['型号指纹', '隐藏提示词', 'token 计费', '图片与动图', '渠道判定', '十域推理'];

/** @param {object} meta @param {{probes: number, dims: number, protocols: number, tricks: number}} n */
export function hero(meta, n) {
  const stats = [
    [n.probes, '项检测'],
    [n.dims, '大维度'],
    [n.protocols, '种协议'],
    [n.tricks, '种掺水手法'],
  ];
  return html`<section class="hero" data-home aria-labelledby="hero-h">
  <div class="hero-card">
    <div class="hero-main">
      <p class="hero-kicker">${icon('search', 15)}<span>中转站检测 · 模型检测 · 中转站掺水检测</span></p>
      <h1 id="hero-h"><span>多维模型检测</span><span>准确率 <em>99%</em></span><span class="hero-h1b">让中转站掺水 sm</span></h1>
      <p class="hero-lead">填一次接口地址和密钥，看中转站声称的模型和实际回答的是不是同一个。${n.probes} 项检测、${n.dims} 大维度，核查偷换模型、注入隐藏提示词、虚报 token、丢弃图片与动图 —— 每一条结论都附带可以复查的证据。</p>
    </div>
    <div class="hero-side">
      <ol class="hero-feats">${FEATS.map((f, i) => html`<li><b>${String(i + 1).padStart(2, '0')}</b>${f}</li>`)}</ol>
      <dl class="hero-stats">${stats.map(([v, label]) => html`<div><dt>${label}</dt><dd>${v}</dd></div>`)}</dl>
      <div class="hero-box">
        <p class="hero-box-h">${icon('seal', 15)}检测承诺</p>
        <ul class="hero-trust">
          <li>密钥只在内存里用一次，不落盘、不进日志</li>
          <li>无需注册，打开就能测，结果可以导出</li>
          <li>报告带签名，可在验真中心核对有没有被改过</li>
        </ul>
      </div>
    </div>
    <p class="hero-note">准确率基于内置 ${n.tricks} 种掺水场景与诚实站点的回归测试：掺水场景全部检出，诚实站点连续检测零误报。</p>
  </div>
  <div class="console" id="start" data-tabs>${consoleTemplate(meta)}</div>
</section>`;
}
