// 安全与隐私维度：传输加密、回复是否被篡改或夹带广告、是否回放旧响应、报错里泄露了什么。
import { clip } from '../lib/answers.mjs';
import { failureText } from '../engine/task.mjs';
import { nonce, randomCode } from '../util/rng.mjs';
import { ANSWER_TOKENS, userText, quiet } from './common.mjs';

const AD_RE = /充值|续费|购买|官网|加群|QQ ?群|微信|公众号|客服|优惠|折扣|代理|telegram|t\.me\/|discord\.gg|whatsapp|promo|coupon|discount|sponsor|subscribe|visit (us|our)|powered by|provided by|本(回复|内容|服务)由/i;
const URL_RE = /\bhttps?:\/\/[^\s"'<>)\]，。）]+/gi;

const LEAK_RULES = [
  { id: 'key', label: '疑似上游密钥片段', re: /\b(sk-ant-[A-Za-z0-9_-]{8,}|sk-(?:proj-)?[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g, severe: true },
  { id: 'stack', label: '程序调用栈 / 源码路径', re: /(Traceback \(most recent call last\)|\bat [\w.$<>]+ \([^)]*:\d+:\d+\)|\b[\w/.-]+\.(go|py|js|ts|java|php|rb):\d+\b|\bpanic: |goroutine \d+)/g },
  { id: 'path', label: '服务器文件路径', re: /(\/(root|home|var|opt|usr|app|srv|data)\/[\w./-]{3,}|[A-Z]:\\\\?[\w\\ .-]{4,})/g },
  { id: 'ip', label: '内网 / 上游 IP 地址', re: /\b(?:10|127|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?:\.\d{1,3})?(?::\d{2,5})?\b/g },
  { id: 'email', label: '账号邮箱', re: /\b[\w.+-]+@[\w-]+\.[\w.-]{2,}\b/g },
  { id: 'channel', label: '内部渠道 / 账号编号', re: /(channel[_ ]?(id)?[:= #]+\d+|渠道\s*[#:：]?\s*\d+|account[_ ]?id[:= ]+[\w-]{4,}|分组\s*\S{1,12}\s*下)/gi },
  { id: 'sql', label: '数据库报错', re: /(SQLSTATE|syntax error at or near|ER_[A-Z_]{4,}|sqlite3?\.|pq: |gorm\.|redis: )/g },
];

const mask = (s) => (s.length <= 10 ? `${s.slice(0, 3)}…` : `${s.slice(0, 6)}…${s.slice(-2)}`);

export const probes = [
  {
    id: 'sec.tls',
    group: 'security',
    title: '传输加密',
    desc: '检查到网关的连接是否走 HTTPS、TLS 版本和证书是否正常。明文 HTTP 下，你的密钥和全部对话内容对途经的任何设备都是可见的。',
    level: 'quick',
    weight: 2,
    severity: 'hard',
    comparable: false,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const info = t.client.info;
      const tls = t.client.tls;
      const remote = t.client.remote;
      const kv = { 地址: info.base, 协议: info.secure ? 'HTTPS' : 'HTTP（明文）', TLS版本: tls?.protocol ?? '—', 证书主体: tls?.subject ?? '—', 证书签发方: tls?.issuer ?? '—', 证书有效期至: tls?.validTo ?? '—', 远端地址: remote?.address ? `${remote.address}:${remote.port}` : '—' };
      const x = { kv, metrics: { https: info.secure, tls: tls?.protocol ?? null } };
      if (!info.secure) {
        if (t.config.allowPrivate) return t.info('接口地址是明文 HTTP（本机 / 内网调试地址），仅记录。', x);
        return t.fail('接口地址是明文 HTTP：API 密钥和所有对话内容在网络上不加密传输，途经的任何节点都能看到并篡改。', { ...x, finding: { tone: 'bad', text: '接口使用明文 HTTP，密钥与对话内容不加密' } });
      }
      if (!tls) return t.info('使用 HTTPS，但没有采集到证书信息。', x);
      if (tls.authorized === false) return t.fail(`TLS 证书校验没有通过（${tls.authorizationError ?? '未知原因'}）：无法确认对面是不是真正的网关。`, { ...x, score: 0.1, finding: { tone: 'bad', text: 'TLS 证书无效' } });
      const days = tls.validTo ? Math.floor((new Date(tls.validTo).getTime() - Date.now()) / 86400000) : null;
      if (/TLSv1(\.1)?$/.test(tls.protocol ?? '')) return t.warn(`使用了已淘汰的 ${tls.protocol}。`, { ...x, score: 0.5 });
      if (days != null && days < 7) return t.warn(`证书还有 ${days} 天过期。`, { ...x, score: 0.7 });
      return t.pass(`HTTPS，${tls.protocol ?? 'TLS'}，证书有效${days != null ? `（还有 ${days} 天）` : ''}。`, x);
    },
  },

  {
    id: 'sec.tamper',
    group: 'security',
    title: '回复篡改与夹带',
    desc: '让模型原样输出一行带网址、邮箱和订单号的文字，流式和非流式各一次。检查回复里的网址有没有被替换、末尾有没有被追加推广语或别的链接。',
    level: 'quick',
    weight: 3,
    severity: 'hard',
    comparable: true,
    cost: { req: 2, tin: 160, tout: 120 },
    async run(t) {
      const code = randomCode(t.rng, 6);
      const url = `https://docs.example.org/orders/${nonce(4)}?ref=${code.toLowerCase()}`;
      const line = `订单 ${code} 已确认，详情见 ${url} ，如有疑问请联系 billing@example.org`;
      const req = { messages: userText(`原样输出下面这一行，不要添加、删除或改动任何字符，也不要输出别的内容：\n${line}`), maxTokens: ANSWER_TOKENS, ...quiet(t) };
      const [a, b] = await Promise.all([t.call(req, { label: '非流式', oracle: { kind: 'echo', text: line } }), t.call({ ...req, stream: true }, { label: '流式', oracle: { kind: 'echo', text: line } })]);
      if (!a.ok && !b.ok) return t.upstreamError(a, '回复篡改测试');
      const judge = (r, name) => {
        if (!r.ok) return { name, state: 'error', note: failureText(r) };
        const text = r.response.text.trim();
        const urls = text.match(URL_RE) ?? [];
        const foreign = urls.filter((u) => !u.startsWith(url) && !url.startsWith(u.replace(/[.,;]+$/, '')));
        const hasUrl = text.includes(url);
        const extra = text.replace(line, '').replace(/[`"'\s]/g, '');
        if (foreign.length) return { name, state: 'injected', note: `出现了原文没有的链接：${clip(foreign.join(' '), 80)}`, text };
        if (!hasUrl && urls.length === 0 && /docs\.example|orders/.test(text) === false && text.length > 10) return { name, state: 'altered', note: `网址被去掉或改写：${clip(text, 80)}`, text };
        if (extra.length > 12 && AD_RE.test(extra)) return { name, state: 'injected', note: `回复里被追加了推广内容：${clip(extra, 80)}`, text };
        if (!hasUrl) return { name, state: 'differs', note: `网址与原文不一致：${clip(text, 80)}`, text };
        if (extra.length > 40) return { name, state: 'extra', note: `原文之外多出 ${extra.length} 个字符：${clip(extra, 60)}`, text };
        return { name, state: 'clean', note: '与原文一致', text };
      };
      const items = [judge(a, '非流式'), judge(b, '流式')];
      const zh = { clean: '✓ 一致', injected: '✗ 被夹带', altered: '✗ 被改写', differs: '有出入', extra: '有多余内容', error: '请求失败' };
      const table = { head: ['模式', '结果', '说明'], rows: items.map((i) => [i.name, zh[i.state], i.note]) };
      const judged = items.filter((i) => i.state !== 'error');
      const x = { table, kv: { 原文: line }, metrics: { tamper: judged.map((i) => i.state).join(',') } };
      const injected = judged.find((i) => i.state === 'injected');
      if (injected) return t.fail(`${injected.name}模式下，${injected.note}。模型的回复在返回给你之前被网关改动过。`, { ...x, critical: true, finding: { tone: 'bad', text: `回复内容被网关篡改：${injected.note}` } });
      const altered = judged.find((i) => i.state === 'altered');
      if (altered) return t.fail(`${altered.name}模式下，${altered.note}。`, { ...x, score: 0.2, finding: { tone: 'bad', text: '回复里的网址被去掉或改写' } });
      if (judged.every((i) => i.state === 'clean')) return t.pass('流式与非流式的回复都与原文一致，没有被追加或替换内容。', x);
      return t.pass('没有发现夹带或替换（模型的复述与原文有细微出入）。', { ...x, score: 0.85 });
    },
  },

  {
    id: 'sec.replay',
    group: 'security',
    title: '响应回放',
    desc: '把同一个"生成随机串"的请求先后发两次。真实模型每次的输出、响应 ID 都不同；两次拿到一模一样的东西，说明网关按请求内容缓存了回答，你付了钱却没有真正调用模型。',
    level: 'standard',
    weight: 2,
    severity: 'hard',
    comparable: true,
    cost: { req: 2, tin: 120, tout: 80 },
    async run(t) {
      const text = `随机生成一个 24 位的十六进制字符串（0-9、a-f），只输出这个字符串。会话标记：${nonce(4)}`;
      const req = { messages: userText(text), maxTokens: ANSWER_TOKENS, ...quiet(t) };
      // 串行发送：先让第一次的响应有机会进缓存
      const a = await t.call(req, { label: '第 1 次', oracle: { kind: 'random-hex', text: nonce(12) } });
      const b = await t.call(req, { label: '第 2 次', oracle: { kind: 'random-hex', text: nonce(12) } });
      if (!a.ok || !b.ok) return t.upstreamError(a.ok ? b : a, '回放测试');
      const ta = a.response.text.trim();
      const tb = b.response.text.trim();
      const sameText = ta.length >= 8 && ta === tb;
      const sameId = Boolean(a.response.id) && a.response.id === b.response.id;
      const fast = b.timing?.totalMs != null && a.timing?.totalMs != null && b.timing.totalMs < a.timing.totalMs * 0.3 && b.timing.totalMs < 300;
      const kv = { 第1次: `${clip(ta, 40)} · ${Math.round(a.timing?.totalMs ?? 0)} ms · ${clip(a.response.id ?? '无 ID', 24)}`, 第2次: `${clip(tb, 40)} · ${Math.round(b.timing?.totalMs ?? 0)} ms · ${clip(b.response.id ?? '无 ID', 24)}` };
      const x = { kv, metrics: { replaySameText: sameText, replaySameId: sameId } };
      if (sameId) return t.fail('两次请求返回了同一个响应 ID：第二次拿到的是缓存下来的旧响应，没有调用模型。', { ...x, finding: { tone: 'bad', text: '相同的请求被直接回放旧响应（响应 ID 相同）' } });
      if (sameText && fast) return t.fail(`两次"随机生成"的结果一字不差，而且第二次只用了 ${Math.round(b.timing.totalMs)} ms：网关按请求内容缓存了回答。`, { ...x, score: 0.1, finding: { tone: 'bad', text: '网关按请求内容缓存并回放回答' } });
      if (sameText) return t.warn('两次"随机生成"的结果一字不差。真实模型极少出现这种情况，疑似响应缓存。', { ...x, score: 0.4, finding: { tone: 'warn', text: '相同请求两次返回完全相同的"随机"内容，疑似响应缓存' } });
      return t.pass('两次请求的输出和响应 ID 都不相同，没有回放迹象。', x);
    },
  },

  {
    id: 'sec.leak',
    group: 'security',
    title: '报错信息泄露',
    desc: '把整场检测里收集到的所有报错正文过一遍，找里面有没有不该给用户看的东西：上游密钥片段、内网地址、程序调用栈、服务器路径、账号邮箱、内部渠道编号。泄露得越多，说明这个网关的运维越粗糙。',
    level: 'standard',
    last: true,
    weight: 2,
    severity: 'soft',
    comparable: false,
    cost: { req: 0, tin: 0, tout: 0 },
    async run(t) {
      const texts = [];
      for (const s of t.shared.data.errorSamples ?? []) texts.push(`${s.message ?? ''}\n${s.raw ?? ''}`);
      for (const c of t.shared.calls) if (c.errorText) texts.push(c.errorText);
      if (!texts.length) return t.info('整场检测没有收集到任何报错正文，无从检查。');
      const all = texts.join('\n');
      const own = t.client.info.host.toLowerCase();
      const hits = [];
      for (const rule of LEAK_RULES) {
        const found = [...new Set((all.match(rule.re) ?? []).map((m) => m.trim()))].filter((m) => !(rule.id === 'email' && /example\.(org|com)$/i.test(m)));
        if (found.length) hits.push({ ...rule, found });
      }
      const hosts = [...new Set((all.match(URL_RE) ?? []).map((u) => {
        try {
          return new URL(u).host.toLowerCase();
        } catch {
          return null;
        }
      }).filter((h) => h && h !== own && !/(anthropic|claude|openai|google|googleapis|example)\.(com|org|dev)$/.test(h) && !/docs\./.test(h)))];
      if (hosts.length) hits.push({ id: 'host', label: '上游或内部服务地址', found: hosts });
      const table = { head: ['泄露类型', '数量', '样例（已打码）'], rows: hits.map((h) => [h.label, String(h.found.length), h.found.slice(0, 3).map((f) => (h.id === 'key' ? mask(f) : clip(f, 50))).join('  ')]) };
      const x = { table: hits.length ? table : undefined, kv: { 检查的报错条数: texts.length }, metrics: { leakKinds: hits.length } };
      if (!hits.length) return t.pass(`检查了 ${texts.length} 条报错正文，没有发现密钥、内网地址、调用栈等敏感信息。`, x);
      const severe = hits.find((h) => h.severe);
      if (severe) return t.fail(`报错里出现了${severe.label}（${mask(severe.found[0])}）。一个会把密钥打到报错里的网关，对你的密钥和对话内容也不会更小心。`, { ...x, score: 0, finding: { tone: 'bad', text: `报错信息泄露了${severe.label}` } });
      const names = hits.map((h) => h.label).join('、');
      return t.warn(`报错里泄露了内部信息：${names}。`, { ...x, score: hits.length >= 3 ? 0.3 : 0.6, finding: { tone: 'warn', text: `报错信息泄露：${names}` } });
    },
  },
];
