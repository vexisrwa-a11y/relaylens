// 评分标准：怎么用、评分规则、图片与动图专项、绘图对比、全部检测项、常见问题。检测项目录直接取自服务端，不会和实际不一致。
import { getMeta } from './api.mjs';
import { html, SUITE_TITLE, fmtNum, tableOf } from './util.mjs';

const SEVERITY = { hard: '硬指标', soft: '软指标', info: '仅参考' };

export async function docsPage(view, alive) {
  const meta = await getMeta();
  if (!alive()) return undefined;
  const totalWeight = meta.dimensions.reduce((a, d) => a + d.weight, 0);
  const draw = (meta.labs ?? []).find((l) => l.id === 'draw');
  view.innerHTML = String(html`
<header class="pg-head"><p class="eyebrow">知识库</p><h1 class="h1">评分标准</h1>
<p class="pg-lead">每一项怎么测、怎么判、怎么计分，都写在这里。检测项目录直接取自检测引擎，和实际运行的完全一致。</p></header>
<article class="docs">
<section class="card"><h2>它在查什么</h2>
<p class="lead">中转站（API 转售网关）把官方模型的接口转卖给你。它可能原样转发，也可能在中间做手脚：换成便宜的模型、塞进一段你看不到的提示词、把图片丢掉让模型瞎猜、多算 token。这个站的工作，就是用一套现场生成的题目把这些手脚找出来，并把证据摆给你看。</p>
<h2>怎么用</h2>
<ol class="details">
<li>在<a href="#/">工作台</a>填入中转站的接口地址、API 密钥和你要检测的模型名，选一个套餐，点"开始检测"。</li>
<li>检测站会以你的名义向这个中转站发出几十到一百多次请求（会消耗你密钥里的额度；提交之前，表单下方会给出这一次的估算用量）。</li>
<li>检测完成后生成报告：总分、结论、主要发现，以及每一项的证据 —— 发了什么、模型回了什么、token 怎么计的。</li>
<li>报告可以导出为 HTML（离线可看）、Markdown 或 JSON，也可以直接把链接发给别人。</li>
</ol></section>

<section class="card"><h2>评分规则</h2>
<p>每个检测项的结果是六种之一：<strong>通过</strong>（记 1 分）、<strong>存疑</strong>（记 0.5 分，部分项有更细的分值）、<strong>未通过</strong>（记 0 分）、<strong>仅记录</strong>（没有官方基线，不计分）、<strong>不适用</strong>（这个模型或协议没有这项能力，不计分）、<strong>未完成</strong>（请求失败没拿到结果，不计分，只降低覆盖率）。</p>
<p>维度得分是维度内各项按权重的平均；总分是各维度得分按下表权重的平均。</p>
${tableOf(['维度', '权重', '占比', '检测项', '看什么'], meta.dimensions.map((d) => [d.title, d.weight, `${Math.round((d.weight / totalWeight) * 100)}%`, `${meta.probes.filter((p) => p.group === d.id).length} 项`, { v: d.desc, cls: 'muted' }]), { mode: 'stack', inline: true, wide: [4] })}
<h3>为什么总分有上限</h3>
<p>加权平均有个毛病：一个中转站换了模型，但其余五十多项都正常，平均下来还能有九十分。所以总分另有封顶规则：</p>
<ul class="details">
<li>出现 1 项<strong>确凿证据</strong>（例如模型自称是另一家的、图片根本没到模型、回复被塞了广告）：总分最高 59，结论为"高风险"。</li>
<li>出现 2 项及以上确凿证据：总分最高 39。</li>
<li>没有确凿证据但有疑点：按"异常 ×2 + 疑点 ×1"累计，累计 1 封顶 94、达到 2 封顶 87、达到 4 封顶 77、达到 6 封顶 64。也就是说，只要有任何疑点就拿不到 S。</li>
</ul>
<h3>结论与等级</h3>
<ul class="details">
<li><strong>未发现异常</strong>：没有任何异常或疑点，且总分不低于 85。</li>
<li><strong>存在疑点</strong>：有异常或疑点，但没有确凿证据。</li>
<li><strong>高风险</strong>：有确凿证据，或总分低于 60。</li>
<li><strong>证据不足</strong>：覆盖率低于 60%，大部分检测没拿到结果。</li>
<li>等级：S ≥ 95，A ≥ 88，B ≥ 78，C ≥ 65，D ≥ 50，其余为 F。</li>
</ul></section>

<section class="card"><h2>图片与动图专项</h2>
<p>图片是中转站最容易动手脚、用户又最难察觉的地方。检测用的每一张图都是<strong>现场随机生成</strong>的（验证码、图形、图表、色点图），不存在"背答案"的可能；报告里会把发出去的图原样展示出来。</p>
<ul class="details">
<li><strong>假识图</strong>：图片在转发时被丢掉，模型只看到文字提问，于是编一个答案。验证码读错且答非所问，就是这种情况。</li>
<li><strong>OCR 替身</strong>：图片先被 OCR 成文字，再交给一个不带视觉的便宜模型。文字图能读，但数图形、看色点图、读图表就露馅。</li>
<li><strong>压图</strong>：图片被缩小后再转发以节省成本。大字能读，16 像素的小字读不出。</li>
<li><strong>图片计费</strong>：官方按图片的像素尺寸计 token。计出来的数对不上任何一家官方算法，或者图片根本不计 token，说明图片没有以图片的形式进入模型。</li>
<li><strong>动图（GIF / APNG / 动态 WebP）</strong>：每一帧是一个不同的验证码。官方接口通常只读首帧；读出全部帧，说明网关把动图拆成了多张图（并按帧收费）；答案和哪一帧都对不上，说明模型在瞎猜。动图的输入 token 与对应静态图的比值也会一并给出。</li>
<li><strong>运动方向</strong>：一个方块在几帧里朝某个方向移动。只看首帧的模型应当回答"静止"；能说出方向，说明多帧都到了模型。</li>
</ul></section>

${draw ? html`<section class="card" id="doc-draw"><h2>绘图对比（实验项）</h2>
<p>${draw.desc}它不属于九个维度，也不进任何套餐，在<a href="#/draw">绘图对比</a>里单独运行。</p>
<ul class="details">
<li><strong>出题</strong>：动物 × 交通工具 × 场景随机组合，外加一个 6 位校验码，要求写在画面右下角。画面里没有本次的校验码，说明拿到的可能是旧回答。</li>
<li><strong>展示</strong>：模型给出的 SVG 经过清洗（去掉脚本、外部链接、事件处理器）后，只以图片的形式显示，浏览器不会执行其中任何代码。</li>
<li><strong>量化</strong>：精细度 = 图形数量 + 路径细节 × 0.2 + 用色数量 × 1.5 + 渐变与滤镜 × 3 + 动画数量 × 4。报告里的"相对官方的比例"，就是中转站的数值除以官方同题画作的数值。</li>
<li><strong>判定</strong>：没有官方对照时只展示、不判定；有官方对照时，精细度不到官方的 ${Math.round((meta.draw?.warnRatio ?? 0.4) * 100)}% 记为"存疑"。模型作画本身有随机性，所以单凭画作最多只会给出"存在疑点"，不会凭两幅画判成高风险；只有请求流水里出现确凿证据（长回答瞬间返回、有回答却不计 token、响应 ID 重复等）时，结论才会是"高风险"。</li>
</ul>
${tableOf(['项目', '画什么、怎么判', '预计输出'], draw.probes.map((p) => [p.title, p.desc, `约 ${fmtNum(p.cost.tout)} token`]), { mode: 'stack', inline: true, wide: [1] })}</section>` : ''}

<section class="card"><h2>全部 ${meta.probes.length} 项检测</h2>
<p class="muted">"硬指标"未通过基本可以确定有问题；"软指标"可能有正当原因；"仅参考"不计分。套餐一栏表示从哪个套餐开始包含这一项。</p>
${meta.dimensions.map((d) => html`<h3 id="doc-${d.id}">${d.title}</h3>
${tableOf(['检测项', '测什么、怎么判', '套餐', '类型', '权重'], meta.probes.filter((p) => p.group === d.id).map((p) => [p.title, p.desc, SUITE_TITLE[p.level], SEVERITY[p.severity] ?? p.severity, p.weight]), { mode: 'stack', inline: true, wide: [1] })}`)}
</section>

<section class="card"><h2>常见问题</h2>
<h3>我的密钥安全吗？</h3>
<p>密钥只在检测进行期间保存在服务器内存里，检测结束立即清除；不写入磁盘、不进日志，报告里的请求明细也会把密钥抹掉。即便如此，仍然建议用一把临时密钥来检测，检测完就在中转站后台作废 —— 这是对任何第三方工具都适用的习惯。</p>
<h3>检测要花多少钱？</h3>
<p>${meta.suites.map((s) => `${s.title}约 ${s.estimate.requests} 次请求、输入 ${fmtNum(s.estimate.inputTokens)} / 输出 ${fmtNum(s.estimate.outputTokens)} token`).join('；')}。实际费用取决于中转站的价格和模型：带思考的模型输出会更多。</p>
<h3>为什么有"官方对照组"？</h3>
<p>模型自己也会出错：小模型推理题做不全，有的模型不擅长数图形。如果你有官方接口的密钥，可以配成对照组：同一套题（同一个随机种子、同样的图片）在官方接口上也做一遍。官方接口同样没通过的项目会被标为"对照组豁免"，不算中转站的问题。</p>
<h3>"存疑"是不是说明它在作弊？</h3>
<p>不一定。存疑表示"和官方行为不一样，值得留意"，例如响应 ID 不是官方格式（可能只是走了云厂商的渠道）。只有标了"确凿证据"的项，才是技术上很难有别的解释的。</p>
<h3>这个检测有什么局限？</h3>
<ul class="details">
<li>它只反映检测当时、这把密钥、这个模型的表现。中转站可以在检测之后换渠道，也可以对不同的用户区别对待。</li>
<li>它是黑盒检测，只能从响应里推断。足够用心的中转站可以专门识别并放行检测流量 —— 报告里的"反作弊信号"就是针对这种情况的，但不能保证抓到所有手法。</li>
<li>没有收录的新模型缺少官方基线，一部分检测只能"仅记录"。</li>
</ul>
<h3>报告保存多久？谁能看到？</h3>
<p>报告保存 ${meta.limits.reportTtlDays} 天，到期自动删除。报告没有登录保护：知道链接的人都能查看结论和证据，所以链接本身就是访问凭证。发起检测的浏览器可以随时删除报告。</p>
<p>被测的接口地址、域名和 IP 只有发起检测的浏览器看得到。别人打开分享出去的链接、从全站报告里点进来、下载报告文件，拿到的都是隐藏了地址的版本（报告里写着"仅检测者可见"），这个版本同样带封印，可以在<a href="#/verify">验真中心</a>核对。</p>
${meta.publicFeed ? html`<h3>全站报告里有什么？</h3>
<p>检测表单上有一个默认勾选的"公开本次结果"：勾选时，模型、得分、结论、实测消耗和这份报告会出现在<a href="#/reports">全站报告</a>里，不含接口地址、域名和密钥；取消勾选，报告就只有拿到链接的人能看到。公开之后，也可以在报告页随时撤回。绘图对比、只选了部分维度的检测没有可比的总分，不会出现在全站报告里。</p>` : ''}
<h3>限额</h3>
<p>为了不被滥用，每个 IP 每小时最多发起 ${meta.limits.jobsPerHour} 次检测，同时进行的不超过 ${meta.limits.perIpActive} 个。检测站不会访问内网地址。</p></section>

<section class="card"><h2>致谢</h2>
<p>检测思路参考了开源项目 <a href="https://github.com/kiss-kedaya/chanshui" rel="noopener noreferrer" target="_blank">chanshui（掺水）</a>，数字指纹方法来自 <a href="https://github.com/Ikaleio/lm-detector" rel="noopener noreferrer" target="_blank">lm-detector</a> 与 ModelTrace（均为 MIT 许可）。本站的检测引擎是独立实现的，并在其基础上增加了图片格式矩阵、动图逐帧、图片计费口径、协议严格性、流式时间线、反作弊信号等检测。</p>
<p class="muted">${meta.name} · 检测引擎 ${meta.version} · 评分规则 ${meta.scoringVersion}</p></section>
</article>`);
  return undefined;
}
