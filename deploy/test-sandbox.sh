#!/usr/bin/env bash
# 在沙箱里把 bind_domain.py 从头到尾跑一遍：起一份私有 nginx（高位端口、自签证书），
# 对着一份站点配置的副本做 绑定 → 验证 → 撤销，再故意制造几种失败看它是否恢复原样。
# 不需要 root，不碰 /etc/nginx，也不碰正在运行的 nginx。
#
#   bash deploy/test-sandbox.sh                                  用自带的示例站点
#   bash deploy/test-sandbox.sh <站点配置> <要绑定的域名> <同块的另一个域名>
#       例：bash deploy/test-sandbox.sh /etc/nginx/sites-available/example.com www.example.com example.com
#   站点配置只会被复制进沙箱；副本里所有指向本机服务的 proxy_pass 都改指到沙箱自己的假后端，不会打到真服务。
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
SITE="${1:-$ROOT/deploy/nginx/fixture-site.conf}"
DOMAIN="${2:-www.example.test}"
APEX="${3:-example.test}"
NGINX="$(command -v nginx || echo /usr/sbin/nginx)"
NODE="$(command -v node || echo /usr/local/bin/node)"
HTTP=28080; HTTPS=28443; RELAY=28090; STATION=28091; TRAP=28092
SB="$(mktemp -d /tmp/rl-ngx.XXXXXX)"
chmod 700 "$SB"
PASS=0; FAIL=0

[ -x "$NGINX" ] || { echo "跳过：没有 nginx"; exit 0; }
for p in $HTTP $HTTPS $RELAY $STATION $TRAP; do
  if ss -ltn 2>/dev/null | grep -qE "[:.]$p[[:space:]]"; then echo "端口 $p 被占用，沙箱起不来"; exit 2; fi
done

cleanup() {
  local pid
  # 等进程真的退出再删目录：检测站收到 TERM 后还会把索引写一次盘
  if [ -f "$SB/run/nginx.pid" ]; then
    pid="$(cat "$SB/run/nginx.pid")"
    kill "$pid" 2>/dev/null
    for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
  fi
  for pid in "${HELPER_PID:-}" "${STATION_PID:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null && wait "$pid" 2>/dev/null
  done
  if [ "$FAIL" -eq 0 ] && [ -z "${KEEP:-}" ]; then rm -rf "$SB"; else echo "沙箱保留在 $SB"; fi
}
trap cleanup EXIT

ok()   { PASS=$((PASS + 1)); echo "  ✔ $1"; }
bad()  { FAIL=$((FAIL + 1)); echo "  ✖ $1"; }
# check <说明> <实际值> <期望包含的内容>
check() { if [[ "$2" == *"$3"* ]]; then ok "$1"; else bad "$1 —— 期望包含「$3」，实际是「${2:0:160}」"; fi; }
# 绑定生效期间可以挂一个外部检查（比如 scripts/browser-check.mjs）：
#   RL_SANDBOX_HOOK="命令"  会以 <网址> <域名> 为参数调用，退出码非 0 算失败
hook() {
  [ -n "${RL_SANDBOX_HOOK:-}" ] || return 0
  local log="$SB/logs/hook-$PASS.log"
  if $RL_SANDBOX_HOOK "$1" "$DOMAIN" > "$log" 2>&1; then ok "外部检查通过：$1"; else bad "外部检查失败：$1"; fi
  sed 's/^/      /' "$log"
  return 0
}
get()  { curl -sk -m 8 --resolve "$1:$HTTPS:127.0.0.1" "https://$1:$HTTPS$2" "${@:3}"; }
code() { curl -sk -m 8 -o /dev/null -w '%{http_code}' --resolve "$1:$HTTPS:127.0.0.1" "https://$1:$HTTPS$2" "${@:3}"; }

mkdir -p "$SB"/{etc/conf.d,etc/snippets,etc/sites-available,etc/sites-enabled,logs,tmp,run,backups,data,www/.well-known/acme-challenge}
echo acme-ok > "$SB/www/.well-known/acme-challenge/probe"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$APEX" -keyout "$SB/key.pem" -out "$SB/cert.pem" >/dev/null 2>&1
echo 'ssl_protocols TLSv1.2 TLSv1.3;' > "$SB/etc/options-ssl.conf"
: > "$SB/etc/htpasswd"

# 站点配置的副本：端口、证书、日志、片段路径都改到沙箱里
sed -E \
  -e "s/listen 80;/listen $HTTP;/; s/listen \[::\]:80;/listen [::]:$HTTP;/" \
  -e "s/listen 443 /listen $HTTPS /; s/listen \[::\]:443 /listen [::]:$HTTPS /" \
  -e "s#ssl_certificate[[:space:]]+[^;]+;#ssl_certificate $SB/cert.pem;#" \
  -e "s#ssl_certificate_key[[:space:]]+[^;]+;#ssl_certificate_key $SB/key.pem;#" \
  -e "s#include /etc/letsencrypt/[^;]+;#include $SB/etc/options-ssl.conf;#" \
  -e "s#ssl_dhparam [^;]+;##" \
  -e "s#/etc/nginx/snippets/#$SB/etc/snippets/#g" \
  -e "s#root /var/www/html;#root $SB/www;#g" \
  -e "s#proxy_pass https?://(127\.0\.0\.1|localhost|\[::1\]):[0-9]+#proxy_pass http://127.0.0.1:$RELAY#" \
  -e "s#auth_basic_user_file [^;]+;#auth_basic_user_file $SB/etc/htpasswd;#" \
  -e "s#(access_log|error_log)([[:space:]]+)/[^ ;]+#\1\2$SB/logs/site.log#" \
  "$SITE" > "$SB/etc/sites-available/site"
ln -s "$SB/etc/sites-available/site" "$SB/etc/sites-enabled/site"
cp "$SB/etc/sites-available/site" "$SB/site.orig"
for s in $(grep -oE "include $SB/etc/snippets/[A-Za-z0-9._-]+" "$SB/etc/sites-available/site" | awk '{print $2}' | sort -u); do : > "$s"; done

# 站点里引用到、但定义在别处的东西：补上桩
{
  echo "pid $SB/run/nginx.pid;"
  echo "error_log $SB/logs/error.log warn;"
  echo "worker_processes 1;"
  echo "events { worker_connections 256; }"
  echo "http {"
  echo "  include /etc/nginx/mime.types;"
  echo "  access_log $SB/logs/access.log;"
  for t in client_body proxy fastcgi uwsgi scgi; do echo "  ${t}_temp_path $SB/tmp/$t;"; done
  for u in $(grep -oE "proxy_pass https?://[A-Za-z_][A-Za-z0-9_]*[/;]" "$SITE" | sed -E 's#.*//([A-Za-z0-9_]+).#\1#' | sort -u); do echo "  upstream $u { server 127.0.0.1:$RELAY; }"; done
  for z in $(grep -oE "limit_req[[:space:]]+zone=[A-Za-z0-9_]+" "$SITE" | sed -E 's/.*zone=//' | sort -u); do echo "  limit_req_zone \$binary_remote_addr zone=$z:1m rate=1000r/s;"; done
  for z in $(grep -oE "limit_conn[[:space:]]+[A-Za-z0-9_]+" "$SITE" | awk '{print $2}' | sort -u); do echo "  limit_conn_zone \$binary_remote_addr zone=$z:1m;"; done
  for f in $(grep -oE "access_log[[:space:]]+[^ ;]+[[:space:]]+[A-Za-z0-9_]+;" "$SITE" | sed -E 's/.*[[:space:]]([A-Za-z0-9_]+);/\1/' | grep -v -x combined | sort -u); do echo "  log_format $f '\$remote_addr \$status';"; done
  echo "  include $SB/etc/conf.d/*.conf;"
  echo "  include $SB/etc/sites-enabled/*;"
  echo "}"
} > "$SB/etc/nginx.conf"

# 三个假后端：中转站（RELAY）、会回显请求头的检测站替身（TRAP：直连时健康，经 nginx 访问 /healthz 时可以装病）
cat > "$SB/helper.mjs" <<'EOF'
import http from 'node:http';
const [relay, trap] = process.argv.slice(2).map(Number);
http.createServer((q, s) => { s.writeHead(q.url.startsWith('/v1/') ? 401 : 200, { 'content-type': 'text/plain' }); s.end(`relay:${q.url}`); }).listen(relay, '127.0.0.1');
http.createServer((q, s) => {
  const viaProxy = 'x-real-ip' in q.headers;
  if (q.url === '/healthz') { const sick = viaProxy && process.env.TRAP_SICK === '1'; s.writeHead(sick ? 500 : 200, { 'content-type': 'application/json' }); return s.end(sick ? '{"ok":false}' : '{"ok":true}'); }
  s.writeHead(200, { 'content-type': 'application/json' });
  s.end(JSON.stringify({ url: q.url, real: q.headers['x-real-ip'] ?? null, xff: q.headers['x-forwarded-for'] ?? null, cf: q.headers['cf-connecting-ip'] ?? null, host: q.headers.host, proto: q.headers['x-forwarded-proto'] ?? null }));
}).listen(trap, '127.0.0.1');
EOF
TRAP_SICK="${TRAP_SICK:-0}" "$NODE" "$SB/helper.mjs" $RELAY $TRAP & HELPER_PID=$!
# 一份独立的检测站实例（不用线上那份，数据写在沙箱里）
# DEMO=1：沙箱里用内置的模拟中转站跑一次演示检测（正式部署默认不开演示）
PORT=$STATION HOST=127.0.0.1 TRUST_PROXY=1 DEMO=1 RELAYLENS_DATA="$SB/data" "$NODE" "$ROOT/server/main.mjs" > "$SB/logs/station.log" 2>&1 & STATION_PID=$!

NG=("$NGINX" -c "$SB/etc/nginx.conf" -p "$SB")
"${NG[@]}" -t > "$SB/logs/first-test.log" 2>&1 || { echo "沙箱里的原始配置没通过 nginx -t："; tail -n 8 "$SB/logs/first-test.log"; FAIL=1; exit 1; }
"${NG[@]}" 2>/dev/null
for i in $(seq 1 40); do curl -fsS -m 1 "http://127.0.0.1:$STATION/healthz" >/dev/null 2>&1 && break; sleep 0.25; done

export RL_NGINX_DIR="$SB/etc" RL_BACKUP_DIR="$SB/backups" RL_LOG_DIR="$SB/logs"
export RL_NGINX_CMD="$NGINX -c $SB/etc/nginx.conf -p $SB"
export RL_NGINX_RELOAD="$NGINX -c $SB/etc/nginx.conf -p $SB -s reload"
BIND=(python3 -I "$ROOT/deploy/bind_domain.py")
UP="127.0.0.1:$STATION"
same_as_orig() { cmp -s "$SB/etc/sites-available/site" "$SB/site.orig"; }
leftovers() { find "$SB/etc" -name 'relaylens-*' | wc -l | tr -d ' '; }

echo "沙箱：$SB    站点配置：$SITE    域名：$DOMAIN / $APEX"
check "nginx 配置解析器自测" "$(python3 -I "$ROOT/deploy/test_parser.py" 2>&1 | tail -n 1)" "失败 0 项"
echo "【0】绑定前"
check "$DOMAIN/ 是中转站" "$(get "$DOMAIN" /)" "relay:/"
check "$APEX/ 是中转站" "$(get "$APEX" /)" "relay:/"
check "证书续期的校验路径可用" "$(get "$DOMAIN" /.well-known/acme-challenge/probe)" "acme-ok"

echo "【1】预览不改任何东西"
"${BIND[@]}" plan host "$DOMAIN" --upstream "$UP" > "$SB/logs/plan.log" 2>&1; check "预览成功" "$?" "0"
same_as_orig && [ "$(leftovers)" = 0 ] && ok "文件原封未动" || bad "预览改动了文件"

echo "【2】整个域名绑定"
"${BIND[@]}" host "$DOMAIN" --upstream "$UP" --relay-url "https://$APEX" > "$SB/logs/host.log" 2>&1; check "绑定成功" "$?" "0"
check "$DOMAIN/ 是检测站首页" "$(get "$DOMAIN" /)" "<title>星辰模型检测"
check "$DOMAIN/healthz" "$(get "$DOMAIN" /healthz)" '"ok":true'
check "$DOMAIN/api/meta" "$(get "$DOMAIN" /api/meta)" '"probes"'
check "$DOMAIN/assets/app.mjs" "$(code "$DOMAIN" /assets/app.mjs)" "200"
check "$DOMAIN 带安全响应头" "$(get "$DOMAIN" / -D - -o /dev/null | tr 'A-Z' 'a-z')" "content-security-policy: default-src 'none'"
check "$DOMAIN 带 HSTS" "$(get "$DOMAIN" / -D - -o /dev/null | tr 'A-Z' 'a-z')" "strict-transport-security: max-age=31536000"
check "$DOMAIN/v1/models 提示 API 已迁走" "$(get "$DOMAIN" /v1/models)" "moved to https://$APEX"
check "…状态码 404、类型是 JSON" "$(get "$DOMAIN" /v1/models -o /dev/null -w '%{http_code} %{content_type}')" "404 application/json"
check "证书续期的校验路径照旧（不会被检测站接走）" "$(get "$DOMAIN" /.well-known/acme-challenge/probe)" "acme-ok"
check "$APEX/ 仍是中转站" "$(get "$APEX" /)" "relay:/"
check "$APEX/v1/models 仍到中转站" "$(get "$APEX" /v1/models)" "relay:/v1/models"
check "80 端口跳转没变" "$(curl -s -m 8 -o /dev/null -w '%{http_code} %{redirect_url}' --resolve "$DOMAIN:$HTTP:127.0.0.1" "http://$DOMAIN:$HTTP/x")" "301 https://$DOMAIN"
JOB="$(get "$DOMAIN" /api/jobs -X POST -H 'content-type: application/json' -d '{"demo":"honest","suite":"quick"}')"
RID="$(echo "$JOB" | sed -nE 's/^\{"id":"([a-f0-9]{24})".*/\1/p')"
check "提交演示检测（POST 经 nginx）" "${RID:+accepted}" "accepted"
for i in $(seq 1 120); do [[ "$(get "$DOMAIN" "/api/jobs/$RID")" == *'"status":"done"'* ]] && break; sleep 0.25; done
check "演示检测跑完，报告可读" "$(get "$DOMAIN" "/api/reports/$RID" -o /dev/null -w '%{http_code}')" "200"
check "导出的报告指回 https://$DOMAIN" "$(get "$DOMAIN" "/api/reports/$RID/export?format=md" | tail -n 1)" "· https://$DOMAIN"
check "访客自带的 X-Forwarded-Prefix 被清掉" "$(get "$DOMAIN" "/api/reports/$RID/export?format=md" -H 'X-Forwarded-Prefix: /evil' | tail -n 1 | grep -c evil)" "0"
"${BIND[@]}" host "$DOMAIN" --upstream "$UP" > "$SB/logs/host2.log" 2>&1; check "重复绑定被拒绝" "$?" "1"
hook "https://$DOMAIN:$HTTPS/"

echo "【3】撤销"
"${BIND[@]}" undo > "$SB/logs/undo.log" 2>&1; check "撤销成功" "$?" "0"
check "$DOMAIN/ 回到中转站" "$(get "$DOMAIN" /)" "relay:/"
same_as_orig && [ "$(leftovers)" = 0 ] && ok "配置与绑定前逐字节一致，没有残留文件" || bad "撤销后有差异或残留（$(leftovers) 个文件）"

echo "【4】子路径绑定"
"${BIND[@]}" path "$DOMAIN" /check --upstream "$UP" > "$SB/logs/path.log" 2>&1; check "绑定成功" "$?" "0"
check "$DOMAIN/check/ 是检测站首页" "$(get "$DOMAIN" /check/)" "<title>星辰模型检测"
check "$DOMAIN/check/api/meta" "$(get "$DOMAIN" /check/api/meta)" '"probes"'
check "$DOMAIN/check/assets/app.mjs" "$(code "$DOMAIN" /check/assets/app.mjs)" "200"
check "导出的报告指回 https://$DOMAIN/check" "$(get "$DOMAIN" "/check/api/reports/$RID/export?format=md" | tail -n 1)" "· https://$DOMAIN/check"
check "访客自带的 X-Forwarded-Prefix 不被采信" "$(get "$DOMAIN" "/check/api/reports/$RID/export?format=md" -H 'X-Forwarded-Prefix: /evil' | tail -n 1)" "· https://$DOMAIN/check"
check "$DOMAIN/check 跳到 /check/" "$(get "$DOMAIN" /check -o /dev/null -w '%{http_code} %{redirect_url}')" "301 https://$DOMAIN:$HTTPS/check/"
check "$DOMAIN/ 仍是中转站" "$(get "$DOMAIN" /)" "relay:/"
check "$DOMAIN/v1/models 仍到中转站" "$(get "$DOMAIN" /v1/models)" "relay:/v1/models"
check "$DOMAIN/checkout 不受影响" "$(get "$DOMAIN" /checkout)" "relay:/checkout"
hook "https://$DOMAIN:$HTTPS/check/"
"${BIND[@]}" undo > "$SB/logs/undo2.log" 2>&1; check "撤销成功" "$?" "0"
same_as_orig && [ "$(leftovers)" = 0 ] && ok "配置与绑定前逐字节一致，没有残留文件" || bad "撤销后有差异或残留"

echo "【5】故障注入：每一种都必须恢复原样"
"${BIND[@]}" host "$DOMAIN" --upstream 127.0.0.1:9 > "$SB/logs/f1.log" 2>&1; check "检测站没起来 → 拒绝执行" "$?" "1"
same_as_orig && [ "$(leftovers)" = 0 ] && ok "…文件原封未动" || bad "…留下了改动"
"${BIND[@]}" host "$DOMAIN" --upstream "$UP" --cert /nonexistent/a.pem --key /nonexistent/a.key > "$SB/logs/f2.log" 2>&1; check "nginx -t 不通过 → 报错退出" "$?" "1"
check "…报错里带着 nginx 的原话" "$(cat "$SB/logs/f2.log")" "nonexistent"
same_as_orig && [ "$(leftovers)" = 0 ] && [ ! -f "$SB/backups/state.json" ] && ok "…已恢复原样，没有残留和绑定记录" || bad "…没有恢复干净"
check "…线上没受影响" "$(get "$DOMAIN" /)" "relay:/"
kill "$HELPER_PID"; wait "$HELPER_PID" 2>/dev/null; TRAP_SICK=1 "$NODE" "$SB/helper.mjs" $RELAY $TRAP & HELPER_PID=$!; sleep 0.6
"${BIND[@]}" host "$DOMAIN" --upstream 127.0.0.1:$TRAP > "$SB/logs/f3.log" 2>&1; check "reload 后验证失败 → 报错退出" "$?" "1"
check "…说明了已恢复" "$(cat "$SB/logs/f3.log")" "已恢复原样并重新加载"
same_as_orig && [ "$(leftovers)" = 0 ] && ok "…配置已恢复" || bad "…配置没有恢复"
sleep 1; check "…$DOMAIN/ 回到中转站" "$(get "$DOMAIN" /)" "relay:/"

echo "【6】真实 IP：伪造的头不被采信，Cloudflare 回源才采信"
kill "$HELPER_PID"; wait "$HELPER_PID" 2>/dev/null; "$NODE" "$SB/helper.mjs" $RELAY $TRAP & HELPER_PID=$!; sleep 0.6
"${BIND[@]}" host "$DOMAIN" --upstream 127.0.0.1:$TRAP > "$SB/logs/ip.log" 2>&1; check "绑定到回显后端" "$?" "0"
SPOOF=(-H 'CF-Connecting-IP: 6.6.6.6' -H 'X-Real-IP: 7.7.7.7' -H 'X-Forwarded-For: 8.8.8.8')
check "非 Cloudflare 对端：三个伪造头全部无效" "$(get "$DOMAIN" /echo "${SPOOF[@]}")" '"real":"127.0.0.1","xff":"127.0.0.1","cf":null'
sed -i 's#default 0;#default 0; 127.0.0.1/32 1;#' "$SB/etc/conf.d/relaylens-common.conf" && "${NG[@]}" -s reload && sleep 1
check "对端是 Cloudflare（这里把 127.0.0.1 临时算作 CF）：采信 CF-Connecting-IP" "$(get "$DOMAIN" /echo "${SPOOF[@]}")" '"real":"6.6.6.6","xff":"6.6.6.6","cf":null'
check "…IPv6 也行" "$(get "$DOMAIN" /echo -H 'CF-Connecting-IP: 2001:db8::1')" '"real":"2001:db8::1"'
check "…头里不是 IP 就退回对端地址" "$(get "$DOMAIN" /echo -H 'CF-Connecting-IP: evil;value')" '"real":"127.0.0.1"'
check "…Host 与协议头" "$(get "$DOMAIN" /echo)" "\"host\":\"$DOMAIN\",\"proto\":\"https\""
"${BIND[@]}" undo > "$SB/logs/undo3.log" 2>&1; check "撤销成功" "$?" "0"
same_as_orig && [ "$(leftovers)" = 0 ] && ok "配置与绑定前逐字节一致" || bad "撤销后有差异或残留"

echo
echo "通过 $PASS 项，失败 $FAIL 项"
[ "$FAIL" -eq 0 ]
