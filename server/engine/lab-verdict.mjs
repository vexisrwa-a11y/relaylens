// 绘图对比（实验项）的结论。等级和常规检测是同一套，但规则不同：
//
//   · 单凭画作，最多只到"存在疑点"。模型作画本身有随机性，不能凭两张画就判成高风险。
//   · 请求流水里的确凿证据（跨探针的反作弊信号：瞬间返回、不计 token、响应 ID 重复……）不受这个限制 ——
//     它们与画得好不好无关，在哪个套餐里出现都是同样的分量。
//   · 没有官方对照时本来就不下结论，写成"仅展示"，而不是像出了问题一样的"证据不足"。
import { VERDICTS } from './defs.mjs';

const trimEnd = (s) => String(s ?? '').replace(/[。．.！!；;，,\s]+$/u, '');

/**
 * 就地改写 scored.verdict。
 * @param {{verdict: object, findings: object[]}} scored buildScore 的结果
 * @param {{probes: object[], control: null | {ok: boolean}}} ctx
 */
export function settleDrawVerdict(scored, { probes, control }) {
  const v = scored.verdict;
  if (v.level === 'failed') return v;
  const set = (level, headline, label = VERDICTS[level].label) => Object.assign(v, { level, tone: VERDICTS[level].tone, label, headline });
  // 画作类的检测项从不标记为"确凿"，所以这里的确凿证据只可能来自请求流水
  const hard = scored.findings.filter((f) => f.critical);
  if (hard.length) {
    const names = [...new Set(hard.map((f) => trimEnd(String(f.text).split('：')[0])))];
    return set('risky', `请求流水里有 ${hard.length} 项确凿的异常证据（${names.join('、')}）：这与画得好不好无关，说明回答不像是模型现场生成的`);
  }
  const compared = probes.filter((p) => p.ratio != null).length;
  const broken = probes.filter((p) => p.status === 'error').length;
  if (v.level === 'unknown') {
    if (!control) return set('unknown', '没有填写官方对照：只展示画作与各项指标，不做判定', '仅展示');
    if (!control.ok) return set('unknown', '官方对照没能用上：只展示画作与各项指标，不做判定', '仅展示');
    if (compared > 0) return set('unknown', `只有 ${compared} 幅画完成了比较${broken ? `，另外 ${broken} 幅请求失败` : ''}，证据不足以下结论，建议重新检测一次`);
    return set('unknown', `两边没有得到可以比较的画作${broken ? `（${broken} 幅请求失败）` : ''}`);
  }
  if (v.level === 'trusted') return set('trusted', '画作与官方接口的同题画作处在同一水平', '画作相当');
  return set('caution', `${trimEnd(v.reasons?.[0]) || '画作与官方接口的同题画作有差距'}。画作只是辅助信号，建议再做一次完整检测确认`);
}
