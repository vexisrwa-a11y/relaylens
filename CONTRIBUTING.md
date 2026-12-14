# 贡献指南

欢迎提 Issue 和 PR。

## 提 Issue

- **Bug**：带上 `GET /healthz` 的输出（版本、队列、存储）、复现步骤、期望与实际。
- **误报 / 漏报**：请附上报告编号，并说明是哪一项检测、模型是什么、对方是哪种中转。**不要**贴被测方的密钥。
- **新检测项**：说明它要回答什么问题、能拿到什么证据、在 23 种模拟角色里哪几种能被它抓住。

安全问题不要开公开 Issue，见 [SECURITY.md](SECURITY.md)。

## 本地开发

没有依赖要装，Node.js ≥ 22 即可。

```bash
node server/main.mjs                 # http://127.0.0.1:3210/
npm test                             # 全量回归，不访问外网
node mock/mock-relay.mjs             # 单独起模拟中转站
```

改完 `web/assets` 下的文件要重启服务 —— 前端资源的内容指纹在启动时算一次。

## 加一个检测项

1. 在 `server/probes/` 下对应维度的文件里写探测函数，返回证据而不是布尔值。
2. 在 `server/probes/index.mjs` 注册，并挂到 `server/engine/defs.mjs` 的维度里。
3. 在 `mock/mock-relay.mjs` 加一个能骗过/骗不过它的角色。
4. 在 `test/` 里加断言：诚实站必须通过，对应角色必须被抓住。
5. 如果它会改变评分，把 `SCORING_VERSION` 往上改一格 —— 旧报告不重算。

## 提交前

```bash
npm test                             # 必须全绿
node scripts/persona-matrix.mjs      # 看新角色有没有被漏掉
```

**不要提交**：`data/`、`deploy/relay-lens.env`、任何密钥、日志、`node_modules/`。

## 代码风格

- 原生 ES 模块，不引入运行时依赖（零依赖是这个项目的硬约束）。
- 注释写「为什么」，不写「是什么」。
- 面向用户的中文文案直接写在代码里，不额外做 i18n 层。
- 错误用 `Problem`（`server/web/http.mjs`）抛，带上状态码和给人看的中文消息。

## 许可证

提交 PR 即表示你同意以 MIT 授权你的贡献。移植自其他项目的算法请在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 里补一行。
