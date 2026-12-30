#!/data/data/com.termux/files/usr/bin/bash
# install-termux.sh — Termux (Android aarch64) installer for the
# opencode-muse-plugin fork. No credentials are read or written here;
# backend auth stays inside the backend CLI. Antigravity hooks are
# never enabled by this script.
#
# Default backend is the pure-Node muse-bot CLI (OpenSWE/muse-bot),
# which exposes the same command surface the plugin spawns
# (session-start/send/history/watch/threads/status, JSON on stdout),
# so the Python cryptography/cffi build chain is avoided entirely.
# Use --backend python to install the Python muse-cli instead, with
# Termux's prebuilt python-cryptography and a cffi strategy that
# prefers a prebuilt wheel and only falls back to a temporary
# clang toolchain (removed again unless --keep-toolchain; libffi stays).
set -eu

BACKEND=node
PORT=18787
STRIP_TOOLS=0
CFFI_WHEEL=""
KEEP_TOOLCHAIN=0
MUSE_BOT_VERSION="${MUSE_BOT_VERSION:-1.0.3}"
# Unverified PyPI spec for the Python backend; override if yours differs.
MUSE_CLI_PIP_SPEC="${MUSE_CLI_PIP_SPEC:-muse-cli}"

while [ $# -gt 0 ]; do
  case "$1" in
    --backend) BACKEND="$2"; shift 2 ;;
    --backend=*) BACKEND="${1#*=}"; shift ;;
    --port) PORT="$2"; shift 2 ;;
    --port=*) PORT="${1#*=}"; shift ;;
    --strip-tools) STRIP_TOOLS=1; shift ;;
    --cffi-wheel) CFFI_WHEEL="$2"; shift 2 ;;
    --cffi-wheel=*) CFFI_WHEEL="${1#*=}"; shift ;;
    --keep-toolchain) KEEP_TOOLCHAIN=1; shift ;;
    -h|--help)
      echo "usage: $0 [--backend node|python] [--port 18787] [--strip-tools]"
      echo "          [--cffi-wheel <path|url>] [--keep-toolchain]"
      exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$BACKEND" in node|python) ;; *) echo "--backend must be node or python" >&2; exit 2 ;; esac
case "$PORT" in ''|*[!0-9]*) echo "--port must be a number" >&2; exit 2 ;; esac

# --- environment checks -------------------------------------------------
if [ -z "${TERMUX_VERSION:-}" ] && [ "${PREFIX:-}" != "/data/data/com.termux/files/usr" ]; then
  echo "warning: this does not look like Termux (PREFIX=${PREFIX:-unset}); continuing anyway" >&2
fi
ARCH="$(uname -m)"
[ "$ARCH" = "aarch64" ] || echo "warning: expected aarch64, got $ARCH" >&2

command -v node >/dev/null 2>&1 || { echo "node not found: pkg install nodejs" >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$BACKEND" = node ] && [ "$NODE_MAJOR" -lt 24 ]; then
  echo "muse-bot needs Node >=24 (have $(node --version)); upgrade or use --backend python" >&2
  exit 1
fi
[ "$NODE_MAJOR" -ge 18 ] || { echo "plugin needs Node >=18 (have $(node --version))" >&2; exit 1; }

CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
APP_CONFIG="$CONFIG_HOME/opencode-muse-plugin"
APP_DATA="$DATA_HOME/opencode-muse-termux"
mkdir -p "$APP_CONFIG" "$APP_DATA"

# Refuse to silently take a port that is already bound (8080/8787/8765
# are occupied on the target device; default here is 18787).
if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -q "127.0.0.1:$PORT "; then
  echo "warning: 127.0.0.1:$PORT already has a listener" >&2
fi

BACKEND_CMD=""

# --- Node backend (default): no compiler, no Python ---------------------
if [ "$BACKEND" = node ]; then
  command -v npm >/dev/null 2>&1 || { echo "npm not found: pkg install nodejs" >&2; exit 1; }
  PREFIX_DIR="$APP_DATA/muse-bot"
  echo "installing muse-bot@$MUSE_BOT_VERSION into $PREFIX_DIR (pure JS + WASM, no native addons)"
  npm install --prefix "$PREFIX_DIR" --omit=dev --ignore-scripts --no-audit --no-fund \
    "muse-bot@$MUSE_BOT_VERSION"
  # Fail loudly if a future release sneaks in a native addon.
  if find "$PREFIX_DIR" -name '*.node' -print -quit | grep -q .; then
    echo "error: native .node addon found in muse-bot install; not Termux-safe" >&2
    exit 1
  fi
  BACKEND_CMD="$PREFIX_DIR/node_modules/.bin/muse-bot"
  # No "node <path>" fallback: the plugin spawns the backend with
  # shell:false (src/muse-process.js), so a space in the command
  # string would fail with ENOENT. Fail loudly instead.
  [ -x "$BACKEND_CMD" ] || {
    echo "error: $BACKEND_CMD missing or not executable after npm install" >&2
    exit 1; }
  echo "backend: $BACKEND_CMD"
  echo "auth (once, your own login material, not handled here):"
  echo "  $BACKEND_CMD auth import <cookies-file>   # or pipe via stdin"
fi

# --- Python backend (opt-in): prebuilt cryptography + cffi strategy -----
if [ "$BACKEND" = python ]; then
  command -v python >/dev/null 2>&1 || { echo "python not found: pkg install python" >&2; exit 1; }
  echo "python: $(python --version 2>&1)"

  # cryptography: Termux prebuilt package, exposed via system site-packages.
  if ! python -c 'import cryptography' 2>/dev/null; then
    if command -v pkg >/dev/null 2>&1; then
      echo "installing prebuilt python-cryptography via pkg"
      pkg install -y python-cryptography
    fi
  fi
  python -c 'import cryptography' 2>/dev/null || {
    echo "cryptography still not importable; install python-cryptography first" >&2; exit 1; }

  VENV="$APP_DATA/venv"
  [ -d "$VENV" ] || python -m venv --system-site-packages "$VENV"
  # shellcheck disable=SC1091
  . "$VENV/bin/activate"
  python -m pip install --upgrade pip >/dev/null

  # Pin pip to the system cryptography so it never rebuilds it (Rust).
  CRYPTO_VER="$(python -c 'import importlib.metadata as m; print(m.version("cryptography"))')"
  CONSTRAINTS="$APP_DATA/constraints.txt"
  printf 'cryptography==%s\n' "$CRYPTO_VER" > "$CONSTRAINTS"

  # cffi: 1) already importable, 2) caller-supplied prebuilt wheel,
  # 3) temporary clang build. libffi is a RUNTIME dependency of
  # _cffi_backend.so and is never uninstalled; only clang/pkg-config
  # are temporary. No --no-build-isolation: fresh Python 3.14 venvs
  # lack preinstalled setuptools, so source builds need isolation.
  if python -c 'import cffi' 2>/dev/null; then
    echo "cffi: already importable ($(python -c 'import cffi; print(cffi.__version__)'))"
  elif [ -n "$CFFI_WHEEL" ]; then
    echo "cffi: installing prebuilt wheel $CFFI_WHEEL"
    python -m pip install "$CFFI_WHEEL"
  else
    echo "cffi: no prebuilt wheel given; temporary clang build (libffi stays)"
    if command -v pkg >/dev/null 2>&1 && ! pkg list-installed 2>/dev/null | grep -q "^libffi/"; then
      pkg install -y libffi
    fi
    NEW_PKGS=""
    for p in clang pkg-config; do
      if command -v pkg >/dev/null 2>&1 && ! pkg list-installed 2>/dev/null | grep -q "^$p/"; then
        NEW_PKGS="$NEW_PKGS $p"
      fi
    done
    # shellcheck disable=SC2086
    [ -n "$NEW_PKGS" ] && pkg install -y $NEW_PKGS
    python -m pip install cffi
    if [ "$KEEP_TOOLCHAIN" -eq 0 ] && [ -n "$NEW_PKGS" ]; then
      echo "removing temporary toolchain:$NEW_PKGS (libffi kept: runtime dep)"
      # shellcheck disable=SC2086
      pkg uninstall -y $NEW_PKGS || echo "warning: toolchain cleanup failed; remove manually:$NEW_PKGS" >&2
      # Reclaim LLVM storage for real.
      pkg autoremove -y || true
      pkg clean || true
    fi
  fi
  python -c 'import cffi, cryptography' || { echo "cffi/cryptography import check failed" >&2; exit 1; }
  printf 'cffi==%s\n' "$(python -c 'import cffi; print(cffi.__version__)')" >> "$CONSTRAINTS"

  echo "installing $MUSE_CLI_PIP_SPEC into $VENV (constraints: $CONSTRAINTS)"
  python -m pip install --constraint "$CONSTRAINTS" "$MUSE_CLI_PIP_SPEC"
  BACKEND_CMD="$VENV/bin/muse-cli"
  [ -x "$BACKEND_CMD" ] || { echo "muse-cli entry point not found in venv" >&2; exit 1; }
  echo "backend: $BACKEND_CMD"
fi

# --- persist non-secret config under XDG_CONFIG_HOME --------------------
ENV_FILE="$APP_CONFIG/termux.env"
{
  echo "# opencode-muse-plugin Termux fork — non-secret config only."
  echo "PORT=$PORT"
  echo "OPENCODE_MUSE_PLUGIN_PORT=$PORT"
  echo "OPENCODE_MUSE_PLUGIN_MUSE_CLI=$BACKEND_CMD"
  # Never let muse-bot borrow a desktop Chrome login (it would try
  # `npm i -g agent-browser`) when cookies expire on Termux, and
  # disable update checks (incl. PyPI on the Python fallback).
  echo "MUSE_NO_AUTO_LOGIN=1"
  echo "MUSE_NO_UPDATE_CHECK=1"
  [ "$STRIP_TOOLS" -eq 1 ] && echo "OPENCODE_MUSE_PLUGIN_STRIP_TOOLS=1"
} > "$ENV_FILE"
chmod 600 "$ENV_FILE"

echo
echo "done. config: $ENV_FILE"
echo "serve:  ./serve-termux.sh        # http://127.0.0.1:$PORT/v1"
echo "verify: ./test-local.sh          # offline, stub backend, no live calls"
