#!/usr/bin/env bash
set -Eeuo pipefail

CONFIG_PATH="${EASYNET_CONFIG_PATH:-/config/config.yaml}"
CONFIG_DIR="$(dirname "$CONFIG_PATH")"
mkdir -p "$CONFIG_DIR"

APP_PID=""
CORE_PID=""

shutdown() {
  trap - INT TERM
  for pid in "$APP_PID" "$CORE_PID"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  for pid in "$APP_PID" "$CORE_PID"; do
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
  done
}
trap 'shutdown; exit 0' INT TERM

# Generate a valid config and state first, then let mihomo start from that file.
node /app/scripts/bootstrap-config.mjs
mihomo -d "$CONFIG_DIR" -f "$CONFIG_PATH" &
CORE_PID=$!

if ! node /app/scripts/wait-for-core.mjs; then
  echo "[easynet] startup failed: mihomo is not ready (check TUN permissions/device or container logs)." >&2
  shutdown
  exit 1
fi

node /app/src/server.js &
APP_PID=$!

# If either process exits, stop the other and propagate the exit status.
set +e
wait -n "$APP_PID" "$CORE_PID"
STATUS=$?
set -e
shutdown
exit "$STATUS"
