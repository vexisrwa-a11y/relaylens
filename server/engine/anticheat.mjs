// 跨探针的反作弊信号。
//
// 针对的是这样一类中转站：识别出"这是检测站发来的题"，于是用本地脚本/题库/旧响应作答，
// 而给普通用户的仍是掺水的模型。单看某一道题的答案看不出来，但请求流水会露馅：
// 用量是 0、响应 ID 重复、长文本瞬间返回、ID 带着本地伪造的标记。

// 伪造标记必须是 ID 里被分隔符隔开的一整段（msg_local_xxx、chatcmpl-mock-1、fake.123），而且整段同为小写或同为大写。
// 官方 ID 的主体是 20 位以上的随机串，里面碰巧拼出 "MOck" 这样的片段并不罕见（一次检测上百个 ID，约 0.5% 的概率撞上），不能算数。
const MARKERS = ['local', 'mock', 'fake', 'replay', 'dummy', 'stub'];
const SYNTHETIC_ID_RE = new RegExp(`(?:^|[_\\-.:])(?:${[...MARKERS, ...MARKERS.map((m) => m.toUpperCase())].join('|')})(?=[_\\-.:]|$)`);

export const hasSyntheticMarker = (id) => typeof id === 'string' && SYNTHETIC_ID_RE.test(id);

/** @param {object[]} calls Task.record 记下的调用流水 */
export function crossProbeSignals(calls) {
  const signals = [];
  const ok = calls.filter((c) => c.ok && !c.intended);

  // 1) 有正文却上报 0 token：回答不是模型生成的
  const zero = ok.filter((c) => c.usagePresent && c.input === 0 && c.output === 0 && c.textLen > 0);
  if (zero.length >= 2) {
    signals.push({
      code: 'zero_token_replay',
      title: '有回答却不计 token',
      detail: `${zero.length} 次请求返回了正文，用量却是 input=0 / output=0（${[...new Set(zero.map((c) => c.probe))].slice(0, 4).join('、')}）。真实模型的回答不可能不消耗 token，这些回答来自本地脚本或回放。`,
      dimension: 'security',
    });
  }

  // 2) 不同请求拿到同一个响应 ID：回放了旧响应
  const byId = new Map();
  for (const c of ok) {
    if (!c.id) continue;
    if (!byId.has(c.id)) byId.set(c.id, []);
    byId.get(c.id).push(c);
  }
  const dup = [...byId.entries()].filter(([, list]) => list.length >= 2);
  if (dup.length) {
    const [id, list] = dup[0];
    signals.push({
      code: 'duplicate_response_id',
      title: '多次请求返回同一个响应 ID',
      detail: `响应 ID ${id.slice(0, 28)}… 在 ${list.length} 次不同的请求中重复出现（共 ${dup.length} 组重复）。每次真实调用的 ID 都是唯一的，重复说明返回的是缓存下来的旧响应。`,
      dimension: 'security',
    });
  }

  // 3) ID 带本地伪造标记
  const synthetic = ok.flatMap((c) => [c.id, ...(c.toolIds ?? [])]).filter(hasSyntheticMarker);
  if (synthetic.length) {
    signals.push({
      code: 'synthetic_id',
      title: '响应 ID 带有本地伪造标记',
      detail: `例如 ${synthetic[0].slice(0, 40)}（共 ${synthetic.length} 个）：这类 ID 不是任何官方上游生成的。`,
      dimension: 'security',
    });
  }

  // 4) 长回答瞬间返回：比任何模型的生成速度都快
  const instant = ok.filter((c) => c.textLen >= 600 && c.ms != null && c.ms > 0 && c.ms < 250);
  if (instant.length >= 2) {
    signals.push({
      code: 'impossible_speed',
      title: '长回答瞬间返回',
      detail: `${instant.length} 次请求在 250 毫秒内返回了 600 字以上的正文（${instant.slice(0, 3).map((c) => `${c.textLen} 字 / ${Math.round(c.ms)}ms`).join('、')}），远快于模型的生成速度，属于查表或回放。`,
      dimension: 'security',
    });
  }
  return signals;
}
