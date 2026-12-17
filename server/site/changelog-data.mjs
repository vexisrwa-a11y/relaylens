// 开源仓库与更新日志。首页的更新日志卡片、/changelog 页、页脚和关于区块都读这里，改一处全站同步。

export const PROJECT = {
  name: 'RelayLens',
  site: '星辰模型检测',
  repo: 'https://github.com/vexisrwa-a11y/relaylens',
  issues: 'https://github.com/vexisrwa-a11y/relaylens/issues',
  releases: 'https://github.com/vexisrwa-a11y/relaylens/releases',
  license: 'MIT',
};

export const CHANGELOG = [
  {
    version: '0.4.0',
    date: '2026-12-17',
    title: '渠道鉴定全面升级 · 鉴定报告卡与公共 API',
    summary: '新增 GPT 渠道鉴定与 Kimi KVV；每次鉴定都会报出上游渠道，是官 Key 直接标记。全新鉴定报告卡、可下载的证书 PNG、OpenAPI 3.1 公共检测接口和单问单答一起上线，检测项扩充到 63 项。',
    items: [
      { tag: 'NEW', title: 'GPT 渠道鉴定', text: '基于 OpenAI Responses 官方协议实测，区分 OpenAI 官方 API Key（1P 直连）、Codex OAuth 官方通道、Azure OpenAI 与第三方中转。是官方 Key 会在报告、证书和列表里直接标出。' },
      { tag: 'NEW', title: 'Kimi KVV 与 DeepSeek 原厂升级', text: '接入 Kimi Vendor Verifier 的参数边界、1P 不可变参数锁、128 字符工具名与 Schema 正则校验；DeepSeek 增加 Logprobs、参数严格性与工具调用 ID 等原厂证据。' },
      { tag: 'NEW', title: '每次鉴定都报告渠道', text: 'Claude、DeepSeek、GPT、Kimi 各有专项渠道鉴定，其他模型也会给出协议通道兜底；没有渠道结论时不再留空。' },
      { tag: 'NEW', title: '鉴定报告卡与证书 PNG', text: '报告首页升级为高端鉴定证书卡：分数环、结论、渠道徽标、防伪印章、证书编号和二维码验真；可将整份报告导出为 2x 高清鉴定证书 PNG。' },
      { tag: 'NEW', title: '公共检测 API 与接口文档', text: '新增 OpenAPI 3.1 规范、POST /api/v1/audits 异步检测、轮询、单问单答与证书验真接口，并提供可直接复制的 cURL / JSON / Python / Node.js 示例。' },
      { tag: 'UPDATE', title: '首页改版与内容对齐', text: '对齐 chanshui.dev 的紧凑分栏与信息层级：首页绘图对比移入侧栏「绘图对比」，新增单问单答、cURL 粘贴导入、本地零信任运行、更新日志、开源地址与关于区块。' },
      { tag: 'UPDATE', title: '更准确的渠道证据链', text: '渠道结论同时给出把握程度、逐项校验和证据分；GPT / Kimi 的官方协议校验可展开查看每一项通过、未通过或参考项。Claude 签名新增 protobuf ch.f21 时间戳解析，区分现签、历史/缓存签与 v4 伪造信封。' },
      { tag: 'UPDATE', title: '模型指纹库更新至 83 个模型', text: '同步上游 2026-12-15 的数字基线：新增 GPT-6.3-Astra、DeepSeek-V4.1-Flash-1214、GLM-5.4、Qwen4 等 10 个模型，并同步 83 维参考 oracle；数字指纹归因更准。' },
      { tag: 'UPDATE', title: '知识截止题库扩至 2026-12', text: '新增第 98 届奥斯卡、2026 欧冠、NBA 总决赛、美加墨世界杯、诺贝尔文学奖与《时代》年度人物等锚点，旧模型冒充新模型时更容易在知识截止时间上露馅。' },
    ],
  },
  {
    version: '0.3.0',
    date: '2026-12-14',
    title: 'RelayLens 开源首发',
    summary: '九维度 60 项检测、四种协议、23 种掺水角色回归与全站报告一起开源；零依赖 Node.js，可完全自托管。',
    items: [
      { tag: 'NEW', title: '模型检测主引擎', text: '数字指纹归因、隐藏提示词注入、Token 计量、图片与动图识别、参数与能力透传、流式质量、协议与渠道、稳定性、安全与隐私，共九大维度 60 项检测。' },
      { tag: 'NEW', title: '渠道判定与推理表现', text: 'Claude 官方 Key / ccmax / Bedrock / Vertex / IDE 逆向，DeepSeek 官方 Key 与第三方托管；十个领域的现场随机推理题，逐题给出标准答案与得分。' },
      { tag: 'NEW', title: '报告、验真与绘图对比', text: '带签名的检测报告、全站公开报告、验真中心、HTML / Markdown / JSON 导出，以及让模型现场作画的「绘图对比」实验栏目。' },
      { tag: 'NEW', title: '开源与自托管', text: 'MIT 许可证，Node.js ≥ 22 零依赖运行；支持 Docker、systemd、nginx / Caddy 反向代理，接口地址只有检测者本人看得到。' },
    ],
  },
];

/** 首页更新日志卡片用：最新版本的全部条目 + 上一版本各取前两条。 */
export function latestChangelog() {
  const [latest, previous] = CHANGELOG;
  return [
    { ...latest, items: latest.items.slice(0, 5) },
    ...(previous ? [{ ...previous, items: previous.items.slice(0, 2) }] : []),
  ];
}
