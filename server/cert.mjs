// 鉴定证书的编号与验真链接：纯函数，服务端接口和测试共用。
//
// 证书编号规则：`XC-YYYYMMDD(UTC+8)-<报告 id 前 8 位大写>`。日期按北京时间算，和检测次数
// 的"今天"一致；用报告的 createdAt，所以重启、重复查询都得到同一个编号。
// 证书的 sig 直接用报告的封印（seal.mac，HMAC-SHA256）：报告 JSON 的篡改校验和证书验真
// 是同一套密钥、同一份结论，不另造一套签名。

export const CERT_PREFIX = 'XC';

/** 北京时间（UTC+8）的日期，YYYYMMDD。createdAt 解析不了时退回当前时间。 */
export function certDateOf(createdAt) {
  const ms = Date.parse(createdAt);
  const t = Number.isFinite(ms) ? ms : Date.now();
  return new Date(t + 8 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, '');
}

/** 证书编号：XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>。 */
export function certNoOf(id, createdAt) {
  return `${CERT_PREFIX}-${certDateOf(createdAt)}-${String(id ?? '').slice(0, 8).toUpperCase()}`;
}

/**
 * 站点根地址（不带结尾斜杠）。配置了 PUBLIC_URL 就用它；否则用受信反代按请求头推断出来的地址；
 * 两者都没有时返回空串 —— 验真链接退化成站内相对地址 `/#/verify?...`，不信任访客可伪造的 Host。
 * 只接受 http(s) 地址，拼不出别的协议。
 */
export function siteRootOf({ publicUrl = '', inferred = '' } = {}) {
  const raw = String(publicUrl || inferred || '')
    .trim()
    .replace(/\/+$/, '');
  return /^https?:\/\/[^\s"'<>]+$/i.test(raw) ? raw : '';
}

/**
 * 生成证书元数据。
 * @param {{id: string, createdAt: string, sig: string, siteRoot?: string, siteName: string}} o
 * @returns {{cert_no: string, issued_at: string, verify_url: string, sig: string, issuer: string}}
 */
export function buildCert({ id, createdAt, sig, siteRoot = '', siteName }) {
  const mac = String(sig ?? '');
  const issued = typeof createdAt === 'string' && createdAt ? createdAt : new Date(createdAt ?? Date.now()).toISOString();
  // 站点根只接受 http(s) 地址：调用方传了别的（或带引号 / 空白）就退回站内相对地址
  const root = /^https?:\/\/[^\s"'<>]+$/i.test(String(siteRoot ?? '').trim()) ? String(siteRoot).trim().replace(/\/+$/, '') : '';
  return {
    cert_no: certNoOf(id, issued),
    issued_at: issued,
    // 验真中心是前端路由 #/verify?id=…&sig=…；二维码 / 链接扫开就是这一页
    verify_url: `${root}/#/verify?id=${encodeURIComponent(id)}&sig=${encodeURIComponent(mac)}`,
    sig: mac,
    issuer: siteName,
  };
}
