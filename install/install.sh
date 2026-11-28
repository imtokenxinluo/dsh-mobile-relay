#!/usr/bin/env bash
# dsh-mobile-relay 一键安装（Linux / macOS）
#   bash install.sh --server http://1.2.3.4:8081 --token xxxx [--target http://127.0.0.1:3080]
set -euo pipefail

SERVER=""
TOKEN=""
TARGET="http://127.0.0.1:3080"
PROFILE="web"
SKIP_PLUGIN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --profile) PROFILE="${2:-}"; shift 2 ;;
    --skip-plugin) SKIP_PLUGIN=1; shift ;;
    *) echo "未知参数：$1"; exit 1 ;;
  esac
done

[ -n "$SERVER" ] && [ -n "$TOKEN" ] || { echo "用法：bash install.sh --server <url> --token <token>"; exit 1; }
SERVER="${SERVER%/}"

echo "==> 检查 Node"
command -v node >/dev/null || { echo "请先安装 Node 20+"; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || { echo "Node 版本过低（需要 20+）"; exit 1; }
echo "    node $(node --version)"

if [ "$SKIP_PLUGIN" -eq 0 ]; then
  echo "==> 安装插件到 profile: $PROFILE"
  if command -v dsh >/dev/null; then
    dsh plugin --profile "$PROFILE" add dsh-mobile-chat
  else
    npx -y @deepseek-ai/dsh plugin --profile "$PROFILE" add dsh-mobile-chat
  fi
fi

DIR="$HOME/.dsh-relay"
mkdir -p "$DIR"
CLIENT="$(cd "$(dirname "$0")/.." && pwd)/client.mjs"
[ -f "$CLIENT" ] && cp "$CLIENT" "$DIR/client.mjs"

echo "==> 生成启动脚本 $DIR/start-client.sh"
cat > "$DIR/start-client.sh" <<EOF
#!/usr/bin/env bash
while true; do
  echo "[\$(date)] connecting $SERVER" >> "$DIR/relay-client.log"
  node "$DIR/client.mjs" --server "$SERVER" --token "$TOKEN" --target "$TARGET" --parallel 12 >> "$DIR/relay-client.log" 2>&1
  echo "[\$(date)] exited, retry in 5s" >> "$DIR/relay-client.log"
  sleep 5
done
EOF
chmod +x "$DIR/start-client.sh"

echo "==> 设置开机自启（systemd 用户服务）"
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/dsh-relay-client.service" <<EOF
[Unit]
Description=DSH relay client
After=network-online.target

[Service]
ExecStart=$DIR/start-client.sh
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload || true
systemctl --user enable --now dsh-relay-client.service || echo "    启用失败，请手动运行：$DIR/start-client.sh"

sleep 4
echo "==> 自检"
node "$(cd "$(dirname "$0")/.." && pwd)/bin.mjs" doctor --server "$SERVER" || true

echo
echo "完成。手机打开：$SERVER/m"
