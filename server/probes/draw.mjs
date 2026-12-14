// 绘图对比（实验项，不属于九个维度，只在"绘图对比"里单独运行）。
//
// 让模型现场画一张静态插画和一段循环动画：题目（动物 × 交通工具 × 场景）和校验码每次随机。
// 画作本身是给人看的 —— 报告里把中转站和官方接口的同题画作并排放在一起；
// 同时把画作量化成几个客观指标（图形数量、路径细节、用色、渐变滤镜、动画数量），给出"相对官方的比例"。
//
// 判定很保守：模型的输出本来就有随机性，同一个模型两次画出来的精细度可以差出一倍。
//   - 没有官方对照：只展示、不判定（"仅记录"）；
//   - 有官方对照：精细度不到官方的四成才记为"存疑"，永远不会成为"确凿证据"；
//   - 不依赖对照的硬要求只有三条：给出了能渲染的 SVG、画面里有本次的校验码、要求动画时确实有动画。
import { randomCode } from '../util/rng.mjs';
import { round } from '../lib/answers.mjs';
import { pickSubject, drawPrompt } from '../lib/draw-subjects.mjs';
import { inspectSvg, detailIndex } from '../lib/svg.mjs';
import { userText } from './common.mjs';

const MAX_TOKENS = 16000;
/** 精细度低于官方的这个比例才算"明显更简单"。 */
export const DRAW_WARN_RATIO = 0.4;
/** 参与"相对官方比例"的指标：[键, 名称, 单位]。越大代表画得越细。 */
export const DRAW_METRICS = [
  ['detail', '精细度', '分'],
  ['shapes', '图形数量', '个'],
  ['pathCommands', '路径细节', '段'],
  ['colors', '用色数量', '种'],
  ['gradients', '渐变与滤镜', '处'],
  ['animations', '动画数量', '处'],
];

async function draw(t, motion) {
  const what = motion ? '循环动画' : '静态插画';
  const subject = pickSubject(t.rng);
  const code = randomCode(t.rng, 6);
  const r = await t.call(
    { messages: userText(drawPrompt(subject, code, motion)), maxTokens: MAX_TOKENS, stream: true },
    { label: what, timeoutMs: 420_000, retries: 1, oracle: { kind: 'draw', motion, code, animal: subject.animal, vehicle: subject.vehicle, scene: subject.scene } },
  );
  if (!r.ok) return t.upstreamError(r, `${what}的绘图请求`);
  const art = inspectSvg(r.response.text);
  const usage = r.response.usage ?? {};
  const base = { subject: subject.zh, code, motion };
  const cost = { outputTokens: usage.output ?? null, seconds: r.timing?.totalMs != null ? round(r.timing.totalMs / 1000, 1) : null };
  if (!art.ok) {
    return t.warn(`模型没有给出可渲染的 SVG（${art.reason}）。`, { ...base, art: null, metrics: { detail: 0, ...cost }, score: 0.2, finding: { tone: 'warn', text: `${what}：没有得到可渲染的 SVG` } });
  }
  const m = art.metrics;
  const metrics = { detail: detailIndex(m), shapes: m.shapes, pathCommands: m.pathCommands, colors: m.colors, gradients: m.gradients, animations: m.animations, bytes: m.bytes, ...cost };
  const codeOk = art.text.replace(/\s+/g, '').toUpperCase().includes(code);
  const facts = `${m.shapes} 个图形、${m.colors} 种颜色${m.gradients ? `、${m.gradients} 处渐变或滤镜` : ''}${motion ? `、${m.animations} 处动画` : ''}`;
  const out = {
    ...base,
    art: t.artwork(art.svg, { label: `${t.role === 'control' ? '官方' : '中转站'} · ${what}` }),
    metrics,
    codeOk,
    kv: {
      题目: subject.zh,
      校验码: `${code}（画面里${codeOk ? '有' : '没有'}）`,
      画面内容: facts,
      精细度: `${metrics.detail} 分（图形 + 路径细节 ×0.2 + 颜色 ×1.5 + 渐变滤镜 ×3 + 动画 ×4）`,
      输出: `${usage.output ?? '—'} token，用时 ${cost.seconds ?? '—'} 秒，SVG ${m.bytes} 字节`,
    },
    details: [art.truncated ? '输出在 </svg> 之前就结束了（多半是被 max_tokens 截断），检测站补齐了闭合标签后才得以渲染。' : null, art.removed ? `清洗时去掉了 ${art.removed} 处不允许的内容（脚本、外部链接、事件处理器等）。` : null].filter(Boolean),
  };
  if (!codeOk) {
    return t.warn(`画出来了（${facts}），但画面里没有本次的校验码 ${code}：可能是回放的旧回答，也可能是模型没有按要求作画。`, { ...out, score: 0.3, finding: { tone: 'warn', text: `${what}里没有本次的校验码，可能是回放的旧回答`, key: 'draw-code' } });
  }
  if (motion && m.animations === 0) {
    return t.warn(`要求画循环动画，但 SVG 里没有任何动画（${facts}）。`, { ...out, score: 0.5, finding: { tone: 'warn', text: '要求画循环动画，但画作里没有任何动画' } });
  }
  return t.info(`已完成：${facts}，校验码正确。${t.role === 'control' ? '' : '没有官方对照，只展示、不判定。'}`, out);
}

/**
 * 有官方对照时，按"精细度相对官方的比例"给目标站的画作下结论（原地修改 probes）。
 * 只处理还处于"仅记录"的项目：已经因为校验码、缺动画被标记的保持原判。
 */
export function compareDrawings(probes, controlProbes) {
  const byId = new Map(controlProbes.map((p) => [p.id, p]));
  for (const p of probes) {
    if (p.group !== 'draw') continue;
    const c = byId.get(p.id);
    const mine = p.metrics?.detail;
    const theirs = c?.metrics?.detail;
    if (!mine || !theirs || c.status === 'error') continue; // 有一边没画出来：无从比较
    const ratio = mine / theirs;
    p.ratio = round(ratio, 3);
    p.warnBelow = DRAW_WARN_RATIO; // 判定时用的门槛跟着报告走：以后门槛调整了，旧报告仍按当时的标准解释
    p.relation = ratio < DRAW_WARN_RATIO ? 'worse' : 'same';
    if (p.status !== 'info') continue;
    const pct = Math.round(ratio * 100);
    p.score = Math.min(1, round(ratio / 0.8, 2));
    if (ratio < DRAW_WARN_RATIO) {
      p.status = 'warn';
      p.summary = `精细度只有官方同题画作的 ${pct}%（${mine} 分对 ${theirs} 分），明显更简单：背后的模型可能弱于所选型号。`;
      p.finding = { tone: 'warn', text: `${p.title}的精细度只有官方同题画作的 ${pct}%`, key: 'draw-detail' };
    } else {
      p.status = 'pass';
      p.summary = `精细度是官方同题画作的 ${pct}%（${mine} 分对 ${theirs} 分），处在同一水平。`;
    }
  }
}

const COMMON = { group: 'draw', level: 'lab', severity: 'soft', comparable: true };

export const probes = [
  {
    ...COMMON,
    id: 'draw.static',
    title: '静态插画',
    desc: '随机出一道题（动物 × 交通工具 × 场景），让模型画一幅 SVG 插画，并在右下角写上本次的随机校验码。画作会原样展示；有官方对照时，与官方的同题画作并排比较。',
    weight: 5,
    cost: { req: 1, tin: 180, tout: 4000 },
    run: (t) => draw(t, false),
  },
  {
    ...COMMON,
    id: 'draw.motion',
    title: '循环动画',
    desc: '同样的出题方式，但要求画成一段无限循环的 SVG 动画（至少三处元素在动）。动画更考验模型：既要画得出来，还要让各部分的运动协调。',
    weight: 5,
    cost: { req: 1, tin: 230, tout: 6000 },
    run: (t) => draw(t, true),
  },
];
