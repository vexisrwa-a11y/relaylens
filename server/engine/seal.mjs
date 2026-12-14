// 报告封印：用本站的密钥对报告的核心结论做 HMAC-SHA256。
// 用途是防止报告截图/导出文件被人改分后冒充本站结果 —— 拿报告 JSON 到本站的校验接口即可验真。
// 它只证明"这份结论出自这台检测站且未被改动"，不证明被测网关在别的时间也是这个表现。
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

let cached = null;

export function loadSecret(dataDir) {
  if (cached?.dir === dataDir) return cached.key;
  const file = path.join(dataDir, 'seal.key');
  let key;
  if (existsSync(file)) {
    key = Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
  } else {
    mkdirSync(dataDir, { recursive: true });
    key = randomBytes(32);
    writeFileSync(file, key.toString('hex'), { mode: 0o600 });
  }
  cached = { dir: dataDir, key };
  return key;
}

/** 参与封印的字段：结论、分数、每个探针的状态。证据原文不参与（体积大，且不影响结论）。 */
function canonical(report) {
  return JSON.stringify({
    id: report.id,
    version: report.version,
    scoringVersion: report.scoringVersion,
    createdAt: report.createdAt,
    suite: report.suite,
    host: report.target?.host ?? null,
    model: report.target?.model ?? null,
    protocol: report.target?.protocol ?? null,
    control: report.control?.host ?? null,
    status: report.status,
    verdict: report.verdict?.level ?? null,
    total: report.score?.total ?? null,
    raw: report.score?.raw ?? null,
    coverage: report.score?.coverage ?? null,
    dimensions: (report.dimensions ?? []).map((d) => [d.id, d.score]),
    probes: (report.probes ?? []).map((p) => [p.id, p.status, p.score ?? null, Boolean(p.excused)]),
    findings: (report.findings ?? []).map((f) => [f.tone, f.text]),
  });
}

export function sealReport(report, key) {
  const mac = createHmac('sha256', key).update(canonical(report)).digest('hex');
  return { alg: 'HMAC-SHA256', keyId: createHash('sha256').update(key).digest('hex').slice(0, 12), mac };
}

export function verifySeal(report, key) {
  if (!report?.seal?.mac) return { valid: false, reason: '报告里没有封印' };
  const expect = createHmac('sha256', key).update(canonical(report)).digest();
  let given;
  try {
    given = Buffer.from(String(report.seal.mac), 'hex');
  } catch {
    return { valid: false, reason: '封印格式不正确' };
  }
  if (given.length !== expect.length || !timingSafeEqual(given, expect)) return { valid: false, reason: '封印与报告内容不符：报告被修改过，或不是本站出具的' };
  return { valid: true, reason: '封印有效：报告的结论、分数和各项状态自出具以来没有被改动' };
}
