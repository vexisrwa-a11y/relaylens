#!/usr/bin/env node
// 启动检测站。配置见 server/config.mjs（全部通过环境变量）。
import { config } from './config.mjs';
import { createApp } from './app.mjs';

const app = createApp(config);

app.server.on('error', (e) => {
  console.error(`[main] 无法监听 ${config.host}:${config.port}：${e.message}`);
  process.exit(1);
});

app.server.listen(config.port, config.host, () => {
  console.log(`[main] ${config.siteName} 已启动：http://${config.host}:${config.port}/`);
  console.log(`[main] 数据目录 ${config.dataDir}；信任代理头=${config.trustProxy}；允许内网目标=${config.allowPrivate}；演示=${config.demo}；公开列表=${config.publicFeed}`);
  if (config.allowPrivate && config.host !== '127.0.0.1') console.warn('[main] 警告：ALLOW_PRIVATE=1 且对外监听，访客可以借检测站访问你的内网。');
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[main] 收到 ${signal}，正在停止…`);
  const force = setTimeout(() => process.exit(1), 8000);
  force.unref();
  await app.close().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('[main] 未处理的 Promise 拒绝：', e));
