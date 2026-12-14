// 探针注册表。顺序即报告里的展示顺序。
import { probes as connect } from './connect.mjs';
import { probes as channel } from './channel.mjs';
import { probes as identity } from './identity.mjs';
import { probes as billing } from './billing.mjs';
import { probes as vision } from './vision.mjs';
import { probes as animation } from './animation.mjs';
import { probes as capability } from './capability.mjs';
import { probes as stream } from './stream.mjs';
import { probes as stability } from './stability.mjs';
import { probes as security } from './security.mjs';
import { probes as draw } from './draw.mjs';

export const ALL_PROBES = [...connect, ...channel, ...identity, ...billing, ...vision, ...animation, ...capability, ...stream, ...security, ...stability];

/** 实验项（绘图对比）：不计入九个维度的 ALL_PROBES，由"绘图对比"单独运行。 */
export const LAB_PROBES = [...draw];

const seen = new Set();
for (const p of [...ALL_PROBES, ...LAB_PROBES]) {
  if (seen.has(p.id)) throw new Error(`探针 ID 重复：${p.id}`);
  seen.add(p.id);
  for (const k of ['id', 'group', 'title', 'desc', 'level', 'weight', 'run']) if (p[k] == null) throw new Error(`探针 ${p.id} 缺少字段 ${k}`);
}
for (const p of ALL_PROBES) for (const dep of p.after ?? []) if (!seen.has(dep)) throw new Error(`探针 ${p.id} 依赖了不存在的 ${dep}`);

export const PROBE_BY_ID = Object.fromEntries([...ALL_PROBES, ...LAB_PROBES].map((p) => [p.id, p]));
