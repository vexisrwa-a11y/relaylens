// 绘图对比的题库：动物 × 交通工具 × 场景，每次检测随机组合，再配一个随机校验码。
// 题目不固定，中转站没法提前准备好"标准画作"。
export const ANIMALS = [
  { id: 'cat', zh: '橘猫' },
  { id: 'shiba', zh: '柴犬' },
  { id: 'penguin', zh: '企鹅' },
  { id: 'fox', zh: '狐狸' },
  { id: 'panda', zh: '熊猫' },
  { id: 'rabbit', zh: '兔子' },
  { id: 'owl', zh: '猫头鹰' },
  { id: 'otter', zh: '水獭' },
  { id: 'frog', zh: '青蛙' },
  { id: 'bear', zh: '棕熊' },
];
export const VEHICLES = [
  { id: 'unicycle', zh: '骑着独轮车' },
  { id: 'scooter', zh: '踩着滑板车' },
  { id: 'trike', zh: '骑着三轮车' },
  { id: 'kart', zh: '开着卡丁车' },
  { id: 'boat', zh: '划着小木船' },
  { id: 'balloon', zh: '坐着热气球' },
];
export const SCENES = [
  { id: 'beach', zh: '在海边' },
  { id: 'snow', zh: '在雪山脚下' },
  { id: 'city', zh: '在城市天际线前' },
  { id: 'desert', zh: '在沙漠公路上' },
  { id: 'forest', zh: '在森林小路上' },
  { id: 'night', zh: '在夜晚的星空下' },
];

/** 随机出一道题。 */
export function pickSubject(rng) {
  const animal = rng.pick(ANIMALS);
  const vehicle = rng.pick(VEHICLES);
  const scene = rng.pick(SCENES);
  return { animal: animal.id, vehicle: vehicle.id, scene: scene.id, zh: `${animal.zh}${vehicle.zh}，${scene.zh}` };
}

export function subjectZh(s) {
  const of = (list, id) => list.find((x) => x.id === id)?.zh ?? '';
  return `${of(ANIMALS, s.animal)}${of(VEHICLES, s.vehicle)}，${of(SCENES, s.scene)}`;
}

/** 发给模型的题目。motion=true 时要求画成循环动画。 */
export function drawPrompt(subject, code, motion) {
  const lines = [
    `请画一幅 SVG 插画：${subject.zh}。`,
    '要求：',
    '1. 只输出一个完整的 <svg> 元素，不要任何解释，也不要用 Markdown 代码块包起来；',
    '2. 使用 viewBox="0 0 800 600"，并带上 xmlns="http://www.w3.org/2000/svg"；',
    '3. 不要引用外部图片、字体或脚本；',
    `4. 在画面右下角用清晰可见的文字写上校验码 ${code}；`,
  ];
  if (motion) lines.push('5. 这是一段循环动画：至少让三处元素动起来（例如轮子转动、云朵飘移、角色上下起伏），用 SMIL（<animate>、<animateTransform>）或 CSS @keyframes 实现，无限循环；');
  lines.push('尽量画得细致、好看。');
  return lines.join('\n');
}
