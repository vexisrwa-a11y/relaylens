#!/usr/bin/env bash
# 把检测站装成 systemd 用户服务：开机自启、崩溃自动拉起。全程不需要 root。
#
#   bash deploy/service.sh install     安装并启动（重复执行是安全的：会更新服务文件并重启）
#   bash deploy/service.sh restart     改了 deploy/relay-lens.env 或更新代码之后
#   bash deploy/service.sh status      运行状态 + 健康检查
#   bash deploy/service.sh logs [-f]   看日志
#   bash deploy/service.sh stop | start
#   bash deploy/service.sh uninstall   停止并移除服务（不删除 data/ 里的报告）
#
# 所有路径都在运行时计算，项目目录挪了位置之后重新 install 一次即可。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
UNIT="relay-lens.service"
ENV_FILE="$ROOT/deploy/relay-lens.env"
# systemd 用户服务目录在"真实的家目录"下；不要用 $HOME（某些环境里它被改写过）
USER_HOME="$(getent passwd "$(id -un)" | cut -d: -f6)"
UNIT_DIR="$USER_HOME/.config/systemd/user"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

die() { echo "错误：$*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || die "这个脚本用普通用户执行，不要加 sudo（绑定域名才需要 root，见 deploy/bind_domain.py）。"

find_node() {
  local c
  for c in "${NODE_BIN:-}" "$(command -v node 2>/dev/null || true)" /usr/local/bin/node /usr/bin/node /opt/homebrew/bin/node; do
    [ -n "$c" ] && [ -x "$c" ] || continue
    if "$c" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' 2>/dev/null; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

# 从 env 文件里读一个值（没有就用默认值）。只做最简单的 KEY=VALUE 解析，和 systemd 的规则一致。
env_get() {
  local key="$1" def="$2" line
  line="$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -n 1 || true)"
  if [ -n "$line" ]; then echo "${line#*=}"; else echo "$def"; fi
}

health_url() { echo "http://$(env_get HOST 127.0.0.1):$(env_get PORT 3210)/healthz"; }

wait_healthy() {
  local url i
  url="$(health_url)"
  for i in $(seq 1 40); do
    if curl -fsS -m 2 "$url" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
  done
  return 1
}

write_unit() {
  local node="$1"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/$UNIT" <<EOF
# 由 $ROOT/deploy/service.sh 生成，不要手改；改配置请编辑 $ENV_FILE
[Unit]
Description=星辰模型检测 RelayLens（中转站检测站）
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=8

[Service]
Type=simple
WorkingDirectory=$ROOT
EnvironmentFile=$ENV_FILE
Environment=NODE_ENV=production
ExecStart=$node $ROOT/server/main.mjs
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=15
# 这台机器上还跑着别的服务：给检测站设内存上限，并让它在抢 CPU 时让路
MemoryHigh=600M
MemoryMax=900M
TasksMax=256
Nice=5
NoNewPrivileges=yes
UMask=0077

[Install]
WantedBy=default.target
EOF
}

cmd="${1:-status}"
case "$cmd" in
  install)
    node="$(find_node)" || die "没找到 Node.js 22 或更高版本。可以用 NODE_BIN=/path/to/node 指定。"
    command -v systemctl >/dev/null || die "这台机器没有 systemd。"
    systemctl --user show-environment >/dev/null 2>&1 || die "连不上 systemd 用户实例（XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR）。"
    if [ ! -f "$ENV_FILE" ]; then
      cp "$ROOT/deploy/relay-lens.env.example" "$ENV_FILE"
      chmod 600 "$ENV_FILE"
      echo "已生成配置文件 $ENV_FILE"
    fi
    port="$(env_get PORT 3210)"
    # 端口被别的进程占着就不要硬上（已经在跑的本服务除外）
    if ! systemctl --user is-active --quiet "$UNIT" && ss -ltn 2>/dev/null | grep -qE "[:.]${port}[[:space:]]"; then
      die "端口 $port 已被占用。先停掉占用它的进程，或在 $ENV_FILE 里换一个 PORT。"
    fi
    write_unit "$node"
    systemctl --user daemon-reload
    systemctl --user enable "$UNIT" >/dev/null 2>&1
    systemctl --user restart "$UNIT"
    if wait_healthy; then
      echo "检测站已启动：$(health_url | sed 's#/healthz##')/   （Node $("$node" -v)，服务 $UNIT）"
      if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != "yes" ]; then
        echo "提示：当前用户没有开启 linger，退出登录后服务会停。开启方法（需要 root）：sudo loginctl enable-linger $(id -un)"
      fi
    else
      systemctl --user --no-pager --lines=20 status "$UNIT" || true
      die "服务没有在 10 秒内通过健康检查，见上面的日志。"
    fi
    ;;
  start | stop | restart)
    systemctl --user "$cmd" "$UNIT"
    if [ "$cmd" != stop ]; then
      wait_healthy && echo "运行正常：$(curl -fsS -m 3 "$(health_url)")" || die "健康检查没通过，执行 bash deploy/service.sh logs 看原因。"
    fi
    ;;
  status)
    systemctl --user --no-pager --lines=0 status "$UNIT" || true
    echo
    if out="$(curl -fsS -m 3 "$(health_url)" 2>/dev/null)"; then echo "健康检查：$out"; else echo "健康检查：连不上 $(health_url)"; fi
    ;;
  logs)
    shift || true
    journalctl --user -u "$UNIT" --no-pager -n 100 "$@"
    ;;
  uninstall)
    systemctl --user disable --now "$UNIT" >/dev/null 2>&1 || true
    rm -f "$UNIT_DIR/$UNIT"
    systemctl --user daemon-reload
    echo "服务已移除。报告数据还在 $ROOT/data/，配置还在 $ENV_FILE。"
    ;;
  *)
    sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
