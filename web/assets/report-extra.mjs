// 报告里的两块专题：渠道判定、推理表现。和报告的其它部分一样是纯字符串，网页和导出共用。
//
// 渠道的数据有两个来源：报告顶层的 report.channel（列表页、排行榜、鉴定证书用）和做渠道判定的那个
// 检测项里的 probe.channel（带 rows / evidence / checks 等完整信息）。channelView() 把两边合并成
// 一份统一的视图：只有顶层、只有检测项、或者两边都没有（未鉴定）都能正常展示。
import { html, toneOfScore } from './util.mjs';
import { icon } from './icons.mjs';

const ICON = { ok: '✓', warn: '!', bad: '✕', muted: '?', info: 'i' };
const TONES = new Set(['ok', 'warn', 'bad', 'muted', 'info']);
const signed = (d) => (d > 0 ? `+${d}` : `−${Math.abs(d)}`);

// 只有这些 key / 状态才算"官 Key / 官方原厂通道"。GPT 的官方渠道用 official / official_api / official_codex，
// Claude 的官方 API Key 用 apikey，DeepSeek / Kimi 用 official。云厂商（Bedrock / Vertex）是正规渠道但不是官 Key。
const OFFICIAL_KEYS = new Set(['official', 'apikey', 'official_api', 'official_codex', 'official_1p', 'official-1p', '1p', 'first_party']);
const THIRD_KEYS = new Set(['thirdparty', 'third_party', 'thirdparty_hosted', 'opensource_3p', 'opensource', 'azure', 'azure_openai', 'convert']);
const KIND_TITLE = { claude: 'Claude 渠道', deepseek: 'DeepSeek 渠道', gpt: 'GPT 渠道', openai: 'GPT 渠道', kimi: 'Kimi 渠道', generic: '通用渠道' };
const MODE_LABEL = {
  official_api: 'OpenAI 1P 直连',
  official_codex: 'Codex OAuth / 官方网关',
  official_1p: '原厂 1P',
  official: '原厂官方',
  opensource_3p: '开源 3P',
  thirdparty: '第三方',
  third_party: '第三方',
  azure: 'Azure OpenAI',
  azure_openai: 'Azure OpenAI',
  unknown: '未知',
};
const STATUS_LABEL = { official: '官方', suspicious: '疑似异常', unofficial: '非官方', unknown: '无法判定' };

/** 通道模式（channelMode）的中文名；不认识的直接原样显示。 */
export function channelModeLabel(mode) {
  const key = String(mode || '').trim();
  return MODE_LABEL[key] || key;
}

/** 渠道类型的中文名（Claude / DeepSeek / GPT / Kimi / 通用兜底）。 */
export function channelKindTitle(kind) {
  return KIND_TITLE[String(kind || '').trim().toLowerCase()] || '渠道判定';
}

/** 做了渠道判定的那个检测项（没做、被跳过时返回 null；失败但有结论的也保留）。 */
export function channelProbe(report) {
  const list = Array.isArray(report && report.probes) ? report.probes : [];
  return list.find((p) => p && p.channel && p.status !== 'skip') ?? null;
}

/**
 * 把 report.channel 和 probe.channel 合并成统一视图。字段对齐两份来源：
 *   {kind,title,key,label,short,tone,confidence,confidenceLabel,summary,rows,evidence,caveat,
 *    checks,status,channelMode,serviceTier}
 * 两边都没有时返回 missing:true 的占位视图（"未鉴定 / 无法判定"），调用方据此渲染占位而不是整块消失。
 */
export function channelView(report) {
  const r = report || {};
  const probe = channelProbe(r);
  const top = r.channel && typeof r.channel === 'object' ? r.channel : null;
  const pc = probe && probe.channel && typeof probe.channel === 'object' ? probe.channel : null;
  const src = pc || top;
  const fallback = top || {};
  const missing = !src;
  const base = src || {};

  const list = (key) => {
    if (Array.isArray(base[key]) && base[key].length) return base[key];
    if (Array.isArray(fallback[key])) return fallback[key];
    return [];
  };
  const pick = (key) => {
    const a = base[key];
    if (a != null && a !== '') return a;
    const b = fallback[key];
    return b != null && b !== '' ? b : undefined;
  };

  const kind = String(pick('kind') ?? 'generic');
  const key = String(pick('key') ?? 'unknown');
  const label = String(pick('label') ?? pick('short') ?? '无法判定');
  const short = String(pick('short') ?? label);
  const tone = TONES.has(pick('tone')) ? pick('tone') : 'muted';
  const title = String(pick('title') ?? channelKindTitle(kind));
  const confidence = String(pick('confidence') ?? 'none');
  const confidenceLabel = String(pick('confidenceLabel') ?? '—');
  const status = String(pick('status') ?? '').toLowerCase();
  const channelMode = String(pick('channelMode') ?? pick('channel_mode') ?? '');
  const serviceTier = String(pick('serviceTier') ?? pick('service_tier') ?? '');
  const summary = missing
    ? '这次检测没有拿到可用的渠道特征，无法判定上游是不是官方渠道。'
    : String(pick('summary') ?? '');
  const caveat = String(pick('caveat') ?? '');
  const checks = list('checks').filter((c) => c && (c.title || c.name));
  const rows = list('rows').filter((row) => row && row.label != null);
  const evidence = list('evidence');

  return {
    missing,
    source: pc ? 'probe' : top ? 'report' : 'none',
    probeId: probe ? probe.id : null,
    kind,
    key,
    label,
    short,
    tone,
    title,
    status,
    statusLabel: STATUS_LABEL[status] || status,
    channelMode,
    serviceTier,
    confidence,
    confidenceLabel,
    summary,
    caveat,
    checks,
    rows,
    evidence,
  };
}

/** 渠道判定 → "是不是官 Key"：官 Key / 非官 Key / 疑似异常 / 无法判定 / 官方云渠道。 */
export function channelOfficial(view) {
  const c = view || {};
  const kind = String(c.kind || '').toLowerCase();
  const isGpt = kind === 'gpt' || kind === 'openai';
  const key = String(c.key || '').toLowerCase();
  const status = String(c.status || '').toLowerCase();
  const mode = String(c.channelMode || '').toLowerCase();
  const label = String(c.label || '');
  const tone = TONES.has(c.tone) ? c.tone : 'muted';
  if (c.missing || (!c.key && !label && !status)) {
    return { official: false, tag: '未鉴定', tone: 'muted', key: 'unnamed' };
  }
  // 通用兜底：只报告协议层事实，没做原厂鉴定 —— 不能标官 Key，也不该说成"非官方"
  if (key === 'generic') return { official: false, tag: '未鉴定', tone: 'muted', key: 'generic' };
  // GPT 的官方标签要分清"官 Key"和"官方通道"：只有 1P API Key 直连（official_api）才写"官方 Key"；
  // Codex OAuth / 官方网关（official_codex）以及分不清是 Key 还是 OAuth 的（mode 未知）都写"官方通道"。
  // Claude / DeepSeek / Kimi 的 official 结论仍统一写"官方 Key"。
  const officialTag = isGpt ? (mode === 'official_api' ? '官方 Key' : '官方通道') : '官方 Key';
  // 服务端明确给了判定状态时，以状态为准：即使 key 看起来像官方，标了 unofficial / suspicious / unknown 就不能算官 Key
  if (status === 'official') return { official: true, tag: officialTag, tone: 'ok', key: 'official' };
  if (status === 'suspicious') return { official: false, tag: '疑似异常', tone: 'warn', key: 'suspicious' };
  if (status === 'unofficial') return { official: false, tag: isGpt ? '非官 Key' : '非官方', tone: tone === 'warn' ? 'warn' : 'bad', key: 'unofficial' };
  if (status === 'unknown') return { official: false, tag: '无法判定', tone: 'muted', key: 'unknown' };
  // 标签里写明"非官方 / 不是官方"的，不能因为出现"官方"两个字就当成官 Key
  const negated = /非官方|不是官方|假官方|非\s*官\s*Key|未确认官方/.test(label);
  // 没有状态字段（老报告 / Claude / 旧版渠道对象）时，按 key / 通道模式 / 标签推断
  if (!negated && (OFFICIAL_KEYS.has(key) || /^official/.test(mode) || /官方\s*(API\s*Key|API|通道|Key|网关)/i.test(label))) {
    return { official: true, tag: officialTag, tone: 'ok', key: 'official' };
  }
  if (THIRD_KEYS.has(key)) return { official: false, tag: isGpt ? '非官 Key' : '非官方', tone: tone === 'bad' ? 'bad' : 'warn', key: 'thirdparty' };
  if (tone === 'ok') return { official: false, tag: '官方云渠道', tone: 'ok', key: 'cloud' };
  if (tone === 'bad') return { official: false, tag: isGpt ? '非官 Key' : '非官方', tone: 'bad', key: 'bad' };
  if (tone === 'warn') return { official: false, tag: '需留意', tone: 'warn', key: 'warn' };
  return { official: false, tag: '无法判定', tone: 'muted', key: 'unknown' };
}

/**
 * 渠道"不符合"的判定：哪些渠道要打"假 / 可疑 / 非官"的章。
 *   fake        协议软着陆 / 非官方实现（GPT official 校验 unofficial、Kimi 软着陆等）
 *   suspicious  疑似非官方实现
 *   nonofficial 明确不是官方直连渠道（第三方中转、Azure、协议转换、IDE 逆向、开源 3P 等）
 * 云厂商（Bedrock / Vertex）和 ccmax 订阅号池是正规渠道，不算"非官"。
 */
export function channelFakeState(c = {}) {
  if (c.missing) return { fake: false, suspicious: false, nonofficial: false };
  const key = String(c.key || '').toLowerCase();
  const status = String(c.status || '').toLowerCase();
  const fake = key === 'unofficial' || status === 'unofficial';
  const suspicious = !fake && (key === 'suspicious' || status === 'suspicious');
  const nonofficial = !fake && !suspicious && ['thirdparty', 'third_party', 'azure', 'azure_openai', 'convert', 'opensource_3p', 'opensource', 'ide'].includes(key);
  return { fake, suspicious, nonofficial };
}

/** 一条官方协议校验的展示状态：通过 / 未通过 / 参考 / 跳过。soft 的项只作参考，不计入硬性通过数。 */
export function checkStateOf(check) {
  if (check && check.skipped) return { tag: '跳过', tone: 'muted', icon: '–', label: '跳过' };
  if (check && check.soft) return { tag: '参考', tone: check.pass ? 'info' : 'warn', icon: check.pass ? 'i' : '!', label: check.pass ? '参考（通过）' : '参考（未通过）' };
  return check && check.pass ? { tag: '通过', tone: 'ok', icon: '✓', label: '通过' } : { tag: '未通过', tone: 'bad', icon: '✕', label: '未通过' };
}

/** 逐项校验的统计：硬性项过了几项、参考项和跳过项各几项。 */
export function checkSummary(checks) {
  let hard = 0;
  let hardPass = 0;
  let soft = 0;
  let skipped = 0;
  for (const c of checks || []) {
    if (!c) continue;
    if (c.skipped) {
      skipped++;
      continue;
    }
    if (c.soft) {
      soft++;
      continue;
    }
    hard++;
    if (c.pass) hardPass++;
  }
  return { hard, hardPass, soft, skipped };
}

/**
 * 结论卡 / 鉴定证书卡里的 top channel 徽标（用 report.channel，缺失时退回 probe.channel）。
 * 让读者一眼看到渠道，以及 GPT / DeepSeek 等是不是官 Key。没有渠道时也显示"未鉴定 / 无法判定"。
 */
export function channelBadge(report) {
  const v = channelView(report);
  const off = channelOfficial(v);
  const mode = v.channelMode && !v.missing ? channelModeLabel(v.channelMode) : '';
  const meta = [mode, v.serviceTier && !v.missing ? `服务档位 ${v.serviceTier}` : ''].filter(Boolean).join(' · ');
  return html`<a class="cert-chan tone-${off.tone}" href="#sec-channel" data-channel="${v.missing ? 'missing' : v.kind}">
<span class="cert-chan-ico" aria-hidden="true">${icon('key', 15)}</span>
<span class="cert-chan-k">渠道</span>
<span class="cert-chan-v">${v.missing ? '未鉴定 / 无法判定' : v.label}</span>
${v.missing || off.tag === v.label ? '' : html`<span class="cert-chan-tag">${off.tag}</span>`}
${meta ? html`<span class="cert-chan-meta">${meta}</span>` : ''}
</a>`;
}

/**
 * 渠道判定卡片：结论 + 官 Key 标记 + 逐项官方校验（checks）+ 关键指标（rows）+ 判定依据与 caveat。
 * 不做/没判出来时也保留整张卡片，显示"未鉴定 / 无法判定"，不再整块消失。
 */
export function channelSection(report) {
  const v = channelView(report);
  const off = channelOfficial(v);
  const confTone = TONES.has(v.tone) ? v.tone : 'muted';
  const confText = v.confidence && v.confidence !== 'none' ? `把握：${v.confidenceLabel || v.confidence}` : '无法判定';
  const checks = v.checks;
  const sum = checkSummary(checks);
  const mode = v.channelMode ? channelModeLabel(v.channelMode) : '';
  const rows = v.rows;
  const ev = v.evidence;
  const tone = off.tone;
  const cf = channelFakeState(v);
  const seal = cf.fake
    ? html`<div class="fake-seal is-fake chan-seal" role="img" aria-label="渠道判定：假"><span>假</span></div>`
    : cf.suspicious
      ? html`<div class="fake-seal is-suspicious chan-seal" role="img" aria-label="渠道判定：可疑"><span>可疑</span></div>`
      : cf.nonofficial
        ? html`<div class="fake-seal is-nonofficial chan-seal" role="img" aria-label="渠道判定：非官方"><span>非官</span></div>`
        : '';

  return html`<section class="card chan-card tone-${tone}${seal ? ' has-seal' : ''}" id="sec-channel" data-channel="${v.missing ? 'missing' : v.kind}">
<div class="card-h"><h2>渠道判定<span class="chan-kind">${v.missing ? '未鉴定' : v.title}</span></h2><span class="card-score chan-conf tone-${confTone}">${v.missing ? '未鉴定' : confText}</span></div>
<div class="chan tone-${tone}${v.missing ? ' chan-missing' : ''}">
<div class="chan-headline"><div class="chan-headline-main">
<p class="chan-label"><span class="chip-ico" aria-hidden="true">${ICON[tone] ?? '?'}</span>${v.missing ? '未鉴定 / 无法判定' : v.label}</p>
<div class="chan-badges">
${v.missing || off.tag === v.label ? '' : html`<span class="chan-verdict tone-${tone}"><span class="chip-ico" aria-hidden="true">${ICON[tone] ?? '?'}</span>${off.tag}</span>`}
${mode && !v.missing ? html`<span class="chan-pill">通道模式 <b>${mode}</b></span>` : ''}
${v.serviceTier && !v.missing ? html`<span class="chan-pill">服务档位 <b>${v.serviceTier}</b></span>` : ''}
</div>
</div>${seal}</div>
<p class="chan-sum">${v.summary}</p>
</div>
${checks.length ? html`<div class="chan-checks">
<p class="chan-checks-h"><span>官方协议逐项校验</span><b>硬性 ${sum.hardPass} / ${sum.hard} 通过</b>${sum.soft ? html`<span class="chan-checks-note">参考项 ${sum.soft}</span>` : ''}${sum.skipped ? html`<span class="chan-checks-note">跳过 ${sum.skipped}</span>` : ''}</p>
<ul class="chan-check-list">${checks.map((c) => {
    const st = checkStateOf(c);
    const http = typeof c.status === 'number' && c.status > 0 ? html`<span class="chan-check-http">HTTP ${c.status}</span>` : '';
    return html`<li class="chan-check tone-${st.tone}"><span class="chan-check-head"><span class="chan-check-tag"><span class="chip-ico" aria-hidden="true">${st.icon}</span>${st.tag}</span><span class="chan-check-title">${c.title || c.name}</span>${http}</span>${c.detail ? html`<span class="chan-check-detail">${c.detail}</span>` : ''}</li>`;
  })}</ul>
<p class="chan-checks-foot">"通过"是原厂接口应有的严格行为；"跳过"表示这次没测到（端点不支持或额度不足）；"参考"只用于提示，不计入硬性通过数。</p>
</div>` : ''}
${rows.length ? html`<dl class="chan-rows">${rows.map((r) => {
    const t = TONES.has(r.tone) ? r.tone : 'muted';
    return html`<div class="chan-cell tone-${t}"><dt>${r.label}</dt><dd class="chan-val">${r.value}</dd>${r.note ? html`<dd class="chan-note">${r.note}</dd>` : ''}</div>`;
  })}</dl>` : ''}
${ev.length ? html`<details class="fold"><summary>查看判定依据（${ev.length} 条）</summary>
<ul class="chan-ev">${ev.map((e) => html`<li><span class="chan-ev-text">${e.text}</span>${(e.deltas ?? []).length ? html`<span class="chan-tags">${e.deltas.map((d) => html`<span class="tag">${d.label} ${signed(d.delta)}</span>`)}</span>` : ''}</li>`)}</ul>
<p class="card-foot">每条依据右边的标签，是它给哪一种渠道加了（或减了）多少分；最后按总分和领先幅度给出结论与把握。</p></details>` : ''}
<p class="card-foot">${v.missing ? '这可能是一份较早的报告（当时还没有渠道判定），或者这次检测没有跑渠道项。重新检测一次即可看到渠道结论；渠道未鉴定不影响报告其它部分的阅读。' : v.caveat || '渠道判定只反映本次检测拿到的特征；中转站可以随时切换上游渠道。'}${v.probeId ? html` <a href="#p-${v.probeId}">看这一项的请求明细</a>` : ''}</p>
</section>`;
}

const QUIZ_TONE = { right: 'ok', wrong: 'bad', error: 'muted', empty: 'muted' };

/** 推理表现：十道题逐题的得分（"Q1 · 题目 …… 10 / 10"）。 */
export function quizSection(report) {
  if (report.status === 'failed') return '';
  const p = (report.probes ?? []).find((x) => x.quiz && Array.isArray(x.quiz.items) && x.quiz.items.length);
  if (!p) return '';
  const q = p.quiz;
  const judged = q.possible != null;
  const lost = q.items.filter((it) => it.state === 'error' || it.state === 'empty').length;
  const tone = judged && q.possible ? toneOfScore((q.earned / q.possible) * 100) : 'muted';
  return html`<section class="card" id="sec-quiz">
<div class="card-h"><h2>推理表现</h2><span class="card-score tone-${tone}">${judged ? html`${q.earned}<small>/${q.possible}</small>` : '不计分'}</span></div>
<p class="card-desc">${judged ? html`${q.items.length} 个领域的现场出题，答对 <strong>${q.right} / ${q.judged}</strong> 道${lost ? `；另有 ${lost} 道没有拿到可判分的回答，不计入` : ''}。` : html`${q.items.length} 道题里可判分的回答太少，这一项没有给出结论。`}</p>
<ol class="quiz">${q.items.map((it) => {
    const t = QUIZ_TONE[it.state] ?? 'muted';
    const scored = it.state === 'right' || it.state === 'wrong';
    return html`<li class="quiz-row tone-${t}"><span class="quiz-name"><span class="quiz-n">Q${it.n}</span><span class="quiz-sep" aria-hidden="true">·</span>${it.title}</span><span class="quiz-domain">${it.domain}</span><span class="quiz-score">${scored ? `${it.earned} / ${it.points}` : it.label}</span></li>`;
  })}</ol>
<p class="card-foot">每道题的数字和条件都是这次检测现场随机生成的，标准答案由程序算出且唯一。答对得满分，答错 0 分；请求失败或只有思考没有正文的题不计入。<a href="#p-${p.id}">看每道题的标准答案和模型的最后一行</a></p>
</section>`;
}
