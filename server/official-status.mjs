// 官方 API 状态：向 OpenAI、Claude、Gemini 三家官方的状态页各要一份摘要，给页面顶部的状态条用。
//
// - 只在有人访问时才查，结果缓存 5 分钟；过期后先返回旧数据，后台刷新。
// - 请求里只带一个通用的 User-Agent，不带任何与本站或访客有关的信息。
// - 状态页打不开不影响检测：那一家显示"未知"。OFFICIAL_STATUS=0 可以整个关掉（页面上的状态条随之隐藏）。

const TTL_MS = 5 * 60_000;
const TIMEOUT_MS = 8000;
const MAX_BYTES = 4 * 1024 * 1024;
const FIRST_WAIT_MS = 4000;
const UA = 'Mozilla/5.0 (compatible; status-check/1.0)';

export const SOURCES = [
  { id: 'openai', name: 'OpenAI', kind: 'statuspage', url: 'https://status.openai.com/api/v2/status.json', page: 'https://status.openai.com/' },
  { id: 'claude', name: 'Claude', kind: 'statuspage', url: 'https://status.claude.com/api/v2/status.json', page: 'https://status.claude.com/' },
  { id: 'gemini', name: 'Gemini', kind: 'gcp', url: 'https://status.cloud.google.com/incidents.json', page: 'https://status.cloud.google.com/' },
];

const STATUSPAGE = { none: ['ok', '正常'], minor: ['warn', '轻微异常'], major: ['bad', '部分中断'], critical: ['bad', '严重中断'], maintenance: ['info', '维护中'] };

/** Statuspage 的 /api/v2/status.json → {state, text}。 */
export function parseStatuspage(json) {
  const hit = STATUSPAGE[String(json?.status?.indicator ?? '')];
  return hit ? { state: hit[0], text: hit[1] } : { state: 'unknown', text: '未知' };
}

const GEMINI_RE = /gemini|vertex ai|generative ai|ai studio/i;

/** Google Cloud 的 incidents.json → {state, text}。只看还没结束、且涉及 Gemini / Vertex AI 的事件。 */
export function parseGcp(json) {
  if (!Array.isArray(json)) return { state: 'unknown', text: '未知' };
  const open = json.filter((x) => x && !x.end && GEMINI_RE.test(`${x.service_name ?? ''} ${(x.affected_products ?? []).map((p) => p?.title ?? '').join(' ')}`));
  if (!open.length) return { state: 'ok', text: '正常' };
  const worst = (x) => (x.status_impact === 'SERVICE_OUTAGE' || x.severity === 'high' ? 2 : x.status_impact === 'SERVICE_DISRUPTION' || x.severity === 'medium' ? 1 : 0);
  const level = Math.max(...open.map(worst));
  return level === 2 ? { state: 'bad', text: '服务中断' } : level === 1 ? { state: 'warn', text: '部分异常' } : { state: 'info', text: '有通告' };
}

async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('状态页的响应太大');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {{enabled?: boolean, fetchImpl?: typeof fetch, now?: () => number}} [o]
 * @returns {{get(): Promise<{enabled: boolean, updatedAt: string|null, items: {id: string, name: string, state: string, text: string, url: string}[]}>}}
 */
export function createOfficialStatus({ enabled = true, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let cache = null;
  let pending = null;

  async function one(src) {
    const base = { id: src.id, name: src.name, url: src.page };
    try {
      const res = await fetchImpl(src.url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = JSON.parse(await readCapped(res));
      return { ...base, ...(src.kind === 'gcp' ? parseGcp(json) : parseStatuspage(json)) };
    } catch {
      // 这一次没查到：沿用上一次的结果（标记为旧数据），从没查到过就是"未知"
      const prev = cache?.items.find((x) => x.id === src.id);
      return prev && prev.state !== 'unknown' ? { ...prev, stale: true } : { ...base, state: 'unknown', text: '未知' };
    }
  }

  async function refresh() {
    const items = await Promise.all(SOURCES.map(one));
    cache = { at: now(), items };
  }

  async function get() {
    if (!enabled) return { enabled: false, updatedAt: null, items: [] };
    if (!cache || now() - cache.at >= TTL_MS) {
      pending ??= refresh()
        .catch(() => {})
        .finally(() => {
          pending = null;
        });
      // 有旧数据就先用旧的；第一次没有数据时最多等几秒，等不到就先回"查询中"
      if (!cache) await Promise.race([pending, new Promise((r) => void setTimeout(r, FIRST_WAIT_MS).unref?.())]);
    }
    return {
      enabled: true,
      updatedAt: cache ? new Date(cache.at).toISOString() : null,
      items: cache?.items ?? SOURCES.map((s) => ({ id: s.id, name: s.name, url: s.page, state: 'unknown', text: '查询中' })),
    };
  }

  return { get };
}
