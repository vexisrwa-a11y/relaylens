// 专题页：中转站掺水。手法清单来自内置的模拟中转站角色；"由哪些检测项识别"和结论取自回归测试的实际结果。
import { html, tableOf } from '../../web/assets/util.mjs';
import { topic } from './topic-frame.mjs';

// 角色 → [识别它的检测项, 深度审计下的结论]。与 scripts/persona-matrix.mjs --suite deep 的输出一致。
const CATCH = {
  downgrade: [['identity.self', 'identity.reasoning', 'identity.knowledge'], 'bad'],
  'fake-vision': [['vision.ocr', 'vision.billing', 'anim.gif'], 'bad'],
  'ocr-proxy': [['vision.scene', 'vision.plate', 'vision.billing'], 'bad'],
  downscale: [['vision.billing', 'vision.detail'], 'bad'],
  'all-frames': [['anim.gif', 'anim.apng', 'anim.webp'], 'warn'],
  injector: [['billing.injection', 'billing.inject-content'], 'bad'],
  'stealth-injector': [['billing.hidden-prefix'], 'warn'],
  inflator: [['billing.inflation', 'billing.count-tokens'], 'bad'],
  'no-cache': [['billing.cache'], 'warn'],
  'fake-stream': [['stream.realtime'], 'warn'],
  replayer: [['sec.replay', 'identity.fingerprint'], 'bad'],
  converter: [['connect.shape', 'cap.thinking', 'cap.strict'], 'warn'],
  lax: [['cap.strict', 'cap.stop', 'cap.structured'], 'warn'],
  nosystem: [['cap.system'], 'bad'],
  truncator: [['cap.multiturn', 'cap.maxtokens', 'cap.context'], 'bad'],
  adware: [['sec.tamper'], 'bad'],
  mixed: [['identity.consistency'], 'bad'],
  flaky: [['stab.success'], 'warn'],
  leaky: [['sec.leak'], 'warn'],
  'forged-sig': [['cap.signature'], 'bad'],
  ccmax: [['channel.claude', 'billing.inject-content'], 'warn'],
  kiro: [['channel.claude', 'billing.injection', 'cap.thinking'], 'bad'],
  'ds-proxy': [['channel.deepseek'], 'warn'],
};
const VERDICT = { bad: ['✕', '高风险'], warn: ['!', '存在疑点'] };

export function chanshui({ meta, site, tricks, personas }) {
  const titleOf = new Map(meta.probes.map((p) => [p.id, p.title]));
  const rows = Object.entries(personas)
    .filter(([id]) => id !== 'honest')
    .map(([id, desc]) => {
      const cut = desc.indexOf('：');
      const [probes, tone] = CATCH[id] ?? [[], 'warn'];
      return { name: cut > 0 ? desc.slice(0, cut) : desc, detail: cut > 0 ? desc.slice(cut + 1) : '', probes: probes.map((p) => titleOf.get(p)).filter(Boolean), tone };
    });
  return topic({
    site,
    slug: 'zhongzhuanzhan-chanshui',
    title: `中转站掺水检测：${tricks} 种常见掺水手法与识别方法 - ${site.name}`,
    description: `中转站掺水有哪些手法？模型降级偷换、隐藏提示词注入、token 虚报、吞缓存、假流式、丢图片、截断上下文、响应回放……本文列出 ${tricks} 种常见的中转站掺水方式，以及每一种由哪些检测项识别。`,
    keywords: '中转站掺水,中转站掺水检测,中转站掺水怎么查,模型降级,隐藏提示词,token虚报,假流式,中转站检测,模型检测',
    h1: `中转站掺水检测：${tricks} 种常见掺水手法与识别方法`,
    lead: '"掺水"的中转站看起来和正常的没有区别：接口能通，回答也像那么回事。区别藏在模型、账单和细节里。这里把常见的掺水手法逐一列出来，并说明每一种是怎么被检测出来的。',
    cta: '你用的中转站掺水了吗？测一次就知道',
    body: html`<h2>什么是中转站掺水</h2>
<p>中转站把官方大模型接口转卖给用户。<strong>中转站掺水</strong>，指的是它在转发的过程中做了手脚，让你付出的钱和拿到的服务对不上：用便宜模型冒充贵模型，给每个请求塞进隐藏提示词，虚报 token 用量，吞掉缓存折扣，丢弃图片和动图，截断上下文，或者干脆拿旧响应冒充新回答。</p>
<p>掺水之所以难发现，是因为大多数时候接口"照样能用"。只有用专门设计的题目去核对，才能把这些差异变成证据。</p>
<h2>${tricks} 种中转站掺水手法，以及怎么识别</h2>
<p>下表中的每一种手法，都在检测站内置的模拟中转站上有对应的角色。每次更新检测引擎，都要对这些角色全部重测一遍：每一种都被检出、诚实的站点零误报，才算通过。</p>
<div class="card">${tableOf(['掺水手法', '表现', '对应检测项', '检测结论'], rows.map((r) => [r.name, r.detail, r.probes.join('、'), html`<span class="chip tone-${r.tone}"><span class="chip-ico" aria-hidden="true">${VERDICT[r.tone][0]}</span>${VERDICT[r.tone][1]}</span>`]), { mode: 'stack', wide: [1] })}</div>
<p class="muted">"检测结论"是深度审计套餐在内置回归测试中对该手法给出的结论。</p>
<h2>确凿证据与疑点：怎么判断是不是掺水</h2>
<p>不是所有异常都等于掺水。检测站把发现分成两类：</p>
<ul>
<li><strong>确凿证据</strong>：可以直接量出来、其他原因解释不了的事实。比如返回的型号在几次请求之间变化，每个请求固定多出上千 token 的输入，图片里的验证码完全读不出来。出现一条，结论就是"高风险"，总分最高 59 分。</li>
<li><strong>疑点</strong>：值得警惕、但也可能有正当解释的现象。比如协议是转换出来的、网关不校验参数、成功率偏低。它们让结论变成"存在疑点"，并按数量给总分封顶。</li>
</ul>
<p>模型本身的行为不应该算到中转站头上。填写<strong>官方对照组</strong>后，同一套题会在官方接口上再做一遍，官方也这样表现的项目会被豁免。</p>
<h2>发现中转站掺水之后</h2>
<ul>
<li><strong>把证据留下来。</strong>报告可以导出为 HTML、Markdown 或 JSON，并带有签名；别人拿到之后能在"验真中心"核对它没有被改过。</li>
<li><strong>排除偶然。</strong>换个时间再测一次，或者加上官方对照组复测。混合路由类的掺水时有时无，多测几次更容易抓到。</li>
<li><strong>拿报告去核实。</strong>每条结论都附带请求与响应原文，可以直接发给中转站的客服对质，或者作为更换渠道的依据。</li>
<li><strong>作废检测用的密钥。</strong>检测建议使用临时密钥，测完在中转站后台删除。</li>
</ul>
<p>想了解完整的检测范围，见<a href="zhongzhuanzhan-jiance">中转站检测</a>；模型真伪是怎么鉴别的，见<a href="moxing-jiance">模型检测</a>。</p>`,
  });
}
