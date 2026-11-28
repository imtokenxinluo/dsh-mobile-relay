#!/usr/bin/env bash
# 在 Ubuntu / Debian 的服务器上跑一次，把 relay 装成系统服务。
#   bash install.sh
# 需要：已装好 node >= 20，root 权限。
set -euo pipefail

APP_DIR=/opt/dsh-relay
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

command -v node >/dev/null || { echo "先装 node（apt install nodejs / nvm install 22）"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "用 root 跑"; exit 1; }

echo "==> 复制程序到 $APP_DIR"
mkdir -p "$APP_DIR"
install -m 0644 "$SRC_DIR/relay.mjs" "$APP_DIR/relay.mjs"
install -m 0644 "$SRC_DIR/admin.mjs" "$APP_DIR/admin.mjs"
install -m 0644 "$SRC_DIR/client.mjs" "$APP_DIR/client.mjs" 2>/dev/null || true
[ -f "$APP_DIR/tenants.json" ] || echo '{"tenants": []}' > "$APP_DIR/tenants.json"

echo "==> 安装 systemd 单元"
install -m 0644 "$SRC_DIR/deploy/dsh-relay.service" /etc/systemd/system/dsh-relay.service
systemctl daemon-reload
systemctl enable --now dsh-relay
sleep 1
systemctl --no-pager --lines=5 status dsh-relay

echo "==> 防火墙提示"
echo "    ufw allow 8081/tcp  # 每个租户的端口都要放行"
echo "    ufw allow 80,443/tcp  # 备案后走 Caddy 时需要"

echo "==> 下一步"
echo "    cd $APP_DIR && node admin.mjs add <用户名> --port 8081"
echo "    systemctl restart dsh-relay   # 改完 tenants.json 要重启"
