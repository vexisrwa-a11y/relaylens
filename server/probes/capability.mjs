// 参数与能力透传维度：你在请求里写的每一样东西，是否都原样到了模型手里。
import { probes as basic } from './capability-basic.mjs';
import { probes as tools } from './capability-tools.mjs';
import { probes as thinking } from './capability-thinking.mjs';
import { probes as advanced } from './capability-advanced.mjs';

export const probes = [...basic, ...tools, ...thinking, ...advanced];
