// 首页的交互：检测台（连接网关 + 单问单答 + cURL 粘贴）和"最近公开的检测"。
// 页面骨架、首屏和介绍区块由服务端直出（server/site/）；检测台在这里按访客上次填的内容重绘一遍。
import { api, getMeta } from './api.mjs';
import { loadForm, saveForm } from './local.mjs';
import { html, fmtNum } from './util.mjs';
import { icon } from './icons.mjs';
import { LEVEL, consoleTemplate } from './home-view.mjs';
import { reportRow } from './page-reports.mjs';
import { bindFormKit, fail, hostOf, launch, reveal } from './form-kit.mjs';
import { cleanApiKey, cleanBaseUrl, looksLikeCurl, parseCurlSnippet } from './curl.mjs';

const recentTeaser = (r) => html`<section class="lp-sec board-sec" aria-labelledby="recent-h"><header class="sec-head"><p class="eyebrow">全站报告</p><h2 id="recent-h">最近公开的检测</h2>
<p class="sec-lead">检测者选择公开的结果：只有模型、得分和结论，不显示被测的接口地址。点开能看到完整的证据。</p></header>
<div class="card list-card"><ol class="pr-list">${r.reports.map(reportRow)}</ol></div>
<p class="sec-more"><a href="#/reports">查看全站报告（共 ${r.total} 份）${icon('arrow', 16)}</a><a href="#/reports">按检测 ID 查看报告${icon('arrow', 16)}</a></p></section>`;

/** 接口地址 / Key 的清洗与 cURL 粘贴解析。返回一个 get()，提交时拿到清洗后的值。 */
function bindCurl(form) {
  const url = form.querySelector('#f-url');
  const key = form.querySelector('#f-key');
  const model = form.querySelector('#f-model');
  const proto = form.querySelector('#f-proto');
  const note = form.querySelector('#curl-note');
  const flash = (text, bad = false) => {
    if (!note) return;
    note.textContent = text;
    note.hidden = !text;
    note.className = bad ? 'hint hint-bad' : 'hint hint-ok';
  };
  const applyCurl = (raw) => {
    const parsed = parseCurlSnippet(raw);
    if (!parsed) return false;
    const filled = [];
    if (parsed.baseUrl) {
      url.value = parsed.baseUrl;
      filled.push('接口地址');
    }
    if (parsed.key) {
      key.value = parsed.key;
      filled.push('API Key');
    }
    if (parsed.model) {
      model.value = parsed.model;
      model.dispatchEvent(new Event('input', { bubbles: true }));
      filled.push('目标模型');
    }
    if (parsed.protocol && proto) {
      proto.value = parsed.protocol;
      filled.push('接口格式');
    }
    if (filled.length) flash(`已从 cURL 自动填入：${filled.join(' · ')}`);
    return filled.length > 0;
  };
  url.addEventListener('input', () => {
    if (!looksLikeCurl(url.value)) return;
    if (!applyCurl(url.value)) flash('这条 cURL 没有解析出接口地址、密钥或模型，请检查后重试。', true);
  });
  url.addEventListener('change', () => {
    if (looksLikeCurl(url.value)) return;
    const c = cleanBaseUrl(url.value);
    if (c.changed) url.value = c.value;
    if (c.protocol && proto && proto.value === 'auto') proto.value = c.protocol;
  });
  key.addEventListener('change', () => {
    const c = cleanApiKey(key.value);
    if (c.changed) key.value = c.value;
  });
  return {
    get() {
      let raw = url.value.trim();
      if (looksLikeCurl(raw)) {
        const parsed = parseCurlSnippet(raw);
        if (parsed) {
          if (parsed.baseUrl) raw = parsed.baseUrl;
          if (parsed.key && !key.value.trim()) key.value = parsed.key;
          if (parsed.model && !model.value.trim()) model.value = parsed.model;
          if (parsed.protocol && proto && proto.value === 'auto') proto.value = parsed.protocol;
        }
      }
      const cu = cleanBaseUrl(raw);
      if (cu.changed) url.value = cu.value;
      if (cu.protocol && proto && proto.value === 'auto') proto.value = cu.protocol;
      const ck = cleanApiKey(key.value);
      if (ck.changed) key.value = ck.value;
      return { baseUrl: cu.value, apiKey: ck.value, protocol: proto ? proto.value : 'auto' };
    },
  };
}

/** 单问单答：复用检测表单里的地址、密钥、模型和协议，直接问一个问题。 */
function bindAsk(desk, alive) {
  const panel = desk.querySelector('#ask-panel');
  if (!panel) return;
  const form = desk.querySelector('#audit-form');
  const prompt = desk.querySelector('#ask-prompt');
  const effort = desk.querySelector('#ask-effort');
  const send = desk.querySelector('#ask-send');
  const err = desk.querySelector('#ask-error');
  const out = desk.querySelector('#ask-result');
  let asking = false;
  const showErr = (msg) => {
    err.textContent = msg;
    err.hidden = !msg;
  };
  const usageText = (u) => {
    if (!u || typeof u !== 'object') return '';
    const input = u.input ?? u.prompt_tokens ?? u.promptTotal ?? null;
    const output = u.output ?? u.completion_tokens ?? null;
    const parts = [];
    if (input != null) parts.push(`输入 ${fmtNum(input)} token`);
    if (output != null) parts.push(`输出 ${fmtNum(output)} token`);
    return parts.join(' · ');
  };
  async function sendOnce() {
    if (asking) return;
    showErr('');
    const question = prompt.value.trim();
    if (!question) return showErr('先写一个问题再发送。');
    const data = new FormData(form);
    let baseUrl = String(data.get('baseUrl') ?? '').trim();
    let apiKey = String(data.get('apiKey') ?? '').trim();
    const model = String(data.get('model') ?? '').trim();
    let protocol = String(data.get('protocol') ?? 'auto') || 'auto';
    if (looksLikeCurl(baseUrl)) {
      const parsed = parseCurlSnippet(baseUrl);
      if (parsed) {
        if (parsed.baseUrl) baseUrl = parsed.baseUrl;
        if (parsed.key && !apiKey) apiKey = parsed.key;
        if (parsed.protocol && protocol === 'auto') protocol = parsed.protocol;
      }
    }
    const cu = cleanBaseUrl(baseUrl);
    baseUrl = cu.value;
    if (cu.protocol && protocol === 'auto') protocol = cu.protocol;
    apiKey = cleanApiKey(apiKey).value;
    if (!baseUrl) return showErr('先填写接口地址。');
    if (!apiKey) return showErr('先填写 API Key。');
    if (!model) return showErr('先填写目标模型。');
    asking = true;
    send.disabled = true;
    out.hidden = true;
    out.textContent = '';
    const t0 = Date.now();
    try {
      const r = await api('ask', {
        method: 'POST',
        body: { base_url: baseUrl, api_key: apiKey, model, protocol, prompt: question, max_tokens: 1024, ...(effort.value ? { effort: effort.value } : {}) },
      });
      if (!alive()) return;
      if (!r || r.ok === false || r.error) {
        showErr(r?.error || '这次提问没有得到回答。');
        if (r?.answer) renderAnswer(r);
        return;
      }
      renderAnswer(r);
    } catch (e) {
      if (!alive()) return;
      showErr(e?.message || '提问失败，请检查网络后重试。');
    } finally {
      asking = false;
      send.disabled = false;
    }
  }
  function renderAnswer(r) {
    out.textContent = '';
    const top = document.createElement('p');
    top.className = 'ask-meta';
    const parts = [];
    if (r.model) parts.push(r.model);
    if (r.ms != null) parts.push(`${(r.ms / 1000).toFixed(2)} 秒`);
    const ut = usageText(r.usage);
    if (ut) parts.push(ut);
    top.textContent = parts.filter(Boolean).join(' · ');
    const body = document.createElement('div');
    body.className = 'ask-answer';
    body.textContent = r.answer || '（模型没有返回正文）';
    out.appendChild(top);
    if (r.thinking) {
      const d = document.createElement('details');
      d.className = 'ask-thinking';
      const s = document.createElement('summary');
      s.textContent = '查看思考过程';
      const pre = document.createElement('pre');
      pre.textContent = r.thinking;
      d.appendChild(s);
      d.appendChild(pre);
      out.appendChild(d);
    }
    out.appendChild(body);
    out.hidden = false;
  }
  send.addEventListener('click', sendOnce);
  prompt.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      sendOnce();
    }
  });
  panel.addEventListener('toggle', () => {
    if (panel.open) prompt.focus({ preventScroll: true });
  });
}

export async function homePage(view, alive) {
  const meta = await getMeta();
  if (!alive()) return undefined;
  const desk = document.getElementById('start');
  if (!desk) return undefined;
  const ac = new AbortController();
  desk.innerHTML = String(consoleTemplate(meta, loadForm()));
  const form = desk.querySelector('#audit-form');
  const errorBox = desk.querySelector('#form-error');
  bindFormKit(form, alive);
  const curl = bindCurl(form);
  bindAsk(desk, alive);

  const estimate = () => {
    const data = new FormData(form);
    const suite = meta.suites.find((s) => s.id === data.get('suite'));
    const level = LEVEL[data.get('suite')] ?? 1;
    const groups = new Set(data.getAll('groups'));
    const list = meta.probes.filter((p) => LEVEL[p.level] <= level && groups.has(p.group));
    const sum = (k) => list.reduce((a, p) => a + (p.cost?.[k] ?? 0), 0);
    const control = String(data.get('controlUrl') ?? '').trim();
    desk.querySelector('#suite-hint').textContent = suite?.desc ?? '';
    desk.querySelector('#estimate').textContent = list.length
      ? `本次共 ${list.length} 项，约 ${sum('req') + 1} 次请求，输入约 ${fmtNum(sum('tin'))} token，输出约 ${fmtNum(sum('tout'))} token。${control ? '对照组密钥上会再产生大致相同的用量。' : ''}`
      : '至少要选一个检测维度。';
    // 只选了部分维度的检测不进全站报告（总分没法和别人比）：把"公开本次结果"置灰并说明原因
    const pub = form.elements.publish;
    if (pub) {
      const partial = groups.size < meta.dimensions.length;
      pub.disabled = partial;
      desk.querySelector('#publish-note').hidden = !partial;
    }
  };
  form.addEventListener('change', estimate);
  form.addEventListener('input', estimate);
  estimate();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cleaned = curl.get();
    const d = new FormData(form);
    const v = (k) => String(d.get(k) ?? '').trim();
    if (!cleaned.baseUrl) return fail(errorBox, '请填写接口地址。');
    if (!cleaned.apiKey) return fail(errorBox, '请填写 API 密钥。');
    if (!v('model')) return fail(errorBox, '请填写模型名。');
    const groups = d.getAll('groups');
    if (!groups.length) return fail(errorBox, '至少要选一个检测维度。');
    if (Boolean(v('controlUrl')) !== Boolean(v('controlKey'))) return fail(errorBox, '对照组的地址和密钥要么都填，要么都不填。');
    const body = { baseUrl: cleaned.baseUrl, apiKey: cleaned.apiKey, model: v('model'), protocol: cleaned.protocol || 'auto', suite: v('suite') || 'standard', publish: d.get('publish') === 'on' };
    if (groups.length < meta.dimensions.length) body.groups = groups;
    if (v('controlUrl')) body.control = { baseUrl: v('controlUrl'), apiKey: v('controlKey'), model: v('controlModel') || undefined };
    // 记住的是勾选状态本身：因为只选了部分维度而被置灰时，不当成"用户不想公开"
    saveForm({ baseUrl: body.baseUrl, model: body.model, protocol: body.protocol, suite: body.suite, publish: form.elements.publish ? form.elements.publish.checked : undefined });
    return launch(body, { host: hostOf(body.baseUrl), model: body.model, suite: body.suite }, errorBox, desk.querySelector('#submit'));
  });

  view.innerHTML = '';
  let stop = reveal(document.getElementById('main'));
  if (meta.publicFeed) {
    // 最近公开的检测：有公开的结果时才出现。只有模型、得分和结论，没有接口地址
    api('public/reports?size=5')
      .then((r) => {
        if (!alive() || !r.reports?.length) return;
        view.innerHTML = String(recentTeaser(r));
        stop();
        stop = reveal(document.getElementById('main'));
      })
      .catch(() => {});
  }
  return () => {
    ac.abort();
    stop();
  };
}
