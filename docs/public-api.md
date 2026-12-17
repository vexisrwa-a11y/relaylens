# 公共检测 API（v1）

给脚本与编程 Agent 用的异步检测接口：提交一次检测 → 轮询到结束 → 读取结论；另有单问单答与证书验真。
结果保留 30 天（重启不丢），**不进入全站报告**；接口文档页是 `#/api`（`/docs` 会 301 到 `./#/api`）。

- 机器可读规范：`GET /api/v1/openapi.json`（OpenAPI 3.1.0）
- 服务信息：`GET /api/v1`
- 源码：`server/api-v1.mjs`（接口）、`server/cert.mjs`（证书编号 / 验真链接）、`web/assets/page-api.mjs`（文档页）、`web/assets/page-misc.mjs`（`#/verify` 自动核验）

## 频率与限制

| 操作 | 限制 | 说明 |
| --- | --- | --- |
| `POST /api/v1/audits` | 每 IP 每 60 秒 1 次 | 只有创建计数；轮询、验真、OpenAPI 不计数。被并发上限或队列满挡回去的提交不消耗这 60 秒配额 |
| `POST /api/ask` | 每 IP 每分钟 10 次 | 参数校验通过后才计一次 |
| 队列 / 并发 | 排队满返回 503；同 IP 同时进行的检测超过 `PER_IP_ACTIVE` 返回 429 | 响应头 `Retry-After` 是建议等待的秒数 |
| 通用保护 | `/api/*` 每 IP 每分钟 600 次 | 轮询远低于这个量 |

## 1. 服务信息 `GET /api/v1`

返回 `{ name, version, engine, rate_limit, ask_rate_limit, sections, presets, docs, openapi, retention, public_feed, history, source, ... }`。
`version` 固定 `v1`，`retention` 固定 `30d`，`source` 固定 `api`。

## 2. 创建检测 `POST /api/v1/audits`

请求体（`application/json`，上限 64 KB）：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `base_url` | string | 是 | 上游网关地址（http/https）；末尾可以有 `/v1`，也可以没有。公开部署下内网 / 本机 / 元数据地址会被拦截 |
| `api_key` | string | 是 | 上游密钥；只放请求体里，不落盘、不进日志、错误信息不回显 |
| `model` | string | 是 | 模型名 |
| `protocol` | string | 否 | `auto`（默认）/ `anthropic` / `openai-chat` / `openai-responses` / `gemini`；也接受 `chat`、`openai`、`responses` |
| `timeout` | integer | 否 | 单请求超时（秒），10–600，默认 180 |
| `preset` | string | 否 | `fast` → `quick`、`standard` → `standard`、`deep` → `deep`；不传为 `standard` |
| `sections` | string \| array | 否 | 省略或 `"all"` = 全量检测（全部维度）；数组 = 板块 / 现有维度 id |
| `claude_deep` / `force_cache` / `conversation` | boolean | 否 | 兼容字段；当前接受但无额外效果（缓存检测已含在 `billing` 维度） |

### sections 映射

| 板块 id | 现有维度 | 说明 | 适用模型 |
| --- | --- | --- | --- |
| `fingerprint` | `identity` | 模型指纹、身份自述、一致性 | 全部 |
| `injection` | `billing` | 隐藏提示词注入 | 全部 |
| `cache` | `billing` | 缓存读写 / 计费 | 全部 |
| `tools` | `capability` | 工具调用透传 | 全部 |
| `web` | `capability` | 联网 / 原生工具 | 全部 |
| `knowledge` | `identity` | 知识截止日期 | 全部 |
| `token_inflation` | `billing` | token 计量膨胀 | 全部 |
| `thinking` | `capability` | 思维链回传 / 签名 / 协议严格性 | 仅 Claude |
| `deepseek_official` | `connect` | DeepSeek 原厂鉴定 | 仅 DeepSeek |
| `kimi_kvv` | `connect` | Kimi KVV 校验 | 仅 Kimi / Moonshot |
| `gpt_official` | `connect` | GPT 官方协议校验 | 仅 GPT / o1 / o3 / o4 / codex |
| `iq` | `identity` | 推理题 | 全部 |
| `vision` | `vision` | 图片识别 / 图片计费 | 全部 |

也接受现有维度 id：`identity`、`billing`、`vision`、`animation`、`capability`、`stream`、`connect`、`stability`、`security`。
不认识的取值返回 400。

- **省略 `sections` 或传 `"all"`**：跑全部维度（包含渠道判定、稳定性等没有单独列为板块的维度）；只适用于特定厂商的专项按模型过滤后列在 `skipped` 里。
- **显式传数组**：只跑映射到的维度；`skipped` 里的专项不参与本次检测。
- 同时传 `preset` 与 `sections`：`preset` 决定套餐档位，`sections` 决定跑哪些维度。

### 202 响应

```json
{
  "id": "b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "report_id": "b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "status": "queued",
  "sections": ["fingerprint", "injection", "thinking"],
  "skipped": [{ "id": "deepseek_official", "reason": "DeepSeek 原厂鉴定只适用于 deepseek- 前缀模型，已跳过" }],
  "poll_url": "/api/v1/audits/b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "report_url": "/#/r/b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "expires_at": 1800072486
}
```

- `status` 是已接受时的初始状态 `queued`；任务可能已经立刻开始跑，轮询时以 `GET` 返回的 `status` 为准（`queued` / `running` → `done` / `failed` / `cancelled`）。
- `expires_at` 是 Unix 秒（30 天后）；`report_url` 是站内相对地址（`/#/r/<id>`）。
- 错误：`400` 参数不合法、`413` 请求体太大、`415` 非 JSON、`429` 频率或并发超限、`503` 队列满。

## 3. 查询检测 `GET /api/v1/audits/:id`

- 支持内存中的 API 任务和已落盘报告（重启或内存任务被清理后仍可查）。
- 非公共 API 来源（网页端提交）的编号返回 `404`；不存在 / 已清理 `404`；超过 30 天 `410`。
- 轮询不消耗创建配额。

完成后的响应（节选）：

```json
{
  "id": "b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "report_id": "b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "report_url": "/#/r/b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "status": "done",
  "model": "claude-opus-5-5",
  "created_at": "2026-12-17T04:00:00.000Z",
  "expires_at": 1800072486,
  "cert": {
    "cert_no": "XC-20261217-B6C1D0E2",
    "issued_at": "2026-12-17T04:00:00.000Z",
    "verify_url": "https://www.bctm.cc/#/verify?id=b6c1d0e29f4a4780a1b2c3d4e5f60718&sig=<seal.mac>",
    "sig": "<seal.mac>",
    "issuer": "星辰模型检测"
  },
  "verdict": {
    "score": 96, "total": 100, "level": "trusted", "label": "未发现异常",
    "headline": "各项检测均未发现掺水或篡改的迹象", "grade": "A", "coverage": 100,
    "channel": { "kind": "claude", "key": "apikey", "label": "官方 API Key", "short": "官方 Key", "tone": "ok", "confidence": "high" }
  },
  "report": { "id": "…", "redacted": true, "target": { "host": "", "model": "claude-opus-5-5" } },
  "probes": [{ "id": "fingerprint", "name": "模型指纹归因", "status": "pass", "ms": 3120 }],
  "error": null
}
```

- `verdict`：`score` 是实得总分，`total` 固定 100；未完成时为 `null`。`channel` 是渠道判定结论（可能为 `null`）。
- `report`：隐藏了接口地址 / 域名 / IP 的报告副本（`redacted: true`），结论、分数与封印不变；未完成时为 `null`。公共 API 没有所有者令牌，所以永远是副本。
- `probes`：各检测项进度（`id` / `name` / `status` / `ms`）。
- 失败的报告（`status: "failed"`）也有 `verdict` 与 `report`，`error` 给出原因；不签发证书（`cert: null`）。

## 4. 单问单答 `POST /api/ask`

直接向被测网关发一条消息并返回回答，复用站点的内网防护、协议自动探测与上游客户端。
**不落盘、不进报告、不记日志**；上游失败返回 `502`（响应体 `ok: false` 并带 `error`）。

请求：`{ base_url, api_key, model, prompt, protocol?, max_tokens?, system?, effort? }`
- `prompt` 最长 16000 字符（允许换行）；`max_tokens` 1–2048，默认 1024；`effort` 取 `low` / `medium` / `high` / `max`（开启思考输出）。

响应：`{ ok, answer, thinking, usage, model, ms, protocol, error? }`，其中 `usage = { input, output, total, cacheRead, cacheWrite, reasoning }`。
`400` 参数不合法、`429` 频率超限、`502` 上游失败。

## 5. 证书验真 `GET /api/verify/:id`（或 `GET /api/verify?id=…&sig=…`）

校验服务端保存的报告封印（HMAC-SHA256），可带 `sig` 核对证书签章（= 报告 `seal.mac`）。
也支持带 `sig` 的证书链接 `#/verify?id=<id>&sig=<mac>`（验真中心自动调用本接口，不用上传文件）。

```json
{
  "valid": true,
  "reason": "封印有效：报告的结论、分数和各项状态自出具以来没有被改动",
  "id": "b6c1d0e29f4a4780a1b2c3d4e5f60718",
  "cert_no": "XC-20261217-B6C1D0E2",
  "sig": "<seal.mac>",
  "summary": { "model": "claude-opus-5-5", "score": 96, "label": "未发现异常", "createdAt": "2026-12-17T04:00:00.000Z" },
  "sig_matches": true
}
```

- 不传 `sig` 时 `sig_matches: null`；传了但对不上 → `valid: false`、`sig_matches: false`。
- `200` 校验完成（看 `valid` / `reason`）、`400` ID 无效、`404` 报告不存在或已清理、`409` 检测未完成未签发证书、`410` 超过 30 天。
- 网页端报告同样可以验真；`POST /api/verify`（上传报告 JSON）与 `#/verify` 页面的上传流程保持不变。

## 6. 报告与证书 `GET /api/reports/:id`

原有响应（`report` / `owner` / `public` / `locked` / `expiresAt`）新增 `cert`：

```json
{
  "cert_no": "XC-20261217-B6C1D0E2",
  "issued_at": "2026-12-17T04:00:00.000Z",
  "verify_url": "https://www.bctm.cc/#/verify?id=b6c1d0e29f4a4780a1b2c3d4e5f60718&sig=<seal.mac>",
  "sig": "<seal.mac>",
  "issuer": "星辰模型检测"
}
```

- `cert_no`：`XC-YYYYMMDD(UTC+8)-<id 前 8 位大写>`，日期用报告的 `createdAt` 按北京时间算。
- `issuer`：站点名（`SITE_NAME`）。
- `verify_url`：站点根 + `/#/verify?id=<id>&sig=<mac>`。站点根优先用 `PUBLIC_URL`，其次受信反代按请求头推断；都没有时退化成站内相对地址 `/#/verify?...`（不信任访客可伪造的 Host）。
- 只有 `status === 'done'` 且报告带封印时才签发；失败的报告 `cert` 为 `null`。
- 报告页导出的鉴定证书 PNG 与二维码使用同一个验真链接。

## 隐私与实现说明

- **密钥**：创建检测的密钥只存在于服务端内存的任务对象里，任务结束立即清除；不写盘、不进日志、不进报告。单问单答只在一次请求内使用。错误信息不回显密钥；日志只记方法、路径、状态码。
- **来源与保留**：公共 API 任务 `source: 'api'`，落盘时写入 `meta.source = 'api'`，固定保留 30 天（即使站点 `REPORT_TTL_DAYS` 不同），强制 `public: false`；全站报告列表与公开接口会过滤掉 `source='api'` 的报告。
- **内网防护**：公开部署（`ALLOW_PRIVATE=0`）下 `base_url` 指向内网 / 本机 / 云元数据地址返回 400；只在自用部署时可用 `ALLOW_PRIVATE=1` 打开。
- **实现位置**：`server/cert.mjs`、`server/api-v1.mjs`、`server/app.mjs`、`server/jobs.mjs`、`server/store.mjs`；前端 `web/assets/page-api.mjs`、`web/assets/page-misc.mjs`、`web/assets/app.mjs`、`web/assets/pages.css`。
- **测试**：`node --test test/public-api.test.mjs`（临时数据目录 + 本地 mock 中继，不访问公网）。
