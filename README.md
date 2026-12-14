<p align="center">
  <strong>星辰模型检测 · RelayLens</strong><br>
  <sub>九维度 60 项 · 带证据链的 LLM 中转站审计站 · 零依赖 Node.js 自托管</sub>
</p>

<p align="center">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-65a30d">
  <img alt="node" src="https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=node.js&logoColor=fff">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-blue">
  <img alt="probes" src="https://img.shields.io/badge/probes-60-orange">
  <img alt="dims" src="https://img.shields.io/badge/dimensions-9-8b5cf6">
</p>

# 星辰模型检测（RelayLens） · 模型检测站

> Self-hosted audit station for LLM gateways and API resellers. Fill in the relay URL, an API key and a model name; get a 60-probe report with evidence — whether the claimed model is actually served, which upstream channel it really is, whether billing is padded, and whether images and animations are genuinely seen.

一个可自托管的 **LLM API 中转站检测站**。填入中转站地址、密钥和型号，从九个维度跑 60 项检测，出一份带证据的报告：模型有没有被换、上游走的是什么渠道、计费有没有掺水、图片和动图是不是真的被看到了、参数有没有被吞。检测者可以把结果公开到**全站报告**（只有模型、得分和结论，不显示被测的接口地址），也可以把报告链接分享出去、下载成 HTML / Markdown / JSON。

- **零依赖**：只需要 Node.js ≥ 22，没有 `npm install` 这一步。
- **四种协议**：Anthropic Messages、OpenAI Chat Completions、OpenAI Responses、Gemini generateContent，可自动探测。
- **自带模拟中转站**：23 种「掺水」角色加一个诚实站，是本项目回归测试的靶子（`DEMO=1` 时也能从接口发起演示检测，页面上没有入口）。
- **单文件服务**：一个 Node 进程同时托管页面、API 和检测引擎，报告存本地目录，不需要数据库。

示例部署：<https://www.bctm.cc>（不依赖该站点即可自托管）

## 能查什么

### 九个维度 · 60 项

| 维度 | 权重 | 项数 | 看什么 |
|---|---:|---:|---|
| 模型真实性 | 24 | 6 | 返回的型号、身份自述、数字指纹归因（75 个模型的基线）、推理表现（十个领域的现场出题）、知识截止时间、多次请求是否同一个模型（混合路由） |
| 计费与注入 | 16 | 7 | 隐藏提示词的大小和内容、token 计量核对、用量字段、count_tokens 一致性、缓存计费、隐藏前缀搜索 |
| 图片识别 | 14 | 8 | 文字读取、图形理解（防 OCR 替身）、格式矩阵（JPEG / GIF / WebP）、分辨率保真（防偷偷压缩）、多图与顺序、图表读数、色点图、图片计费指纹 |
| 参数与能力透传 | 14 | 16 | system、多轮、max_tokens、stop、长输出、Unicode、工具调用（含流式）、结构化输出、PDF 输入、思维链与签名验真、协议严格性、长上下文、联网工具、effort 档位 |
| 流式质量 | 8 | 3 | SSE 事件序列是否合规、是不是「全部生成完再一次性吐出」的假流式、流式与非流式结果是否一致 |
| 动图识别 | 6 | 5 | GIF / APNG / 动态 WebP 是只看了第一帧、逐帧都看、还是根本没看；帧间运动理解；长动图抽帧上限 |
| 连通与协议 | 6 | 8 | 协议探测与支持矩阵、模型列表、响应结构、响应头取证、报错形态、Claude 渠道判定、DeepSeek 官方 Key 判定 |
| 稳定性与性能 | 6 | 3 | 请求成功率、时延与吞吐、并发突发 |
| 安全与隐私 | 6 | 4 | 传输加密、回复篡改与夹带（广告）、响应回放、报错信息泄露 |

图片和动图都是检测时现场生成的（内置 PNG / APNG / JPEG / GIF / WebP / PDF 编码器），每次的文字、颜色、位置都随机，背不了答案；报告里会附上发出去的原图和模型的回答。

### 套餐

| 套餐 | 检测项 | 请求数 | 输入 token | 输出 token | 用时 |
|---|---:|---:|---:|---:|---|
| 快速体检 | 23 | 约 29 | 约 5.1k | 约 1.3k | 1 分钟左右 |
| 标准检测 | 55 | 约 114 | 约 48k | 约 41k | 4～8 分钟 |
| 深度审计 | 60 | 约 130 | 约 120k | 约 46k | 8～15 分钟 |

token 是按官方计价口径估的，消耗的是**被测密钥**的额度；中转站自己加了隐藏提示词的话会更多（这正是要查的东西）。

### 评分

每个维度是加权平均，总分是九个维度的加权平均，然后按证据封顶：有 1 条确凿证据最高 59 分，2 条以上最高 39 分；没有确凿证据时按疑点数量封顶在 94 / 87 / 77 / 64。没能完成的检测项只降低「覆盖率」，不扣分。填了官方对照组时，官方接口同样没通过的项目会被豁免（说明是模型本身的行为，不是中转站的问题）。

### 渠道判定

只看网关透出来的特征，给出「最像哪一种渠道」和把握程度，每一条依据都列在报告里（它给哪种渠道加了或减了多少分）。

- **Claude**：官方 API Key、Claude Code 订阅号池（ccmax）、AWS Bedrock、Google Vertex、IDE 逆向（Kiro 之类）、协议转换。依据包括响应 ID 与工具调用 ID 的格式、限流响应头的家族、模型上下文里有没有 Claude Code / IDE 的身份设定（「0 注入」）、你写的 system 有没有原样送达（「system 透传」）、思考块的签名能不能通过上游验签（「现签」）、每个请求固定多出来的 token。
- **DeepSeek**：官方 API Key，还是第三方托管 / 自部署的权重。依据包括用量里官方特有的缓存字段、缓存能不能命中、响应 ID 与 `system_fingerprint`、思考过程是拆在 `reasoning_content` 里还是混在正文里。

渠道是**推断**不是上游的声明：网关可以抹掉其中任何一项，所以结论要和「把握」、依据一起看。ccmax 之类的渠道本身不等于掺水（模型是真的），但它决定了限流方式和稳定性，所以单独标出来，不直接扣到「高风险」。

### 推理表现

十个领域各一道题（逻辑推断、调度优化、数论、遗传概率、状态搜索、序列优化、抽屉原理、约束优化、方案搜索、组合博弈），数字和条件都是检测时现场随机生成的，标准答案由程序算出且唯一。答对得满分、答错 0 分；请求失败或只有思考没有正文的题标成「请求失败」，不计入。报告里逐题列出得分。小模型冒充旗舰模型时，这一项的得分会明显偏低。

### 绘图对比（实验项）

不属于九个维度，也不进任何套餐，在「绘图对比」栏目里单独运行（两项：静态插画、循环动画）。

- **出题**：动物 × 交通工具 × 场景随机组合，外加一个 6 位校验码，要求写在画面右下角。画里没有本次的校验码，说明拿到的可能是旧回答。
- **量化**：精细度 = 图形数量 + 路径细节 × 0.2 + 用色数量 × 1.5 + 渐变与滤镜 × 3 + 动画数量 × 4；「相对官方的比例」= 中转站 ÷ 官方同题画作。
- **判定**：没有官方对照时只展示、不判定；有官方对照时，精细度不到官方的 40% 记为「存疑」。模型作画有随机性，所以单凭画作最多只到「存在疑点」；只有请求流水里出现确凿证据（长回答瞬间返回、有回答却不计 token 等）才会是「高风险」。
- **展示**：模型给出的 SVG 先清洗（去掉脚本、事件、外部引用），并且只以 `<img>` 的形式显示 —— 浏览器在图片模式下不执行脚本、不加载外部资源。

带官方对照的常规检测报告里也有两张「相对官方的比例」图：用量与速度（输入 / 输出 token、耗时、首字时延）和各维度得分。

## 架构

```text
Browser / CLI / Agent
        │
        ▼
Node.js HTTP server ── 本地目录 (reports · index · counts · admin.key · seal.key)
        │
        ├── web/assets           原生 ES 模块前端，无构建步骤
        ├── /api/*               检测任务、报告、全站报告、官方状态
        ├── server/engine        编排 · 评分 · 对照组 · 反作弊 · 封印
        ├── server/probes        60 个检测项，按维度分文件
        ├── server/upstream      四种协议适配 · SSE 解析 · 带内网防护的 HTTP 客户端
        └── 被测中转站            Anthropic / OpenAI / Responses / Gemini
```

- 单个 Node 进程同时托管静态页面和接口，报告落本地目录，不依赖外部数据库。
- 密钥只在当前任务对象里，任务结束即清；不写报告、不写日志、不写分享链接。
- 任务 ID 即分享 ID；公开报告只读，取消需要创建时发给浏览器的所有令牌。
- 报告默认保留 30 天（`REPORT_TTL_DAYS`），份数上限 1500（`MAX_REPORTS`）。

## 快速开始

要求：Node.js ≥ 22。没有依赖要装。

### 直接运行

```bash
node server/main.mjs            # http://127.0.0.1:3210/
```

改端口：`PORT=8080 node server/main.mjs`。

### 装成服务（不需要 root）

```bash
bash deploy/service.sh install      # 装成 systemd 用户服务，监听 127.0.0.1:3210
bash deploy/service.sh status       # 状态 + 健康检查
bash deploy/service.sh logs -f      # 跟日志
bash deploy/service.sh restart      # 改完配置或更新代码后
bash deploy/service.sh uninstall    # 停掉并移除服务（不删 data/ 里的报告）
```

### Docker

```bash
docker build -t relaylens .
docker run -d --name relaylens -p 127.0.0.1:3210:3210 \
  -v "$PWD/data:/app/data" relaylens
```

### 命令行检测（不启动网站）

```bash
RELAY_KEY=sk-xxx node scripts/audit-cli.mjs --url https://relay.example/v1 --model claude-opus-5-5 --suite standard --verbose
node scripts/audit-cli.mjs --mock fake-vision --verbose      # 对内置的模拟中转站，不需要密钥
node scripts/audit-cli.mjs --mock downgrade --suite draw --control --art ./art   # 绘图对比，两边的画作写到 ./art
```

## 运行参数

配置在 `deploy/relay-lens.env`（首次 `service.sh install` 时由 `relay-lens.env.example` 生成），也可以直接用环境变量。

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3210` | 监听地址；生产环境保持回环，由 nginx 反代 |
| `TRUST_PROXY` | `0` | 在反代后面设 `1`（读反代写入的 `X-Real-IP`）；`cloudflare` 表示还直接采信 `CF-Connecting-IP` |
| `SITE_NAME` | `星辰模型检测` | 站点名称，出现在页面标题、页眉页脚和导出的报告里 |
| `PUBLIC_URL` | 空 | 站点的正式地址（`https://www.example.com`），用于 canonical、sitemap 和导出报告里的回链；留空则按访问时的域名和子路径推断 |
| `MAX_RUNNING` / `MAX_QUEUED` | `3` / `12` | 同时运行 / 排队的检测数 |
| `PER_IP_ACTIVE` / `JOBS_PER_HOUR` | `2` / `10` | 每个访客同时进行 / 每小时可发起的检测数 |
| `REPORT_TTL_DAYS` / `MAX_REPORTS` | `30` / `1500` | 报告保留天数 / 份数上限 |
| `PUBLIC_FEED` | `1` | 全站报告的总开关（连同侧边栏里「最近公开的检测」和检测表单上的「公开本次结果」）。设 `0` 后所有报告只对拿到链接的人可见；检测次数照常显示 |
| `DEMO` | `0` | 演示检测（对内置的模拟中转站跑）。只给开发和回归测试用，页面上没有入口 |
| `OFFICIAL_STATUS` | `1` | 页面上的「官方 API 状态」。有人访问时才向三家官方状态页各发一个请求（只带通用的 User-Agent），结果缓存 5 分钟；服务器不能访问外网或不想对外发请求时设 `0` |
| `ALLOW_PRIVATE` | `0` | 允许检测内网地址。公开部署必须是 `0` |
| `RELAYLENS_DATA` | `data/` | 报告、索引、封印密钥所在目录 |

`deploy/relay-lens.env` 已经在 `.gitignore` 里，数据目录 `data/` 同理 —— 两者都不要提交。

## 检测与数据边界

- **检测给出的是证据，不是对服务商身份或质量的担保。** 数字指纹在不同版本的同族模型之间分辨力有限。
- **渠道判定是启发式的推断**：依据的是网关透出来的 ID 格式、响应头、用量和模型的自述，网关可以抹掉或伪造其中任何一项；订阅号池的限流响应头和报错文案是按公开资料整理的。DeepSeek 的缓存命中是「尽力而为」，没命中不扣分。
- **推理题的分数线没有在真实模型上标定过**：旗舰模型也可能偶尔答错一两道，结论请结合数字指纹和身份自述一起看。
- **隐藏地址是按文字匹配的**：网关如果把自己的品牌名（不是域名）写进回复里，这段文字不会被换掉。
- 检测会真实消耗被测密钥的额度，深度审计约 10 万输入 token。
- 只应测试你拥有或已获授权的网关。模型名称和第三方数据归各自权利人所有。

## 公共 API

`GET /healthz` 返回版本、任务队列和报告存储的状态，不需要认证。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/meta` | 维度定义、套餐、检测项清单、当前负载 |
| `GET` | `/api/official-status` | 官方状态页摘要，缓存 60 秒（`OFFICIAL_STATUS=0` 时关闭） |
| `GET` | `/api/samples/draw` | 绘图对比的示例画作，带 ETag |
| `POST` | `/api/jobs` | 创建一次检测；请求里带被测地址、密钥、型号和套餐 |
| `GET` | `/api/jobs/:id` | 查进度与结果；带所有者令牌时可见被测地址 |
| `POST` | `/api/jobs/:id/cancel` | 取消；需要所有者令牌 |
| `GET` | `/api/reports/:id` | 读报告；无令牌时返回隐藏了地址的副本 |
| `GET` | `/api/reports/:id/export` | 导出 `format=html\|md\|json`；`redact=1` 导出隐藏地址的版本 |
| `GET` | `/api/reports/:id/art/:index` | 报告里模型画的那张 SVG（清洗后，`sandbox` CSP） |
| `POST` | `/api/reports/:id/publish` | 公开 / 撤回公开；需要所有者令牌 |
| `DELETE` | `/api/reports/:id` | 删除；需要所有者令牌 |
| `POST` | `/api/reports/lookup` | 批量查报告是否存在（按编号） |
| `GET` | `/api/public/reports` | 全站报告列表；分页、按结论筛选、按模型名搜索，不含地址 |
| `POST` | `/api/verify` | 验真：提交一份导出的报告，核对封印有没有被改过 |
| `POST` | `/api/models` | 用你给的地址和密钥拉一次模型列表（探测用） |
| `GET` | `/api/admin/overview` | 管理：查看公开中与被撤下的报告（需管理口令） |
| `POST` | `/api/admin/unpublish` | 管理：撤下 / 解除撤下一份报告（需管理口令） |

所有接口都按 IP 限流，超出返回 `429` 并带 `Retry-After`。命令行调用可以直接用 `scripts/audit-cli.mjs`，它把创建任务、轮询、导出三步包好了。

## 测试与构建

```bash
npm test                                     # 单元 + 23 种作弊角色回归 + 渠道判定 + 推理题 + 全站报告与隐藏地址 + 绘图对比 + 网站端到端 + 前端兼容性守卫（约 1～2 分钟，不访问外网）
node scripts/persona-matrix.mjs --suite deep # 每种角色各跑一遍，打印抓到了什么
node scripts/soak.mjs --runs 40              # 对诚实站反复跑，任何一次不是满分都算误报
bash deploy/test-sandbox.sh                  # nginx 绑定 / 撤销 / 故障回滚
```

`scripts/browser-check.mjs` 是可选的浏览器端到端检查（需要自备 playwright-core 和 Chromium，用法见文件开头）。只读的部分任何站点都能跑（包括线上，不留任何数据）：首页与外壳、外观（四种配色与明暗）、侧边栏的检测次数、检测表单、全站报告（列表、侧边栏和别人打开的报告里都没有接口地址）、按检测 ID 查看、分享与下载、旧的排行页地址、手机端的抽屉菜单（屏幕底部没有固定的栏）、平板宽度下的图标栏、各页面没有横向溢出。站点带 `DEMO=1` 启动时再走一遍报告流程：演示检测、分享与下载、渠道判定与推理表现、绘图对比（画作只以图片显示、循环动画确实在动），检查完把生成的报告全部删掉。

没有构建步骤：`web/` 下是原生 ES 模块，改完刷新即可。前端资源地址带内容指纹，改了 `web/assets` 里的文件要重启服务（指纹在启动时算一次）。

## 部署

```bash
bash deploy/service.sh install      # systemd 用户服务，127.0.0.1:3210
sudo python3 -I deploy/bind_domain.py host www.example.com    # 整个域名给检测站（推荐）
sudo python3 -I deploy/bind_domain.py path www.example.com /check   # 挂到现有站点的子路径
sudo python3 -I deploy/bind_domain.py undo                    # 撤销，配置逐字节还原
python3 -I deploy/bind_domain.py plan host www.example.com    # 只预览会改什么，不需要 root
```

脚本会先备份（`/var/backups/relaylens-nginx/`），`nginx -t` 通过才 reload；reload 之后访问验证不通过会自动恢复原样。

- **host** 把域名从原来那个 HTTPS `server` 块的 `server_name` 里摘出来，新建一个只服务它的 `server` 块，证书沿用原来的。`--relay-url` 是可选的：这个域名以前是中转站入口时，还在用旧地址调 `/v1`、`/v1beta` 的客户端会收到一条写明新地址的 JSON 报错。
- **path** 在原来的 `server` 块里加一行 `include`，把 `/check/` 反代到检测站。前端全部用相对地址，挂在任何子路径下都能用。注意这样检测站和原站点同源；检测站有严格的 CSP 和全量转义，但能分开还是分开好。

在 Cloudflare 后面时，nginx 只在对端确实是 Cloudflare 回源地址的情况下采信 `CF-Connecting-IP`，直连源站伪造这个头没有用（限流按真实 IP 算，IPv6 按 /64 归并）。改 nginx 之前可以先在沙箱里完整演练一遍（私有 nginx、高位端口、自签证书，不碰线上）：

```bash
bash deploy/test-sandbox.sh
bash deploy/test-sandbox.sh /etc/nginx/sites-available/你的站点 www.example.com example.com
```

生产至少要做：TLS、反代 Host 与真实 IP、`/api` 不进 SPA 兜底、入口限速、独立数据目录、不要把 `data/` 放进 Web 根目录。

## 安全与隐私

- **密钥不落盘**：只存在于运行中的任务对象里，任务一结束就清掉；不进报告、不进日志（访问日志只记方法、路径、状态码）。
- **防内网探测**：被测地址解析出的 IP 落在内网、回环、保留网段或本机任一网卡地址上就拒绝（`ALLOW_PRIVATE=1` 才能放开，公开部署不要开）。
- **报告即凭证**：报告编号是 96 位随机数，知道编号才能看；删除、公开、取消需要发起检测时浏览器拿到的所有者令牌。
- **接口地址只给检测者看**：报告、导出文件、检测进度和「我的报告」的查询，只有带着所有者令牌的请求才拿得到被测的地址；其余一律在服务端去掉，不靠前端隐藏。副本重新封印，拿去验真照样能通过。
- **公开可撤回**：检测表单上的「公开本次结果」可以取消，公开之后发起检测的浏览器可以随时撤回。公开列表不带地址和所有者信息。被管理员撤下的报告不能由所有者重新公开；来回切换公开状态每小时最多 30 次。
- **管理口令**：32 字节随机数，只存在数据目录的 `admin.key`（权限 600）里，不进日志；比较用常数时间，输错超过 10 次按 IP 限流一小时。
- **封印**：每份报告带 HMAC 签名，「验真」页面可以核对一份导出的报告有没有被改过分；给别人看的副本隐藏地址后重新封印。
- **页面**：CSP `default-src 'none'`，没有内联脚本和样式，没有第三方资源；网关和模型返回的内容一律转义后展示。
- **不许 CDN 改写**：页面、接口和导出的报告都带 `Cache-Control: no-transform`。站点挂在 Cloudflare 之类的 CDN 后面时，没有这个标记的 HTML 会被它改写——导出的报告是离线看的证据，一个字都不能被改。
- **前端资源的缓存**：页面引用样式和脚本时用带内容指纹的地址（`assets/v<指纹>/app.mjs`），这些地址允许浏览器和 CDN 长期缓存（`immutable`），页面本身每次都向服务器确认，所以部署之后访客马上拿到整套新文件。
- **模型画的图**：清洗后只当图片用（`<img>`），画作接口的响应另带 `sandbox` CSP；页面里不会出现模型写的任何标签。
- **对外请求**：除了被测地址（和你填的对照组），检测站只会访问三家官方状态页，请求里不带任何与本站或访客有关的信息，可用 `OFFICIAL_STATUS=0` 关掉。

发现安全问题请走 GitHub Security Advisories，不要开公开 Issue，详见 [SECURITY.md](SECURITY.md)。

## 目录

```
server/engine     检测引擎：编排、评分、对照组、反作弊、封印
server/probes     60 个检测项，按维度分文件；draw.mjs 是绘图对比的两个实验项
server/upstream   四种协议的适配、SSE 解析、带内网防护的 HTTP 客户端
server/media      图片 / 动图 / PDF 编码器（检测用的素材现场生成）
server/lib        数字指纹、思维链签名、渠道判定、推理题题库、SVG 清洗与量化等算法
server/report     Markdown 与独立 HTML 导出
server/site       服务端直出的页面：首页、专题页、404、robots.txt、sitemap.xml
server/*.mjs      网站服务：路由、任务队列、报告存储与检测次数、全站报告、给别人看的副本、限流、官方 API 状态、示例画作
web/              前端（原生 ES 模块，无构建步骤）
mock/             模拟中转站（23 种掺水角色 + 1 个诚实站）
deploy/           systemd 服务、nginx 绑定脚本、沙箱测试
scripts/          命令行检测、角色矩阵、浸泡测试、指纹库构建、浏览器检查
test/             单元、角色回归、全站报告、网站端到端
docs/             判定口径与部署说明
```

## 已知局限

- 所有判定目前只在内置的**模拟中转站**上验证过（它比真实网关理想化）。真实模型的回答有随机性，个别检测项在真实网关上可能需要调阈值；拿不准时请填官方对照组，让同一道题在官方接口上也跑一遍。
- 检测给出的是**证据**，不是对服务商身份或质量的担保。数字指纹在不同版本的同族模型之间分辨力有限。
- **渠道判定是启发式的推断**：依据的是网关透出来的 ID 格式、响应头、用量和模型的自述，网关可以抹掉或伪造其中任何一项；订阅号池的限流响应头和报错文案是按公开资料整理的，没有在真实的 ccmax 网关上逐项核对过。DeepSeek 的缓存命中是「尽力而为」，没命中不扣分。
- **推理题的分数线**没有在真实模型上标定过：旗舰模型也可能偶尔答错一两道，结论请结合数字指纹和身份自述一起看。
- **隐藏地址**是按文字匹配的：网关如果把自己的品牌名（不是域名）写进回复里，这段文字不会被换掉。
- 检测会真实消耗被测密钥的额度，深度审计约 10 万输入 token。
- 绘图对比的「精细度」只是把 SVG 里的元素数出来，不理解画得像不像；40% 的门槛同样只在模拟中转站上验证过。它是辅助信号：真实模型两次作画的精细度可以差出一倍，结论请以完整检测为准。

更细的判定口径见 [docs/detection-model.md](docs/detection-model.md)（评分、封顶、结论档位、渠道判定依据、数字指纹、反作弊），反代配置见 [docs/deploy/nginx.md](docs/deploy/nginx.md)。

## 数据与第三方说明

本项目自身的代码以 MIT 发布，见 [LICENSE](LICENSE)。移植或转换自其他项目的部分仍受各自上游许可证约束，`LICENSE` 不会改变这些内容的授权条件 —— 包括数字指纹算法（[kiss-kedaya/chanshui](https://github.com/kiss-kedaya/chanshui) 的 JavaScript 移植）等，逐项列在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

检测思路参考了开源项目 [chanshui（掺水）](https://github.com/kiss-kedaya/chanshui)，在它的基础上补了图片 / 动图、参数透传、协议严格性、思维链签名、反作弊等检测。

第三方模型名称、API 协议和官方状态页数据归各自权利人所有。

## 页面与 SEO

首页和三个专题页由服务端直接输出完整 HTML（不执行脚本也能读到全部内容），进入检测流程后由前端接管。页内链接全部是相对地址，根路径和子路径部署都适用。

### 站内页面与目标关键词

| 地址 | 页面 | 主打关键词 |
|---|---|---|
| `/` | 首页：检测台、最近公开的检测、掺水手法、九大维度、流程图、常见问题 | 中转站检测、模型检测站、中转站掺水检测 |
| `/zhongzhuanzhan-jiance` | 专题：中转站检测 | API 中转站检测、中转站验真、API 反代检测 |
| `/moxing-jiance` | 专题：模型检测 | 模型真实性检测、模型降级检测、模型偷换检测 |
| `/zhongzhuanzhan-chanshui` | 专题：中转站掺水（23 种手法与识别方法） | 中转站掺水、模型掺水手法、token 虚报 |
| `/zhongzhuanzhan-paihang` | 旧排行页，301 到全站报告 | 中转站排行（历史词，保留入口） |
| `/robots.txt`、`/sitemap.xml` | 抓取规则与站点地图 | — |
| 其他不存在的地址 | 带导航的 404 页（`noindex`）；脚本和接口调用方仍是 JSON | — |

### 每页的元信息

- 独立的 `title` / `description` / `keywords`，`canonical`，Open Graph，以及 JSON-LD。
- 首页结构化数据是 `WebSite` + `WebApplication` + `FAQPage`，专题页是 `Article` + `BreadcrumbList`。
- **页面里的数字全部取自检测引擎本身**（检测项数、维度数、套餐用量、掺水手法条数），改了引擎不会和文案脱节。
- `sitemap.xml` 需要能确定站点地址：设置 `PUBLIC_URL`，或在反代后面访问。
- 站点地图和 canonical 都跟着 `PUBLIC_URL` 走，换域名只改一个环境变量。

### 关键词矩阵

**中文 · 核心词**：中转站检测、中转站掺水检测、模型检测站、模型检测平台、API 中转站检测、中转站验真、中转站测评

**中文 · 问题词**：中转站怎么检测、怎么判断中转站掺水、中转站模型被换了怎么办、API 中转站是不是官方、中转站 token 虚报、中转站假流式、中转站图片识别不了、Claude 中转站降级、DeepSeek 中转站真假

**中文 · 技术词**：模型指纹归因、模型真实性校验、模型降级检测、模型偷换检测、LLM 网关审计、计费掺水检测、token 计量核对、隐藏提示词检测、上下文注入检测、缓存计费检测、图片识别检测、动图识别检测、多模态检测、参数透传检测、流式合规检测、假流式检测、SSE 检测、思维链签名验真、渠道判定、Claude 渠道检测、Claude Code 订阅号池、ccmax、Bedrock 判定、Vertex 判定、DeepSeek 官方 Key 判定、推理能力评测、知识截止时间检测

**中文 · 长尾词**：自托管模型检测站、开源中转站检测工具、中转站检测报告、中转站检测 API、批量检测中转站、中转站对比工具、API 密钥安全、AI 中转站避坑

**English · core**: LLM gateway audit, API relay detection, LLM API relay checker, model detection station, relay verification, API reseller audit

**English · problem**: how to check if an API relay is fake, is my LLM relay downgrading the model, relay token padding, fake streaming detection, relay vision capability check, Claude relay downgrade, DeepSeek relay authenticity

**English · technical**: model fingerprinting, model fingerprint attribution, model verification, model substitution detection, model downgrade detection, token accounting audit, hidden prompt injection detection, context injection measurement, cache billing audit, vision capability verification, animated image detection, parameter passthrough test, SSE streaming compliance, chain-of-thought signature verification, upstream channel attribution, Claude Code subscription pool, reasoning benchmark, knowledge cutoff probe

**English · long-tail**: self-hosted LLM audit station, open-source relay checker, zero-dependency Node.js audit tool, LLM API testing tool, batch relay audit, AI relay safety check

> 首页"检测准确率 99%"的依据是内置回归测试（23 种掺水角色全部检出、诚实站连续检测零误报），不是在真实中转站上统计出来的数字，页面上也是这样注明的。

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。提交前请跑完整 `npm test`，不要提交密钥、`data/` 目录、`deploy/relay-lens.env` 或本地日志。

## 许可证

MIT，见 [LICENSE](LICENSE)。移植的算法与数据见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
