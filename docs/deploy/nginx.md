# 用 nginx 反代检测站

检测站默认只监听 `127.0.0.1:3210`，不自己终止 TLS。对外发布有两种常见做法。

## 方式 A：整个域名给检测站（推荐）

独立域名、独立源，和别的站点互不影响。用仓库里的脚本自动完成，改完 `nginx -t` 通过才 reload，reload 后访问验证不通过会自动回滚：

```bash
bash deploy/service.sh install
sudo python3 -I deploy/bind_domain.py host www.example.com
```

脚本做的事：把该域名从原有 HTTPS `server` 块的 `server_name` 里摘出来，新建一个只服务它的 `server` 块，证书沿用原来的，反代到 `127.0.0.1:3210`。

只看会改什么、不动任何文件：

```bash
python3 -I deploy/bind_domain.py plan host www.example.com
```

## 方式 B：挂在现有站点的子路径下

原站点内容一点不动，只在它的 `server` 块里加一行 `include`，把 `/check/` 反代过去：

```bash
sudo python3 -I deploy/bind_domain.py path www.example.com /check
```

前端全部用相对地址，挂在任何子路径下都能用。代价是检测站和原站点同源；检测站有严格 CSP 和全量转义，但能分开还是分开好。

## 手写配置

不用脚本时的最小配置，`deploy/nginx/relaylens-common.conf` 是仓库里那个片段：

```nginx
server {
    listen 443 ssl http2;
    server_name www.example.com;

    ssl_certificate     /etc/letsencrypt/live/www.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/www.example.com/privkey.pem;

    # 只采信对端确实是 Cloudflare 回源地址时的 CF-Connecting-IP，
    # 直连源站伪造这个头没有用（限流按真实 IP 算）。
    include /etc/nginx/snippets/cloudflare-realip.conf;

    location / {
        proxy_pass http://127.0.0.1:3210;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
        client_max_body_size 20m;
    }
}
```

配好之后把 `TRUST_PROXY=1` 写进 `deploy/relay-lens.env` 再 `bash deploy/service.sh restart`，否则全站限流会退化成「所有访客共用一个桶」。

## 在 Cloudflare 后面

- 直接回源时 `TRUST_PROXY=cloudflare`，检测站会采信 `CF-Connecting-IP`；中间隔了 nginx 就用 `1`，由 nginx 写好 `X-Real-IP`。
- **必须关掉 Cloudflare 的 HTML 改写**（Rocket Loader / Email Obfuscation / 「自动 HTTPS 重写」里的注入类功能）。检测站自己发了 `Cache-Control: no-transform`，但保险起见还是关掉 —— 导出的报告是离线证据，一个字都不能被改。
- 静态资源用的是内容指纹地址 `assets/v<指纹>/<文件>`，允许 CDN 长期缓存；页面本身每次都回源确认，所以部署后访客马上拿到整套新文件。

## 不要做的事

- 不要把 `data/` 放进 Web 根目录。报告、索引、`admin.key`、`seal.key` 都在里面。
- 不要用 `alias` 把 `data/` 映射到某个路径下 —— 检测站自己的路由已经处理了静态资源，不需要额外映射。
- 不要让 `/api/*` 掉进前端 SPA 兜底；检测站的 404 对接口调用方返回 JSON，反代层不要再改写。
- 不要在没有 TLS 的情况下对外发布：检测站会收到被测密钥，明文传输等于泄露。
