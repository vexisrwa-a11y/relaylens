// 接口文档页（#/api）：公共检测 API、单问单答、证书验真。内容全部静态（不依赖 /api/v1 也能看），
// 代码示例里的 Base 地址按当前页面所在站点根动态生成，子路径部署也能直接复制使用。
import { api } from './api.mjs';
import { html, tableOf } from './util.mjs';

const SAMPLE_ID = '0123456789abcdef01234567';
const SAMPLE_SIG = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SAMPLE_EXPIRES = 1800000000;

/** 站点根：当前页面所在目录（子路径部署时也正确），不带结尾斜杠。 */
function siteRoot() {
  const dir = location.pathname.replace(/[^/]*$/, '');
  return (location.origin + dir).replace(/\/+$/, '');
}

/** 复制文本：优先 Clipboard API，不可用时退回隐藏 textarea + execCommand（旧内核也能用）。 */
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 没有权限或被拒绝：走下面的回退 */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'offscreen';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 代码块：单个示例，或多个语言 / 状态的选项卡（带复制按钮）。 */
function codeBlock(panels, { label = '' } = {}) {
  const multi = panels.length > 1;
  return html`<div class="api-code" data-api-code data-api-tabs>
<div class="api-code-bar">
${multi
    ? html`<div class="api-code-tabs" role="tablist" aria-label="示例切换">${panels.map((p, i) => html`<button type="button" class="api-tab" role="tab" data-api-tab="${p.id}" aria-selected="${i === 0 ? 'true' : 'false'}" tabindex="${i === 0 ? '0' : '-1'}">${p.label}</button>`)}</div>`
    : html`<div class="api-code-tabs"><span class="api-code-file">${label || panels[0].label || ''}</span></div>`}
<button type="button" class="api-copy" data-api-copy="code">复制</button>
</div>
${panels.map((p, i) => (p.note ? html`<p class="api-code-note" data-api-panel="${p.id}"${i === 0 ? '' : ' hidden'}>${p.note}</p>` : ''))}
${panels.map((p, i) => html`<pre data-api-panel="${p.id}"${i === 0 ? '' : ' hidden'}>${p.code}</pre>`)}
</div>`;
}

function endpointHead(method, path) {
  const verb = String(method).toLowerCase();
  return html`<div class="api-url"><b class="api-verb ${verb}">${method}</b><code class="api-path">${path}</code><button type="button" class="api-copy" data-api-copy="text" data-copy-value="${path}">复制路径</button></div>`;
}

/** 表格：参数 / 字段这类说明表（窄屏自动变成小卡片）。 */
const table = (head, rows, o = {}) => tableOf(head, rows, { mode: 'stack', inline: true, wide: [head.length - 1], ...o });

const SECTION_ROWS = [
  ['fingerprint', 'identity', '模型指纹、身份自述、多次请求一致性', '全部模型'],
  ['injection', 'billing', '隐藏提示词注入大小与内容', '全部模型'],
  ['cache', 'billing', '缓存读写、缓存计费口径', '全部模型'],
  ['tools', 'capability', '原生工具调用与结果回传', '全部模型'],
  ['web', 'capability', '联网 / 原生工具透传', '全部模型'],
  ['knowledge', 'identity', '知识截止日期（仅展示）', '全部模型'],
  ['token_inflation', 'billing', '输入 / 输出 token 计量是否膨胀', '全部模型'],
  ['thinking', 'capability', '思维链回传、签名与协议严格性', '仅 Claude（claude- 前缀）'],
  ['deepseek_official', 'connect', 'DeepSeek 原厂字段 / 缓存 / 协议校验', '仅 DeepSeek（deepseek- 前缀）'],
  ['kimi_kvv', 'connect', 'Kimi KVV 参数边界、工具名、Schema、流式校验', '仅 Kimi / Moonshot'],
  ['gpt_official', 'connect', 'GPT 官方 /responses 协议、非法参数严格性', '仅 GPT / o1 / o3 / o4 / codex'],
  ['iq', 'identity', '随机推理题（防背题）', '全部模型'],
  ['vision', 'vision', '图片格式矩阵、识图与图片计费', '全部模型'],
];

const DIM_ROWS = [
  ['identity', '模型真实性'], ['billing', '计费与注入'], ['vision', '图片识别'], ['animation', '动图识别'],
  ['capability', '参数与能力透传'], ['stream', '流式质量'], ['connect', '连通与协议（含渠道判定）'],
  ['stability', '稳定性与性能'], ['security', '安全与隐私'],
];

export async function apiPage(view, alive, query) {
  const root = siteRoot();
  // 服务信息拿得到就显示在页头；拿不到也不影响文档本身（静态内容照常可读）
  let info = null;
  try {
    info = await api('v1');
  } catch {
    info = null;
  }
  if (!alive()) return undefined;
  const serviceLine = info
    ? `${info.name ?? '本站'} · API ${info.version ?? 'v1'}${info.engine ? ` · 检测引擎 ${info.engine}` : ''} · 创建限额 ${info.rate_limit?.limit ?? 1} 次 / ${info.rate_limit?.window_seconds ?? 60} 秒 · 单问单答 ${info.ask_rate_limit?.limit ?? 10} 次 / 分钟`
    : '公共检测 API · API v1 · 结果保留 30 天，不进入全站报告';

  const createBody = {
    base_url: 'https://api.example.com/v1',
    api_key: 'sk-replace-me',
    model: 'claude-opus-5-5',
    protocol: 'auto',
    timeout: 180,
    preset: 'standard',
  };
  const createJson = JSON.stringify(createBody, null, 2);
  const createCurl = `curl -sS -X POST "${root}/api/v1/audits" \\\n  -H "Content-Type: application/json" \\\n  -d '${createJson}'`;
  const createPython = [
    'import time',
    'import requests',
    '',
    `BASE = "${root}"`,
    'r = requests.post(f"{BASE}/api/v1/audits", json={',
    '    "base_url": "https://api.example.com/v1",',
    '    "api_key": "sk-replace-me",',
    '    "model": "claude-opus-5-5",',
    '    "protocol": "auto",',
    '    "timeout": 180,',
    '    "preset": "standard",',
    '}, timeout=30)',
    'r.raise_for_status()',
    'poll_url = BASE + r.json()["poll_url"]',
    '',
    'while True:',
    '    res = requests.get(poll_url, timeout=30).json()',
    '    if res["status"] not in ("queued", "running"):',
    '        print(res["verdict"])',
    '        break',
    '    time.sleep(3)',
  ].join('\n');
  const createNode = [
    `const BASE = "${root}";`,
    'const created = await fetch(`${BASE}/api/v1/audits`, {',
    '  method: "POST",',
    '  headers: { "Content-Type": "application/json" },',
    '  body: JSON.stringify({',
    '    base_url: "https://api.example.com/v1",',
    '    api_key: "sk-replace-me",',
    '    model: "claude-opus-5-5",',
    '    protocol: "auto",',
    '    timeout: 180,',
    '    preset: "standard",',
    '  }),',
    '}).then((r) => r.json());',
    '',
    'for (;;) {',
    '  const res = await fetch(`${BASE}${created.poll_url}`).then((r) => r.json());',
    '  if (res.status !== "queued" && res.status !== "running") {',
    '    console.log(res.verdict);',
    '    break;',
    '  }',
    '  await new Promise((r) => setTimeout(r, 3000));',
    '}',
  ].join('\n');

  const acceptedExample = JSON.stringify(
    {
      id: SAMPLE_ID,
      report_id: SAMPLE_ID,
      status: 'queued',
      sections: ['fingerprint', 'injection', 'cache', 'tools', 'web', 'knowledge', 'token_inflation', 'thinking', 'iq', 'vision'],
      skipped: [
        { id: 'deepseek_official', reason: 'DeepSeek 原厂鉴定只适用于 deepseek- 前缀模型，已跳过' },
        { id: 'kimi_kvv', reason: 'Kimi KVV 校验只适用于 kimi- / moonshot- 前缀模型，已跳过' },
        { id: 'gpt_official', reason: 'GPT 官方协议校验只适用于 gpt- / o1 / o3 / o4 / codex- 模型，已跳过' },
      ],
      poll_url: `/api/v1/audits/${SAMPLE_ID}`,
      report_url: `/#/r/${SAMPLE_ID}`,
      expires_at: SAMPLE_EXPIRES,
    },
    null,
    2,
  );

  const doneExample = JSON.stringify(
    {
      id: SAMPLE_ID,
      report_id: SAMPLE_ID,
      report_url: `/#/r/${SAMPLE_ID}`,
      status: 'done',
      model: 'claude-opus-5-5',
      created_at: '2026-12-17T04:00:00.000Z',
      expires_at: SAMPLE_EXPIRES,
      cert: {
        cert_no: 'XC-20261217-01234567',
        issued_at: '2026-12-17T04:00:00.000Z',
        verify_url: `${root}/#/verify?id=${SAMPLE_ID}&sig=${SAMPLE_SIG}`,
        sig: SAMPLE_SIG,
        issuer: info?.name ?? '星辰模型检测',
      },
      verdict: {
        score: 96,
        total: 100,
        level: 'trusted',
        label: '未发现异常',
        headline: '各项检测均未发现掺水或篡改的迹象',
        grade: 'A',
        coverage: 100,
        channel: { kind: 'claude', key: 'apikey', label: '官方 API Key', short: '官方 Key', tone: 'ok', confidence: 'high', confidenceLabel: '高' },
      },
      report: { id: SAMPLE_ID, redacted: true, target: { host: '', model: 'claude-opus-5-5' } },
      probes: [
        { id: 'fingerprint', name: '模型指纹归因', status: 'pass', ms: 3120 },
        { id: 'billing.injection', name: '隐藏提示词注入', status: 'pass', ms: 1800 },
      ],
      error: null,
    },
    null,
    2,
  );

  const metaExample = JSON.stringify(
    {
      name: info?.name ?? '星辰模型检测',
      version: 'v1',
      engine: info?.engine ?? '0.4.0',
      rate_limit: { limit: 1, window_seconds: 60, scope: 'client_ip', counts: 'POST /api/v1/audits', polling_counts: false },
      ask_rate_limit: { limit: 10, window_seconds: 60, scope: 'client_ip', counts: 'POST /api/ask' },
      sections: ['fingerprint', 'injection', 'cache', 'tools', 'web', 'knowledge', 'token_inflation', 'thinking', 'deepseek_official', 'kimi_kvv', 'gpt_official', 'iq', 'vision'],
      presets: ['fast', 'standard', 'deep'],
      docs: '/docs',
      openapi: '/api/v1/openapi.json',
      retention: '30d',
      public_feed: true,
      history: false,
      source: 'api',
    },
    null,
    2,
  );

  const askExample = JSON.stringify(
    {
      ok: true,
      answer: 'OK',
      thinking: '',
      usage: { input: 18, output: 2, total: 20, cacheRead: 0, cacheWrite: 0, reasoning: null },
      model: 'claude-opus-5-5',
      ms: 1260,
      protocol: 'anthropic',
    },
    null,
    2,
  );

  const verifyExample = JSON.stringify(
    {
      valid: true,
      reason: '封印有效：报告的结论、分数和各项状态自出具以来没有被改动',
      id: SAMPLE_ID,
      cert_no: 'XC-20261217-01234567',
      sig: SAMPLE_SIG,
      summary: { model: 'claude-opus-5-5', score: 96, label: '未发现异常', createdAt: '2026-12-17T04:00:00.000Z' },
      sig_matches: true,
    },
    null,
    2,
  );

  const reportExample = JSON.stringify(
    {
      report: { id: SAMPLE_ID, redacted: true, score: { total: 96, grade: 'A', coverage: 100 } },
      owner: false,
      public: false,
      locked: false,
      expiresAt: '2027-01-16T04:00:00.000Z',
      cert: {
        cert_no: 'XC-20261217-01234567',
        issued_at: '2026-12-17T04:00:00.000Z',
        verify_url: `${root}/#/verify?id=${SAMPLE_ID}&sig=${SAMPLE_SIG}`,
        sig: SAMPLE_SIG,
        issuer: info?.name ?? '星辰模型检测',
      },
    },
    null,
    2,
  );

  view.innerHTML = String(html`<div class="api-doc">
<header class="api-hero">
<p class="api-kicker">PUBLIC API · v1</p>
<h1 class="h1">接口文档</h1>
<p class="api-lead">面向脚本与编程 Agent 的异步检测接口：提交一次检测，轮询到结束，读取结论；需要时再核对证书或直接问一句。结果保留 30 天、重启不丢，不进入全站报告。</p>
<div class="api-chips">
<span class="api-chip"><i>Base URL</i><code>${root}</code><button type="button" class="api-copy" data-api-copy="text" data-copy-value="${root}">复制</button></span>
<span class="api-chip"><i>频率</i><b>每 IP 60 秒 1 次创建</b></span>
<a class="api-chip api-chip-link" href="api/v1/openapi.json" target="_blank" rel="noopener noreferrer"><i>OpenAPI 3.1</i><code>/api/v1/openapi.json</code></a>
</div>
<p class="api-service">${serviceLine}</p>
</header>

<ol class="api-steps" aria-label="三步接入流程">
<li class="api-step"><span>01</span><div><strong>发起检测</strong><p>POST /api/v1/audits，拿到 202 与 poll_url</p></div></li>
<li class="api-step"><span>02</span><div><strong>轮询状态</strong><p>GET poll_url，直到 status 为 done 或 failed</p></div></li>
<li class="api-step"><span>03</span><div><strong>读取结论</strong><p>读 verdict 与 cert；需要时再调用验真接口</p></div></li>
</ol>

<div class="api-layout">
<nav class="api-nav" aria-label="接口目录">
<p>接口列表</p>
<a href="#api-guide">接入约定</a>
<a href="#api-meta">服务信息</a>
<a href="#api-create">创建检测</a>
<a href="#api-poll">查询检测</a>
<a href="#api-ask">单问单答</a>
<a href="#api-verify">证书验真</a>
<a href="#api-report">报告与证书</a>
<a href="#api-openapi">OpenAPI 规范</a>
<a href="#api-privacy">隐私与限制</a>
<p class="api-nav-sub">基础地址</p>
<code class="api-nav-base">${root}</code>
</nav>

<div class="api-main">

<section class="card api-sec" id="api-guide">
<h2>接入约定</h2>
<p>没有请求头令牌：上游 API Key 放在请求体的 <code>api_key</code> 字段里，不要写进 <code>Authorization</code> 头、仓库、日志或回复里。检测站只把它保存在内存中的任务对象里，任务结束即清除。</p>
${table(['操作', '限制', '说明'], [
    ['POST /api/v1/audits', '每 IP 每 60 秒 1 次', '只有创建计数；轮询、验真、OpenAPI 不计数。被并发上限或队列满挡回去的提交不消耗这 60 秒配额'],
    ['POST /api/ask', '每 IP 每分钟 10 次', '参数校验通过后才计一次；不落盘、不进报告'],
    ['GET /api/v1/audits/{id}', '不限额', '轮询用；和其它接口共享每分钟 600 次的保护性限流'],
    ['并发与队列', '同 IP 同时进行的检测有上限；排队满返回 503', '超限返回 429，响应头 Retry-After 是秒'],
  ], { wide: [2] })}
<div class="api-callout">
<p><strong>结果保留 30 天</strong>（重启不丢）：创建时返回的 <code>report_url</code>（<code>/#/r/&lt;id&gt;</code>）30 天内可以在浏览器打开；证书链路上的 <code>verify_url</code> 指向验真中心。</p>
<p><strong>不进入全站报告</strong>：公共 API 提交的检测强制不公开，<code>source</code> 记为 <code>api</code>；只有拿着报告编号的人能通过公共 API 查到它。</p>
</div>
<p class="api-muted">报告 JSON 里的接口地址、域名和 IP 会被隐藏（<code>report.redacted = true</code>）；公共 API 没有所有者令牌，因此查询结果里的 <code>report</code> 永远是隐藏了地址的副本。结论、分数、各项状态与封印不受影响。</p>
</section>

<section class="card api-sec" id="api-meta">
<h2>服务信息</h2>
${endpointHead('GET', '/api/v1')}
<p>看频率、板块、保留期和 OpenAPI 地址。不消耗创建额度，不需要参数。</p>
${codeBlock([
    { id: 'curl', label: 'cURL', code: `curl -sS "${root}/api/v1"` },
    { id: 'python', label: 'Python', code: `import requests\nres = requests.get("${root}/api/v1", timeout=30).json()\nprint(res["sections"], res["rate_limit"])` },
    { id: 'node', label: 'Node.js', code: `const res = await fetch("${root}/api/v1").then((r) => r.json());\nconsole.log(res.sections, res.rate_limit);` },
], { label: 'GET /api/v1' })}
<h3>返回示例</h3>
${codeBlock([{ id: 'res', label: '200 JSON', code: metaExample }])}
${table(['字段', '类型', '说明'], [
    ['name', 'string', '站点名'],
    ['version', 'string', 'API 版本，固定 v1'],
    ['rate_limit', 'object', '创建检测的频率限制（limit / window_seconds / scope / counts / polling_counts）'],
    ['ask_rate_limit', 'object', '单问单答的频率限制'],
    ['sections', 'string[]', '可传给 sections 的板块 id，顺序固定'],
    ['presets', 'string[]', 'fast / standard / deep'],
    ['docs', 'string', '接口文档地址；/docs 会 301 到 ./#/api'],
    ['openapi', 'string', 'OpenAPI 3.1 地址'],
    ['retention', 'string', '固定 30d'],
    ['public_feed', 'boolean', '站点是否开启全站报告（公共 API 检测永远不进全站报告）'],
  ], { wide: [2] })}
</section>

<section class="card api-sec" id="api-create">
<h2>创建检测</h2>
${endpointHead('POST', '/api/v1/audits')}
<p>提交一次检测，返回 <code>202</code> 和 <code>poll_url</code>。检测是异步的：先拿 <code>id</code>，再轮询。</p>
<h3>请求参数（JSON Body）</h3>
${table(['参数', '类型', '必填', '说明'], [
    ['base_url', 'string', '是', '上游网关地址，要带协议（http / https）；末尾可以有 /v1，也可以没有。公开部署下内网 / 本机 / 元数据地址会被拦截'],
    ['api_key', 'string', '是', '上游密钥。只放在这个 JSON 里；不落盘、不进日志、错误信息不回显'],
    ['model', 'string', '是', '要检测的模型名，例如 claude-opus-5-5、gpt-5.5、deepseek-v4-flash'],
    ['protocol', 'string', '否', 'auto / anthropic / openai-chat / openai-responses / gemini，默认 auto；也接受 chat、openai、responses 别名'],
    ['timeout', 'integer', '否', '单请求超时（秒），10–600，默认 180'],
    ['preset', 'string', '否', 'fast → quick 套餐；standard → standard 套餐；deep → deep 套餐。不传为 standard'],
    ['sections', 'string | array', '否', '省略或传 "all" = 全量检测（跑全部维度）；或传板块 / 现有维度 id 的数组。见下方枚举'],
    ['claude_deep', 'boolean', '否', '兼容字段（为 Claude 深度体检预留）；当前接受但无额外效果'],
    ['force_cache', 'boolean', '否', '兼容字段；当前接受但无额外效果（缓存检测已含在 billing 维度）'],
    ['conversation', 'boolean', '否', '兼容字段；当前接受但无额外效果'],
  ], { wide: [3] })}

<h3>preset 与套餐</h3>
${table(['preset', '对应套餐', '说明'], [
    ['fast', 'quick · 快速体检', '约 1 分钟：连通与渠道、身份自述、注入大小、基础识图与动图、流式真伪等快速项'],
    ['standard（默认）', 'standard · 标准检测', '约 4～8 分钟：全部维度，含数字指纹、推理题、渠道判定、图片格式矩阵、缓存、思维链签名、协议严格性'],
    ['deep', 'deep · 深度审计', '约 8～15 分钟：在标准检测上增加长上下文、隐藏前缀搜索、联网工具、长动图抽帧等'],
  ], { wide: [2] })}

<h3>sections 枚举</h3>
<p>板块 id 会映射到现有检测维度；也可以直接传现有维度 id 只跑某个维度。不认识的取值返回 <code>400</code>。只适用于特定厂商的专项在不匹配的模型上会进入 <code>skipped</code>，不参与本次检测。</p>
${table(['板块 id', '映射维度', '测什么', '适用模型'], SECTION_ROWS, { wide: [2] })}
<p class="api-muted">可直接传的现有维度 id：${DIM_ROWS.map(([id, title]) => html`<code>${id}</code>（${title}）`)}。省略 <code>sections</code> 或传 <code>"all"</code> 时跑全部维度（含渠道判定、稳定性等没有单独列为板块的维度）；显式传数组时只跑映射到的维度。同时传 <code>preset</code> 与 <code>sections</code> 时，preset 决定套餐档位，sections 决定跑哪些维度。</p>

<h3>调用示例</h3>
${codeBlock([
    { id: 'curl', label: 'cURL', code: createCurl },
    { id: 'json', label: 'JSON Body', code: createJson },
    { id: 'python', label: 'Python', code: createPython },
    { id: 'node', label: 'Node.js', code: createNode },
])}

<h3>返回响应</h3>
${codeBlock([
    { id: '202', label: '202 已接受', code: acceptedExample, note: '用 poll_url 轮询；report_url 可以在浏览器打开（30 天内有效）。' },
    { id: '400', label: '400 参数不合法', code: JSON.stringify({ error: '未知检测项：pelican' }, null, 2), note: '参数错误、接口地址被内网防护拦截、sections 取值不认识、timeout 越界、只选了不适用的专项等。错误信息不会包含 API Key。' },
    { id: '429', label: '429 太频繁或并发超限', code: JSON.stringify({ error: '公共检测每 60 秒只能提交 1 次，请 43 秒后再试。' }, null, 2), note: '响应头 Retry-After 是建议等待的秒数。' },
    { id: '503', label: '503 队列已满', code: JSON.stringify({ error: '排队的检测太多了，请过几分钟再试。' }, null, 2), note: '排队中的检测达到上限时返回；稍后重试即可。' },
])}
${table(['字段（202）', '类型', '说明'], [
    ['id', 'string', '检测编号，也是报告编号（24 位小写十六进制）'],
    ['report_id', 'string', '与 id 相同'],
    ['status', 'string', 'queued / running / done / failed / cancelled'],
    ['sections', 'string[]', '本次实际覆盖的板块 / 维度（被模型厂商过滤掉的专项不在这里）'],
    ['skipped', 'object[]', '被跳过的专项与原因（如 thinking 只适用于 claude- 前缀模型）'],
    ['poll_url', 'string', '轮询地址，相对站点根：/api/v1/audits/<id>'],
    ['report_url', 'string', '浏览器报告地址：/#/r/<id>'],
    ['expires_at', 'integer', '过期时间，Unix 秒（30 天后）'],
  ], { wide: [2] })}
</section>

<section class="card api-sec" id="api-poll">
<h2>查询检测</h2>
${endpointHead('GET', '/api/v1/audits/{id}')}
<p>用创建时返回的 <code>id</code> 取结果。轮询不消耗创建额度；服务重启或内存中的任务被清理后，落盘的报告照样能查到。非公共 API 来源（网页端提交）的编号返回 404。</p>
${table(['参数', '位置', '必填', '说明'], [
    ['id', 'path', '是', '创建检测返回的编号（24 位小写十六进制）'],
  ], { wide: [3] })}
${codeBlock([
    { id: 'curl', label: 'cURL', code: `curl -sS "${root}/api/v1/audits/${SAMPLE_ID}"` },
    { id: 'python', label: 'Python', code: ['import requests', `res = requests.get("${root}/api/v1/audits/${SAMPLE_ID}", timeout=30).json()`, 'print(res["status"], res["verdict"])'].join('\n') },
    { id: 'node', label: 'Node.js', code: `const res = await fetch("${root}/api/v1/audits/${SAMPLE_ID}").then((r) => r.json());\nconsole.log(res.status, res.verdict);` },
])}

<h3>返回示例（status = done）</h3>
${codeBlock([{ id: 'res', label: '200 JSON', code: doneExample }])}
${table(['字段', '类型', '说明'], [
    ['status', 'string', 'queued / running / done / failed / cancelled；done 或 failed 后不会再变'],
    ['model', 'string', '被测模型名'],
    ['created_at', 'string', '创建时间（ISO 8601 / RFC 3339）'],
    ['expires_at', 'integer', '过期时间，Unix 秒（30 天后）'],
    ['cert', 'object', '{ cert_no, issued_at, verify_url, sig, issuer }；检测完成并签发后才有，未完成或失败时为 null'],
    ['verdict', 'object', '{ score, total, level, label, headline, grade, coverage, channel }；未完成时为 null。score 为实得总分，total 固定 100；channel 为渠道判定结论'],
    ['report', 'object', '隐藏了接口地址 / 域名 / IP 的报告副本（redacted），结论与封印不变；未完成时为 null'],
    ['probes', 'object[]', '各检测项进度：{ id, name, status, ms }'],
    ['error', 'string', '失败原因（仅失败时）'],
  ], { wide: [2] })}
${table(['HTTP 状态', '含义'], [
    ['404', '检测不存在、已过期被清理，或不是公共 API 提交的'],
    ['410', '检测已超过 30 天有效期'],
  ], { wide: [1] })}
</section>

<section class="card api-sec" id="api-ask">
<h2>单问单答</h2>
${endpointHead('POST', '/api/ask')}
<p>直接向被测网关发一条消息并返回回答：复用站点的内网防护、协议自动探测与上游客户端，<strong>不落盘、不进报告、不记日志</strong>。每 IP 每分钟最多 10 次。</p>
${table(['参数', '类型', '必填', '说明'], [
    ['base_url', 'string', '是', '上游网关地址（同创建检测的规则）'],
    ['api_key', 'string', '是', '上游密钥；不落盘、不记日志、错误信息不回显'],
    ['model', 'string', '是', '模型名'],
    ['prompt', 'string', '是', '要问的一句话，最长 16000 字符，允许换行'],
    ['protocol', 'string', '否', 'auto / anthropic / openai-chat / openai-responses / gemini，默认 auto（自动探测）'],
    ['max_tokens', 'integer', '否', '回答的最大 token 数，1–2048，默认 1024'],
    ['system', 'string', '否', '可选的系统提示词，最长 16000 字符'],
    ['effort', 'string', '否', '可选的思考 / 推理档位：low / medium / high / max（会开启思考输出，返回 thinking）'],
  ], { wide: [3] })}
${codeBlock([
    {
      id: 'curl',
      label: 'cURL',
      code: `curl -sS -X POST "${root}/api/ask" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({ base_url: 'https://api.example.com/v1', api_key: 'sk-replace-me', model: 'claude-opus-5-5', prompt: '用一句话解释什么是中转站。', max_tokens: 512 }, null, 2)}'`,
    },
    {
      id: 'python',
      label: 'Python',
      code: ['import requests', `res = requests.post("${root}/api/ask", json={`, '    "base_url": "https://api.example.com/v1",', '    "api_key": "sk-replace-me",', '    "model": "claude-opus-5-5",', '    "prompt": "用一句话解释什么是中转站。",', '    "max_tokens": 512,', '}, timeout=90).json()', 'print(res["answer"])'].join('\n'),
    },
    {
      id: 'node',
      label: 'Node.js',
      code: [`const res = await fetch("${root}/api/ask", {`, '  method: "POST",', '  headers: { "Content-Type": "application/json" },', '  body: JSON.stringify({', '    base_url: "https://api.example.com/v1",', '    api_key: "sk-replace-me",', '    model: "claude-opus-5-5",', '    prompt: "用一句话解释什么是中转站。",', '    max_tokens: 512,', '  }),', '}).then((r) => r.json());', 'console.log(res.answer);'].join('\n'),
    },
])}
<h3>返回示例</h3>
${codeBlock([{ id: '200', label: '200 JSON', code: askExample }])}
${table(['字段', '类型', '说明'], [
    ['ok', 'boolean', '上游是否成功返回了回答；失败时为 false 并带 error'],
    ['answer', 'string', '回答正文（失败时为空串）'],
    ['thinking', 'string', '思考内容（如有），没有时为空串'],
    ['usage', 'object | null', '{ input, output, total, cacheRead, cacheWrite, reasoning }'],
    ['model', 'string', '响应里的模型名（没有时回显请求的模型名）'],
    ['ms', 'integer', '本次请求总耗时（毫秒）'],
    ['protocol', 'string | null', '实际使用的协议'],
    ['error', 'string', '失败原因（仅 ok = false 时；不会包含 API Key）'],
  ], { wide: [2] })}
${table(['HTTP 状态', '含义'], [
    ['400', '参数不合法，或接口地址被内网防护拦截'],
    ['429', '超过每分钟次数；响应头 Retry-After 是秒'],
    ['502', '连不上目标网关、上游报错或没有拿到可用回答；响应体里 ok = false 并带 error'],
  ], { wide: [1] })}
</section>

<section class="card api-sec" id="api-verify">
<h2>证书验真</h2>
${endpointHead('GET', '/api/verify/{id}')}
<p>校验服务端保存的报告封印，并核对证书签章。证书的 <code>sig</code> 就是报告的封印 <code>seal.mac</code>（HMAC-SHA256）：传 <code>sig</code> 时会比对它是否等于报告记录里的签章，用来发现“证书换了报告”或“链接被替换”。也支持查询串写法：<code>GET /api/verify?id=&lt;id&gt;&amp;sig=&lt;mac&gt;</code>。</p>
${table(['参数', '位置', '必填', '说明'], [
    ['id', 'path（或 query id）', '是', '报告编号（24 位小写十六进制）'],
    ['sig', 'query', '否', '证书 / 二维码里的签章；传入后会与报告 seal.mac 比对，并在 sig_matches 里给出结果'],
  ], { wide: [3] })}
${codeBlock([
    { id: 'curl', label: 'cURL', code: `curl -sS "${root}/api/verify/${SAMPLE_ID}?sig=${SAMPLE_SIG}"` },
    { id: 'python', label: 'Python', code: ['import requests', `res = requests.get("${root}/api/verify/${SAMPLE_ID}", params={"sig": "${SAMPLE_SIG}"}, timeout=30).json()`, 'print(res["valid"], res["reason"])'].join('\n') },
    { id: 'node', label: 'Node.js', code: `const res = await fetch("${root}/api/verify/${SAMPLE_ID}?sig=${SAMPLE_SIG}").then((r) => r.json());\nconsole.log(res.valid, res.reason);` },
])}
<h3>返回示例（有效）</h3>
${codeBlock([{ id: '200', label: '200 JSON', code: verifyExample }])}
${table(['字段', '类型', '说明'], [
    ['valid', 'boolean', '报告封印是否有效；带 sig 时还要求签章与报告记录一致'],
    ['reason', 'string', '人类可读的校验说明'],
    ['id', 'string', '报告编号'],
    ['cert_no', 'string', '证书编号 XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>'],
    ['sig', 'string', '报告记录里的签章（seal.mac）'],
    ['summary', 'object', '{ model, score, label, createdAt }'],
    ['sig_matches', 'boolean | null', '传入的 sig 是否与报告 seal.mac 一致；未传 sig 时为 null'],
  ], { wide: [2] })}
${table(['HTTP 状态', '含义'], [
    ['200', '校验完成：看 valid 与 reason（签章不一致时 valid = false、sig_matches = false）'],
    ['400', '检测 ID 无效'],
    ['404', '报告不存在或已被清理'],
    ['409', '检测尚未完成，暂未签发证书'],
    ['410', '报告已超过 30 天有效期'],
  ], { wide: [1] })}
<p class="api-muted">也可以把报告 JSON 上传到 <a href="#/verify">验真中心</a> 校验（<code>POST /api/verify</code>，上传参与封印的字段即可）；扫码打开的就是 <a href="#/verify">验真中心</a> 的 <code>#/verify?id=&lt;id&gt;&amp;sig=&lt;mac&gt;</code> 页面。</p>
</section>

<section class="card api-sec" id="api-report">
<h2>报告与证书</h2>
${endpointHead('GET', '/api/reports/{id}')}
<p>读取一份已保存的报告（非所有者拿到隐藏了接口地址的副本），响应里新增 <code>cert</code> 字段。没有跑完（或没有封印）时 <code>cert</code> 为 <code>null</code>。</p>
${codeBlock([
    { id: 'curl', label: 'cURL', code: `curl -sS "${root}/api/reports/${SAMPLE_ID}"` },
    { id: 'node', label: 'Node.js', code: `const res = await fetch("${root}/api/reports/${SAMPLE_ID}").then((r) => r.json());\nconsole.log(res.cert);` },
])}
<h3>cert 字段</h3>
${codeBlock([{ id: '200', label: '200 JSON（节选）', code: reportExample }])}
${table(['字段', '类型', '说明'], [
    ['cert_no', 'string', '证书编号：XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>；日期用报告的 createdAt 按北京时间算'],
    ['issued_at', 'string', '签发时间（与报告 createdAt 相同）'],
    ['verify_url', 'string', '验真链接：站点根 + /#/verify?id=<id>&sig=<mac>；配置了 PUBLIC_URL 或在受信反代后面时是完整地址，否则是站内相对地址'],
    ['sig', 'string', '签章：报告的封印 seal.mac（HMAC-SHA256 十六进制）'],
    ['issuer', 'string', '签发方：站点名（SITE_NAME）'],
  ], { wide: [2] })}
<p class="api-muted">验真链接会打开 <code>#/verify?id=…&amp;sig=…</code>，验真中心自动调用上面的证书验真接口并展示结果；报告页导出的鉴定证书 PNG 与二维码用的是同一个链接。</p>
</section>

<section class="card api-sec" id="api-openapi">
<h2>OpenAPI 规范</h2>
${endpointHead('GET', '/api/v1/openapi.json')}
<p>机器可读的 OpenAPI 3.1.0 文档，覆盖本页全部接口、参数、响应与 schema，适合直接交给编程 Agent 或生成客户端。不消耗创建额度。</p>
${codeBlock([
    { id: 'curl', label: 'cURL', code: `curl -sS "${root}/api/v1/openapi.json"` },
    { id: 'node', label: 'Node.js', code: `const spec = await fetch("${root}/api/v1/openapi.json").then((r) => r.json());\nconsole.log(spec.openapi, Object.keys(spec.paths));` },
])}
<p><a class="btn" href="api/v1/openapi.json" target="_blank" rel="noopener noreferrer">打开 OpenAPI 3.1 规范</a> <button type="button" class="api-copy" data-api-copy="text" data-copy-value="${root}/api/v1/openapi.json">复制规范地址</button></p>
</section>

<section class="card api-sec" id="api-privacy">
<h2>隐私、限制与错误处理</h2>
<h3>密钥与数据</h3>
<ul class="details">
<li><strong>密钥只在内存里</strong>：创建检测时，API Key 只保存在服务端内存的任务对象里，任务结束立即清除；不写入磁盘、不进日志、不进报告。单问单答的密钥同样只在一次请求内使用，不落盘、不记录。</li>
<li><strong>错误信息不回显密钥</strong>：上游报错、校验错误都会先把密钥抹掉；日志只记方法、路径和状态码，不记请求体。</li>
<li><strong>建议用临时密钥</strong>：检测会消耗你密钥里的额度，检测完可以在中转站后台作废。用公开 API 也请遵守同样的习惯。</li>
<li><strong>报告保留 30 天</strong>，到期自动清理；公共 API 检测强制不公开、不进全站报告，服务重启后仍可凭报告编号查询。</li>
<li><strong>报告副本隐藏地址</strong>：查询结果里的 report 是隐藏了接口地址、域名和 IP 的副本；分数、结论和封印不变。</li>
<li><strong>内网防护</strong>：公开部署下，base_url 指向内网 / 本机 / 云元数据地址会被拒绝（400）；自用部署可以用 ALLOW_PRIVATE 打开内网检测。</li>
</ul>
<h3>错误响应</h3>
<p>除单问单答失败（502 时响应体里 ok = false 并带 error）外，错误统一返回 JSON <code>{ "error": "..." }</code>，限流时带 <code>Retry-After</code> 响应头：</p>
${table(['HTTP 状态', '含义'], [
    ['400', '参数不合法（缺字段、地址被拦截、未知 sections、timeout 越界等）'],
    ['404', '没有这个检测 / 报告，或不是公共 API 来源'],
    ['409', '检测尚未完成，暂未签发证书（验真接口）'],
    ['410', '已超过 30 天有效期'],
    ['413', '请求体太大（上限 64 KB）'],
    ['415', '请求体必须是 application/json'],
    ['429', '超过频率限制或并发上限；看 Retry-After'],
    ['502', '单问单答时上游失败；创建检测的上游失败会体现在报告状态里'],
    ['503', '队列已满，稍后再试'],
  ], { wide: [1] })}
<h3>局限</h3>
<p>检测只反映检测当时、这把密钥、这个模型的表现：中转站可以在检测之后换渠道，也可能对不同用户区别对待。黑盒检测只能从响应里推断，报告里的反作弊信号能提高发现概率，但不能保证抓到所有手法。本接口与任何中转站没有隶属关系，结论仅供参考。</p>
<p class="api-foot">机器可读规范：<a href="api/v1/openapi.json" target="_blank" rel="noopener noreferrer">/api/v1/openapi.json</a> · 评分口径见 <a href="#/docs">评分标准</a> · 有任何问题先看 <a href="#/docs">常见问题</a>。</p>
</section>

</div>
</div>
<p class="api-copied" id="api-copied" aria-live="polite"></p>
</div>`);

  // ── 交互：复制、选项卡切换、键盘方向键 ─────────────────────────────────────
  const timers = [];
  const copiedEl = view.querySelector('#api-copied');

  const selectTab = (wrap, id) => {
    for (const btn of wrap.querySelectorAll('[data-api-tab]')) {
      const on = btn.getAttribute('data-api-tab') === id;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.setAttribute('tabindex', on ? '0' : '-1');
    }
    for (const panel of wrap.querySelectorAll('[data-api-panel]')) {
      panel.hidden = panel.getAttribute('data-api-panel') !== id;
    }
  };

  const onClick = async (e) => {
    const tab = e.target.closest && e.target.closest('[data-api-tab]');
    if (tab) {
      const wrap = tab.closest('[data-api-tabs]');
      if (wrap) selectTab(wrap, tab.getAttribute('data-api-tab'));
      return;
    }
    const btn = e.target.closest && e.target.closest('[data-api-copy]');
    if (!btn) return;
    let text = btn.getAttribute('data-copy-value') || '';
    if (!text) {
      const wrap = btn.closest('[data-api-code]');
      if (wrap) {
        const panels = wrap.querySelectorAll('pre');
        let panel = null;
        for (const p of panels) if (!p.hidden) panel = p;
        if (!panel && panels.length) panel = panels[0];
        text = panel ? panel.textContent : '';
      }
    }
    if (!text) return;
    const ok = await copyText(text);
    if (!ok) return;
    btn.textContent = '已复制';
    btn.classList.add('is-copied');
    if (copiedEl) copiedEl.textContent = '已复制到剪贴板';
    timers.push(
      setTimeout(() => {
        btn.textContent = '复制';
        btn.classList.remove('is-copied');
        if (copiedEl) copiedEl.textContent = '';
      }, 1500),
    );
  };

  const onKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tab = e.target.closest && e.target.closest('[data-api-tab]');
    if (!tab) return;
    const wrap = tab.closest('[data-api-tabs]');
    if (!wrap) return;
    const tabs = [...wrap.querySelectorAll('[data-api-tab]')];
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (!next) return;
    e.preventDefault();
    next.focus();
    selectTab(wrap, next.getAttribute('data-api-tab'));
  };

  view.addEventListener('click', onClick);
  view.addEventListener('keydown', onKey);
  return () => {
    view.removeEventListener('click', onClick);
    view.removeEventListener('keydown', onKey);
    for (const t of timers) clearTimeout(t);
  };
}
