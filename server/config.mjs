// 运行配置：全部来自环境变量，路径在运行时计算（不写死任何绝对路径）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

const int = (v, d, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const flag = (v, d) => (v == null || v === '' ? d : v === '1' || v === 'true');

export const config = Object.freeze({
  root: ROOT,
  webDir: path.join(ROOT, 'web'),
  dataDir: path.resolve(env.RELAYLENS_DATA || path.join(ROOT, 'data')),
  // 只监听本机：对外由 nginx 反代。直接暴露到公网需要显式设 HOST=0.0.0.0
  host: env.HOST || '127.0.0.1',
  port: int(env.PORT, 3210, 1, 65535),
  // 只有在反向代理后面才能相信代理头：1 = 信任反代写入的 X-Real-IP；cloudflare = 还信任 CF-Connecting-IP
  // （后者只在源站只接受 Cloudflare 回源时才安全，见 server/web/http.mjs）
  trustProxy: String(env.TRUST_PROXY ?? '').toLowerCase() === 'cloudflare' ? 'cloudflare' : flag(env.TRUST_PROXY, false) ? 'proxy' : false,
  siteName: env.SITE_NAME || '星辰模型检测',
  // 导出报告页脚里指回检测站的地址。留空 = 在反代后面时按访问时的域名和子路径自动推断
  publicUrl: /^https?:\/\/[^\s"'<>]+$/i.test(env.PUBLIC_URL || '') ? env.PUBLIC_URL.replace(/\/+$/, '') : '',
  maxRunning: int(env.MAX_RUNNING, 3, 1, 16),
  maxQueued: int(env.MAX_QUEUED, 12, 0, 200),
  perIpActive: int(env.PER_IP_ACTIVE, 2, 1, 50),
  jobsPerHour: int(env.JOBS_PER_HOUR, 10, 1, 10000),
  reportTtlDays: int(env.REPORT_TTL_DAYS, 30, 1, 3650),
  maxReports: int(env.MAX_REPORTS, 1500, 10, 100000),
  // 允许检测内网地址（自用时打开；公开部署必须关闭，否则会被当成内网扫描器）
  allowPrivate: flag(env.ALLOW_PRIVATE, false),
  // 全站报告（公开列表，不含接口地址）。设为 0 则关闭，所有报告只对拿到链接的人可见
  publicFeed: flag(env.PUBLIC_FEED, true),
  // 演示检测（对内置的模拟中转站跑一遍）：页面上已经没有入口，只留给开发和回归测试用
  demo: flag(env.DEMO, false),
  // 页面顶部的"官方 API 状态"：服务器每 5 分钟向三家官方状态页各查一次。设为 0 则不查、不显示
  officialStatus: flag(env.OFFICIAL_STATUS, true),
});
