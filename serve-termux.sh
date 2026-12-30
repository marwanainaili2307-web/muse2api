#!/data/data/com.termux/files/usr/bin/bash
# Start the proxy with the Termux fork defaults. Loopback only;
# Antigravity/extend/pc-agent stay off unless you start them yourself.
set -eu
cd "$(dirname "$0")"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
ENV_FILE="$CONFIG_HOME/opencode-muse-plugin/termux.env"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi
PORT="${PORT:-18787}"
exec node bin/opencode-muse-plugin.js serve --port "$PORT" "$@"
