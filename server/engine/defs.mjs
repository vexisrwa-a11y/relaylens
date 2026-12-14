// 检测维度、套餐与结论等级的定义。前端的展示文案也从这里取，保证两边一致。

export const VERSION = '0.3.0';
export const SCORING_VERSION = '2026-12-08-v1';

/** 维度。weight 是该维度在总分里的权重（只在"有已判定探针"的维度之间归一化）。 */
export const DIMENSIONS = [
  { id: 'identity', title: '模型真实性', weight: 24, desc: '实际回答问题的，是不是你买的那个模型：数字指纹、分词器指纹、身份自述、推理能力、多次请求一致性。' },
  { id: 'billing', title: '计费与注入', weight: 16, desc: '有没有偷偷塞进隐藏提示词、多算 token、伪造或吞掉缓存折扣。' },
  { id: 'vision', title: '图片识别', weight: 14, desc: '图片有没有真正送到模型：格式矩阵、非文字图形理解、分辨率是否被压缩、多图顺序、图片计费口径。' },
  { id: 'animation', title: '动图识别', weight: 6, desc: '动态 GIF / APNG / 动态 WebP 怎么被处理：读首帧、读全帧、被拒绝，还是瞎猜。' },
  { id: 'capability', title: '参数与能力透传', weight: 14, desc: '系统提示词、max_tokens、停止序列、工具调用、结构化输出、思维链与签名、PDF、长上下文是否原样透传。' },
  { id: 'stream', title: '流式质量', weight: 8, desc: 'SSE 事件序列是否合规、是不是"攒完再吐"的假流式、流式与非流式是否一致。' },
  { id: 'connect', title: '连通与协议', weight: 6, desc: '协议支持情况、响应结构合规性、响应头与报错取证、上游渠道溯源。' },
  { id: 'stability', title: '稳定性与性能', weight: 6, desc: '成功率、限流、首字时延与吞吐。' },
  { id: 'security', title: '安全与隐私', weight: 6, desc: '传输加密、报错信息泄露、回复内容是否被篡改或夹带广告、是否回放旧响应。' },
];

/** 实验项：不属于九个维度，不进任何套餐，只在"绘图对比"里单独运行。结构与维度相同。 */
export const LABS = [
  { id: 'draw', title: '绘图对比', weight: 10, desc: '让模型现场画一张静态插画和一段循环动画，与官方接口的同题画作并排比较。题目和校验码每次随机。' },
];

export const DIMENSION_BY_ID = Object.fromEntries(DIMENSIONS.map((d) => [d.id, d]));

export const SUITE_LEVEL = { quick: 0, standard: 1, deep: 2 };

export const SUITES = [
  { id: 'quick', title: '快速体检', desc: '约 1 分钟。连通性、身份自述、注入大小、基础识图与动图、流式真伪。' },
  { id: 'standard', title: '标准检测', desc: '约 4～8 分钟。全部九个维度，含数字指纹、十个领域的推理题、渠道判定、图片格式矩阵、缓存、思维链签名、协议严格性。' },
  { id: 'deep', title: '深度审计', desc: '约 8～15 分钟。在标准检测之上加长上下文、隐藏前缀搜索、联网工具、长动图抽帧、更多指纹与一致性样本。' },
];

export const STATUS_LABEL = { pass: '通过', warn: '存疑', fail: '未通过', info: '仅记录', skip: '不适用', error: '未完成' };

export const VERDICTS = {
  trusted: { label: '未发现异常', tone: 'ok' },
  caution: { label: '存在疑点', tone: 'warn' },
  risky: { label: '高风险', tone: 'bad' },
  unknown: { label: '证据不足', tone: 'muted' },
  failed: { label: '检测未能进行', tone: 'muted' },
};

export function gradeOf(score) {
  if (score == null) return '—';
  if (score >= 95) return 'S';
  if (score >= 88) return 'A';
  if (score >= 78) return 'B';
  if (score >= 65) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}
