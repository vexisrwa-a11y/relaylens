// 关键词专题页（中转站检测 / 模型检测 / 中转站掺水）。数字和检测项名称都取自检测引擎，不会和实际功能脱节。
import { html, tableOf } from '../../web/assets/util.mjs';
import { topic, wan } from './topic-frame.mjs';
import { chanshui } from './topic-chanshui.mjs';

function jiance({ meta, site, tricks }) {
  const n = meta.probes.length;
  const dims = meta.dimensions.length;
  const count = (g) => meta.probes.filter((p) => p.group === g).length;
  return topic({
    site,
    slug: 'zhongzhuanzhan-jiance',
    title: `中转站检测：${dims} 大维度一次测清 API 中转站 - ${site.name}`,
    description: `中转站检测怎么做？${site.name}从模型真实性、计费与注入、图片与动图识别、参数透传、流式、稳定性、安全等 ${dims} 大维度、${n} 项检测，核查 API 中转站是否货真价实，并出具带证据的中转站检测报告。`,
    keywords: '中转站检测,API中转站检测,中转站测评,中转站怎么检测,中转站检测报告,模型检测,中转站掺水检测',
    h1: `中转站检测：一次测清 API 中转站的 ${dims} 个维度`,
    lead: '中转站把官方大模型接口转卖给你。可它转发的到底是不是你买的模型、有没有多收钱，只看回答是看不出来的。中转站检测，就是用一套设计好的题目和核对方法，把这些问题逐项查清。',
    cta: '几分钟，给你的中转站做一次完整检测',
    body: html`<h2>什么是中转站检测</h2>
<p>中转站（也叫 API 中转、转售网关）把官方的大模型接口包装后转卖，价格通常比官方低。<strong>中转站检测</strong>是站在使用者一侧做的黑盒测试：检测站像普通客户端一样调用中转站的接口，发出一组专门设计的请求，再把返回的内容、用量和时序，与官方接口应有的表现逐项比对。整个过程不需要中转站配合，也不需要它的后台权限。</p>
<h2>为什么要做中转站检测</h2>
<ul>
<li><strong>价格差的背后可能是服务差。</strong>模型被降级、被偷换，或者一部分请求被混合路由到便宜渠道，凭使用感受很难发现。</li>
<li><strong>账单没法自证。</strong>token 用量是中转站自己上报的，有没有虚报、有没有偷偷注入隐藏提示词，只有核对才知道。</li>
<li><strong>功能可能被悄悄阉割。</strong>图片、动图、工具调用、思维链、提示词缓存，任何一环被吞掉，接口照样"能用"。</li>
<li><strong>稳定性和安全同样是成本。</strong>频繁的 502、报错里带出的内网信息、回复里夹带的广告，都值得在大量使用之前先查一遍。</li>
</ul>
<h2>中转站检测测什么：${dims} 大维度、${n} 项检测</h2>
<div class="card">${tableOf(['维度', '权重', '检测项', '看什么'], meta.dimensions.map((d) => [d.title, d.weight, `${count(d.id)} 项`, d.desc]), { mode: 'stack', inline: true, wide: [3] })}</div>
<p>每一项具体怎么测、怎么判，见<a href="./#/docs">评分标准</a>；常见的掺水方式与对应的检测项，见<a href="zhongzhuanzhan-chanshui">中转站掺水的 ${tricks} 种手法</a>。</p>
<h2>三档检测套餐</h2>
<div class="card">${tableOf(['套餐', '检测项', '请求数', '输入 token', '输出 token', '适合'], meta.suites.map((s) => [s.title, `${s.estimate.probes} 项`, `约 ${s.estimate.requests}`, `约 ${wan(s.estimate.inputTokens)}`, `约 ${wan(s.estimate.outputTokens)}`, s.desc]), { mode: 'stack', inline: true, wide: [5] })}</div>
<p>消耗的是被检测密钥的额度，数字按官方计价口径估算。中转站如果自己加了隐藏提示词，实际消耗会更多 —— 这正是检测要查出来的东西。</p>
<h2>中转站检测报告怎么读</h2>
<p>报告给出一个 0～100 的总分和一个结论。总分由各维度得分按权重加权平均，再按证据<strong>封顶</strong>：出现 1 条确凿证据，总分最高 59 分；2 条及以上最高 39 分。没有确凿证据但存在疑点时，按疑点数量封顶在 94、87、77 或 64 分。结论分为"未发现异常""存在疑点""高风险"；检测项大面积没跑完时，结论是"证据不足"，只降低覆盖率，不扣分。</p>
<p>每个检测项都可以展开，看到发出的请求、收到的响应、期望值与实际值；图片和动图类的检测会附上发出去的原图。报告可以导出为 HTML、Markdown 或 JSON，并带有签名，可在"验真中心"核对是否被改过。</p>
<h2>中转站会不会识别出检测流量、特殊照顾？</h2>
<p>检测用的题目、图片、动图和验证码每次都随机生成，没有固定题库可背。检测站还会交叉核对整次检测的请求流水：有回答却不计 token、不同请求返回同一个响应 ID、长回答瞬间返回、ID 带有本地伪造标记，这些"对着题库答题"的痕迹都会被单独标出来。</p>
<p>拿不准某一项是中转站的问题还是模型本身的行为时，可以填写<strong>官方对照组</strong>：同一套题在官方接口上同步再做一遍，官方也这样表现的项目，不会算到中转站头上。</p>`,
  });
}

function moxing({ meta, site }) {
  const of = (g) => meta.probes.filter((p) => p.group === g);
  const names = (g) => of(g).map((p) => p.title).join('、');
  return topic({
    site,
    slug: 'moxing-jiance',
    title: `模型检测：怎样鉴别 API 背后的模型真伪 - ${site.name}`,
    description: '模型检测用数字指纹归因、推理题、知识截止时间、身份自述和多次请求一致性等方法，鉴别 API 接口背后实际回答的是哪个模型，识别模型降级、模型偷换与混合路由。支持 Claude、GPT、Gemini 等主流模型的真伪检测。',
    keywords: '模型检测,模型真伪检测,模型降级检测,数字指纹,Claude模型检测,GPT模型检测,中转站模型检测,中转站检测',
    h1: '模型检测：怎样鉴别 API 背后的模型真伪',
    lead: '接口返回的 model 字段可以随便改，模型的自我介绍也可以被一段提示词教会。模型检测要回答的问题只有一个：实际在回答的，到底是哪个模型。',
    cta: '你的接口背后，是不是你买的那个模型？',
    body: html`<h2>模型检测要解决的问题</h2>
<p><strong>模型降级</strong>（用小模型冒充大模型）、<strong>模型偷换</strong>（换成另一家的模型）和<strong>混合路由</strong>（一部分请求走真模型，一部分走便宜渠道），是中转站最常见、也最难凭感觉发现的掺水方式：简单问题上小模型答得一样好，只有在难题、长上下文和细节上才露怯。模型检测把"感觉不太对"变成可以复查的证据。</p>
<h2>${of('identity').length} 项模型真实性检测</h2>
<ul>${of('identity').map((p) => html`<li><strong>${p.title}</strong>：${p.desc}</li>`)}</ul>
<h2>数字指纹：让模型自己暴露身份</h2>
<p>数字指纹是模型检测里最不依赖"模型怎么说"的一项。让模型凭第一反应写出几百个 1 到 355 之间的整数，不同模型的取数分布各不相同，而且相当稳定。把这次的分布与基线库里 83 个模型的分布比对，就能看出实际作答的更像哪个模型。它不受自我介绍和提示词的影响，中转站很难靠改写回复来伪装。</p>
<p>数字指纹也有局限：同一家族相邻版本之间分辨力有限。所以它从不单独下结论，而是与推理题、知识截止时间、多次请求一致性等证据合并判断。</p>
<h2>不止文字：图片与动图也是模型检测的一部分</h2>
<p>多模态能力是最容易被偷工减料的地方：图片被直接丢弃、先被 OCR 成文字再交给纯文本模型、被偷偷压小，动图只取第一帧。模型检测用现场生成的图片和动图（PNG、JPEG、WebP、GIF、APNG、动态 WebP）逐项核对，每次的文字、颜色、位置都随机，背不了答案。</p>
<ul>
<li><strong>图片识别 ${of('vision').length} 项</strong>：${names('vision')}。</li>
<li><strong>动图识别 ${of('animation').length} 项</strong>：${names('animation')}。</li>
</ul>
<h2>支持检测哪些模型</h2>
<p>Claude（Opus、Sonnet、Haiku、Fable 等系列）、GPT、Gemini、DeepSeek 等主流模型都可以检测，模型名填你在中转站上实际调用的名字即可。协议支持 ${meta.protocols.filter((p) => p.id !== 'auto').map((p) => p.label).join('、')}，默认自动探测。</p>
<h2>用官方对照组排除模型自身的波动</h2>
<p>大模型的回答带有随机性，个别题目官方接口自己也可能答错。填写官方对照组后，同一套题会在官方接口上同步再做一遍：两边表现一致的项目被豁免，只有中转站明显更差的项目才计入结论。这样得到的模型检测结果，针对的是中转站，而不是模型本身。</p>
<p>模型真实性只是其中一个维度。完整的检测范围见<a href="zhongzhuanzhan-jiance">中转站检测</a>，掺水方式与识别方法见<a href="zhongzhuanzhan-chanshui">中转站掺水</a>。</p>`,
  });
}

export const TOPIC_BUILDERS = {
  'zhongzhuanzhan-jiance': jiance,
  'moxing-jiance': moxing,
  'zhongzhuanzhan-chanshui': chanshui,
};
