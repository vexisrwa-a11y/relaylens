// 全站报告（公开列表）的规则：哪些报告能公开、公开列表里的一行长什么样，以及管理口令。
//
// 公开列表里只有模型、得分、结论、实测消耗和时间 —— 不出现任何接口地址或域名。
// 被测的是哪个中转站，只有发起检测的浏览器自己看得到（见 redact.mjs）。
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { selectProbes } from './engine/runner.mjs';

// 模型厂商和大云厂商自己的接口。对照组填的是它们时，报告里照常显示（那是公开的官方地址，不涉及任何中转站）
const OFFICIAL_RE = /(^|\.)(anthropic\.com|openai\.com|googleapis\.com|deepseek\.com|amazonaws\.com|azure\.com|x\.ai|mistral\.ai|moonshot\.cn|aliyuncs\.com|bigmodel\.cn|volces\.com|baidubce\.com)$/;

/** 主机名是不是官方接口（不看端口、不分大小写）。 */
export const isOfficialHost = (host) => OFFICIAL_RE.test(String(host ?? '').trim().toLowerCase().replace(/:\d{1,5}$/, ''));

/** 这次检测是不是只挑了一部分维度（"高级选项"里取消了某些维度）：这样的总分和别人的没法比。 */
export function isPartial(report) {
  const have = new Set((report.probes ?? []).map((p) => p.group));
  return selectProbes(report.suite).some((d) => !have.has(d.group));
}

/**
 * 一份检测报告能不能出现在全站报告里；不能的话给出原因。
 * 公开列表和别人打开的报告都不带接口地址，所以不再按地址的样子（IP、内网名字、路径里的令牌）拦。
 */
export function publishBlock(report) {
  if (report.demo) return '演示报告不能公开。';
  if (report.status !== 'done') return '没有跑完的检测不能公开。';
  if (report.suite === 'draw') return '绘图对比没有总分，不出现在全站报告里。';
  if (isPartial(report)) return '这次检测只选了一部分维度，总分和别的检测没法比较，不出现在全站报告里。';
  return null;
}

/** 公开列表里的一行：没有接口地址、域名和所有者信息。 */
export function publicRow(s) {
  return {
    id: s.id,
    createdAt: s.createdAt,
    model: s.model,
    protocolLabel: s.protocolLabel,
    suite: s.suite,
    level: s.level,
    label: s.label,
    tone: s.tone,
    total: s.total,
    grade: s.grade,
    coverage: s.coverage,
    control: Boolean(s.control),
    channel: s.channel ?? null,
    tokens: typeof s.tokens === 'number' ? s.tokens : null,
  };
}

// ── 管理口令 ─────────────────────────────────────────────────────────────────

/** 读出（没有就生成）管理口令。文件只有运行检测站的账号能读；口令从不进日志。 */
export function loadAdminKey(dataDir) {
  const file = path.join(dataDir, 'admin.key');
  if (existsSync(file)) {
    const key = readFileSync(file, 'utf8').trim();
    if (key.length >= 24) return key;
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString('base64url');
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  chmodSync(file, 0o600); // 文件原来就在（口令太短被换掉）时，上面的 mode 不生效
  return key;
}

const digest = (s) => createHash('sha256').update(String(s)).digest();
export const adminTokenOk = (token, key) => typeof token === 'string' && token.length > 0 && timingSafeEqual(digest(token), digest(key));
