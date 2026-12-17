// 首页与专题页共用的文案数据：掺水手法、检测流程、可信依据、常见问题。
// 常见问题同时输出为结构化数据（FAQPage），所以答案写成不依赖页面上下文的完整句子。

export const TRICKS = [
  { icon: 'swap', title: '模型降级与偷换', text: '标着 Opus，实际跑的是便宜模型；或者在几条渠道之间混合路由，时真时假。', probes: ['identity.fingerprint', 'identity.reasoning', 'identity.consistency'] },
  { icon: 'layers', title: '隐藏提示词注入', text: '每个请求被偷偷套上几千 token 的系统提示词，既多花钱，又改变模型的回答。', probes: ['billing.injection', 'billing.inject-content', 'billing.hidden-prefix'] },
  { icon: 'gauge', title: 'Token 虚报', text: '同一段输入，上报的用量比官方算法多出一截，账单悄悄变贵。', probes: ['billing.inflation', 'billing.count-tokens', 'billing.usage'] },
  { icon: 'database', title: '缓存折扣被吞', text: '提示词缓存被忽略，或者折扣进了中转站的口袋，长上下文一直按全价计费。', probes: ['billing.cache'] },
  { icon: 'image', title: '图片与动图被丢弃', text: '图片没送到模型、被 OCR 替身代答、被偷偷压缩；动图只看第一帧。', probes: ['vision.ocr', 'vision.scene', 'vision.detail', 'anim.gif'] },
  { icon: 'zap', title: '假流式', text: '全部生成完才一次性吐出，首字延迟和"打字机效果"都是演出来的。', probes: ['stream.realtime', 'stream.sse'] },
  { icon: 'sliders', title: '参数被吞、上下文被截断', text: 'system、max_tokens、工具调用、思维链被改写或丢弃，长对话被悄悄截掉。', probes: ['cap.system', 'cap.multiturn', 'cap.signature', 'cap.strict'] },
  { icon: 'replay', title: '回放与篡改', text: '拿旧响应冒充新回答，或者在回复里夹带广告和推广链接。', probes: ['sec.replay', 'sec.tamper'] },
];

export const STEPS = [
  { icon: 'key', title: '填入地址与密钥', text: '中转站的 Base URL、一把 API 密钥、要检测的模型名。建议用临时密钥，测完作废。' },
  { icon: 'search', title: '自动完成多维检测', text: '检测站按你选的套餐向中转站发出请求：指纹题、计费核对、现场生成的图片与动图、流式与参数透传。' },
  { icon: 'report', title: '拿到带证据的报告', text: '总分、结论、每个维度的得分，以及每一项的请求与响应原文。可导出 HTML / Markdown / JSON。' },
];

export const PROOFS = [
  { icon: 'fingerprint', title: '数字指纹归因', text: '让模型凭第一反应写出几百个整数，不同模型的取数分布各不相同。和 83 个模型的基线库比对，就知道实际是谁在回答。' },
  { icon: 'dice', title: '题目现场生成', text: '图片、动图、验证码、推理题每次检测都随机生成，中转站背不了答案，也没法对检测流量特殊照顾。' },
  { icon: 'scale', title: '官方对照组', text: '同一套题可以在官方接口上同步再做一遍。官方也这样表现的项目，不会算到中转站头上。' },
  { icon: 'seal', title: '报告封印可验真', text: '每份报告都带签名。导出的报告哪怕只改了一个分数，上传验真时都会被识别出来。' },
];

// 首页「关于」区块：四张说明卡片，和 target 的 About 区一样把"我们查什么、怎么查、怎么保护你"讲清楚。
export const ABOUT = [
  {
    icon: 'fingerprint',
    title: '模型指纹与反作弊',
    text: '数字与行为双基线比对。数字指纹只在 99% 以上置信度指向另一个模型时才扣分；同步识别查表、静态回放与伪造签名，现场生成的图片和推理题让中转站背不了答案。',
  },
  {
    icon: 'key',
    title: '渠道鉴定与官 Key 标识',
    text: 'Claude、DeepSeek、GPT、Kimi 各有专项渠道鉴定：官 Key、订阅号池、云厂商、IDE 逆向、第三方托管。GPT 通过 OpenAI Responses 官方协议实测，是官 Key 会在报告和证书上直接标出。',
  },
  {
    icon: 'layers',
    title: '多模态与协议透传',
    text: '图片、动图、PDF、工具调用、思维链、缓存、流式和参数透传逐项核对；隐藏提示词、Token 虚报、上下文截断都按证据分级，不靠单条迹象下结论。',
  },
  {
    icon: 'lock',
    title: '公共 API 与隐私保护',
    text: '提供 OpenAPI 3.1 公共检测接口供脚本与 Agent 接入；API Key 只在单次检测内存中调用，绝不落盘、不进日志，接口地址只有发起者看得到，报告可验真。',
  },
];

/** @param {{probes: number, dims: number, tricks: number, feed?: boolean, suites: {title: string, estimate: {inputTokens: number, outputTokens: number, requests: number}}[]}} n */
export function faq(n) {
  const wan = (v) => (v >= 10000 ? `${(v / 10000).toFixed(1).replace(/\.0$/, '')} 万` : String(v));
  const cost = n.suites.map((s) => `${s.title}约 ${s.estimate.requests} 次请求、输入 ${wan(s.estimate.inputTokens)} token、输出 ${wan(s.estimate.outputTokens)} token`).join('；');
  return [
    ['什么是中转站掺水？', '中转站（API 中转、转售网关）把官方大模型接口转卖给用户。中转站掺水，指的是它在转发过程中做了手脚：用便宜模型冒充贵模型、给请求注入隐藏提示词、虚报 token 用量、丢弃图片和动图、截断上下文、用旧响应冒充新回答等。用户付的是正价，拿到的却是打了折扣的服务。'],
    ['模型检测是怎么判断模型真伪的？', `模型检测不依赖模型的自我介绍。它综合返回的型号、身份自述、数字指纹归因、推理能力、知识截止时间和多次请求的一致性六项证据，判断接口背后实际是哪个模型在回答；再加上计费、图片、动图、流式、参数透传等维度，一共 ${n.probes} 项检测、${n.dims} 大维度。`],
    ['中转站检测的准确率有多高？', `在内置的 ${n.tricks} 种掺水场景回归测试中，掺水行为全部被检出；对诚实站点连续检测零误报，综合准确率超过 99%。真实网关上模型的回答有随机性，拿不准的项目可以填写官方对照组，让同一道题在官方接口上也做一遍。`],
    ['做一次中转站检测要消耗多少 token？', `消耗的是被检测密钥的额度：${cost}。这是按官方口径估算的；如果中转站自己加了隐藏提示词，实际消耗会更多 —— 这正是检测要查出来的东西。`],
    ['我的 API 密钥安全吗？', '密钥只在检测进行期间保存在服务器内存里，检测一结束就清除，不写入磁盘、不进日志，也不会出现在报告里。仍然建议使用一把临时密钥，检测完成后在中转站后台作废。'],
    ['支持检测哪些模型和协议？', 'Claude、GPT、Gemini、DeepSeek、Kimi 等主流模型都可以检测。协议支持 Anthropic Messages、OpenAI Chat Completions、OpenAI Responses 和 Gemini generateContent 四种，默认自动探测中转站实际使用的协议。渠道鉴定覆盖 Claude、DeepSeek、GPT、Kimi 的专项判定，其他模型也会给出协议通道兜底；每次检测都会报出上游渠道。'],
    ['检测报告可以分享和下载吗？', '可以。每份报告有一个只有知道链接才能打开的地址，在报告页点"分享"就能复制链接或用手机扫码打开；也可以下载为独立的 HTML、Markdown 或 JSON 文件、打印成 PDF，或导出带二维码验真的高清鉴定证书 PNG。报告带有签名，拿到之后可以在"验真中心"核对它有没有被改过。别人打开你分享的链接时，看不到被测的接口地址。'],
    ...(n.feed
      ? [['全站报告会公开我检测的中转站地址吗？', '不会。全站报告只列出模型、得分、结论、实测消耗和检测时间；接口地址、域名和 IP 只有发起检测的那个浏览器看得到。把报告链接分享给别人、或者别人从全站报告点进来，看到和下载到的都是隐藏了地址的版本（同样带签名，可以验真）。不想出现在全站报告里，检测时取消"公开本次结果"的勾选，之后也可以在报告页随时撤回。']]
      : []),
    ['绘图对比是怎么回事？', '绘图对比让模型现场画一幅 SVG 插画和一段循环动画：题目（动物、交通工具、场景）和校验码每次随机。填了官方对照时，官方接口用同一道题也画一遍，两幅画并排展示，并把画作量化成"相对官方的比例"。它已经移到侧边栏的「绘图对比」栏目，首页不再占一大块；单凭画作最多只会给出"存在疑点"，完整的结论以接口检测为准。'],
    ['GPT 渠道鉴定是怎么判断官方 Key 的？', '检测站会直接向网关的 /v1/responses 发几组只有 OpenAI 官方协议才会严格处理的请求：原生 SSE 事件流、非法 input 结构和非法协议枚举。官方 API Key 会按官方规则拒绝非法结构；返回 200 软着陆、缺少 Responses 原生协议或带 Azure / 第三方特征的，不会被标成官 Key。全部核心校验通过且没有软着陆的，会标为 OpenAI 官方 API Key（1P 直连）或 Codex OAuth 官方通道，并在报告里展开每一项校验明细。'],
  ];
}
