#!/data/data/com.termux/files/usr/bin/bash
# test-local.sh — offline verification for the Termux fork.
# Starts the proxy on 127.0.0.1:$TEST_PORT (default 18787) against a
# stub backend CLI generated in a temp dir. No live external calls,
# no real credentials: the bearer token is a throwaway test value.
# Checks: port binding, /health, /v1/models shape + auth, buffered
# completion, tool_calls envelope, --strip-tools, SSE streaming,
# and upstream error propagation (stub failure -> 502).
set -u
cd "$(dirname "$0")"

TEST_PORT="${TEST_PORT:-18787}"
BASE="http://127.0.0.1:$TEST_PORT"
TOKEN="test-token-not-a-secret"
TMP="$(mktemp -d)"
SERVER_PID=""
PASS=0; FAIL=0

cleanup() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

ok()   { PASS=$((PASS+1)); echo "ok   - $1"; }
bad()  { FAIL=$((FAIL+1)); echo "FAIL - $1"; }
check() { # check <name> <expected-substring> <actual>
  case "$3" in *"$2"*) ok "$1" ;; *) bad "$1 (expected '$2' in: $3)" ;; esac
}

command -v node >/dev/null || { echo "node required" >&2; exit 1; }
command -v curl >/dev/null || { echo "curl required: pkg install curl" >&2; exit 1; }
[ -f bin/opencode-muse-plugin.js ] || { echo "run from the fork checkout root" >&2; exit 1; }

# --- stub backend: same argv/JSON surface the plugin spawns -------------
STUB="$TMP/stub-backend.js"
cat > "$STUB" <<'EOF'
#!/usr/bin/env node
const [cmd, ...rest] = process.argv.slice(2);
if (process.env.STUB_FAIL === "1") {
  console.error("stub backend exploded");
  process.exit(3);
}
if (cmd === "session-start") {
  console.log(JSON.stringify({ session_id: "stub-thread" }));
} else if (cmd === "send") {
  const prompt = rest[0] ?? "";
  const reply = prompt.includes("AVAILABLE LOCAL TOOLS")
    ? JSON.stringify({ type: "tool_calls",
        calls: [{ name: "echo_tool", input: { text: "hi" } }] })
    : "stub-ok";
  console.log(JSON.stringify({ sent: true, reply: { text: reply } }));
} else if (cmd === "history") {
  console.log(JSON.stringify({ chat_events: [] }));
} else if (cmd === "watch" || cmd === "raw") {
  if (cmd === "raw") console.log("{}");
} else if (cmd === "threads" || cmd === "status") {
  console.log("[]");
} else {
  console.error(`stub: unknown command ${cmd}`);
  process.exit(2);
}
EOF
chmod +x "$STUB"

start_server() { # start_server [extra serve args...]
  XDG_CONFIG_HOME="$TMP/config" \
  OPENCODE_MUSE_PLUGIN_TOKEN="$TOKEN" \
  OPENCODE_MUSE_PLUGIN_MUSE_CLI="$STUB" \
  OPENCODE_MUSE_PLUGIN_THREAD_ID="stub-thread" \
  OPENCODE_MUSE_PLUGIN_SEND_MODE="wait" \
  OPENCODE_MUSE_PLUGIN_TURN_COLLECT="off" \
  OPENCODE_MUSE_PLUGIN_PROGRESS="off" \
  OPENCODE_MUSE_PLUGIN_TIMEOUT_SECONDS="30" \
  STUB_FAIL="${STUB_FAIL:-0}" \
    node bin/opencode-muse-plugin.js serve --port "$TEST_PORT" "$@" \
    >"$TMP/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    curl -sf "$BASE/health" >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  echo "server did not come up; log:" >&2; cat "$TMP/server.log" >&2
  return 1
}

stop_server() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  wait "$SERVER_PID" 2>/dev/null
  SERVER_PID=""
  sleep 0.3
}

auth=(-H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json")
chat_body='{"model":"muse-desktop","messages":[{"role":"user","content":"ping"}]}'
tools_body='{"model":"muse-desktop","messages":[{"role":"user","content":"use the tool"}],"tools":[{"type":"function","function":{"name":"echo_tool","description":"echo","parameters":{"type":"object","properties":{"text":{"type":"string"}}}}}]}'

# --- phase 1: normal mode ------------------------------------------------
start_server || exit 1

check "health" '"ok":true' "$(curl -s "$BASE/health")"

if command -v ss >/dev/null 2>&1; then
  check "binds 127.0.0.1 only" "127.0.0.1:$TEST_PORT" \
    "$(ss -ltn 2>/dev/null | grep ":$TEST_PORT " || echo missing)"
fi

MODELS="$(curl -s "${auth[@]}" "$BASE/v1/models")"
check "models object=list" '"object":"list"' "$MODELS"
check "models has muse-desktop" '"id":"muse-desktop"' "$MODELS"
check "models requires auth" '401' \
  "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/v1/models")"

check "buffered completion" '"content":"stub-ok"' \
  "$(curl -s "${auth[@]}" -d "$chat_body" "$BASE/v1/chat/completions")"

TOOLS_OUT="$(curl -s "${auth[@]}" -d "$tools_body" "$BASE/v1/chat/completions")"
check "tool_calls envelope" '"finish_reason":"tool_calls"' "$TOOLS_OUT"
check "tool name round-trips" '"name":"echo_tool"' "$TOOLS_OUT"

STREAM_OUT="$(curl -s "${auth[@]}" \
  -d '{"model":"muse-desktop","stream":true,"messages":[{"role":"user","content":"ping"}]}' \
  "$BASE/v1/chat/completions")"
check "SSE content chunk" 'stub-ok' "$STREAM_OUT"
check "SSE terminates with [DONE]" 'data: [DONE]' "$STREAM_OUT"

check "bad messages -> 400" '400' \
  "$(curl -s -o /dev/null -w '%{http_code}' "${auth[@]}" -d '{"messages":[]}' "$BASE/v1/chat/completions")"
stop_server

# --- phase 2: --strip-tools ----------------------------------------------
start_server --strip-tools || exit 1
STRIP_OUT="$(curl -s "${auth[@]}" -d "$tools_body" "$BASE/v1/chat/completions")"
check "strip-tools: plain text reply" '"content":"stub-ok"' "$STRIP_OUT"
check "strip-tools: finish_reason stop" '"finish_reason":"stop"' "$STRIP_OUT"
stop_server

# --- phase 3: upstream failure propagates as 502 --------------------------
STUB_FAIL=1 start_server || exit 1
ERR_OUT="$(curl -s -w '\n%{http_code}' "${auth[@]}" -d "$chat_body" "$BASE/v1/chat/completions")"
check "backend failure -> 502" '502' "$ERR_OUT"
check "error message propagated" 'stub backend exploded' "$ERR_OUT"
stop_server

echo
echo "pass=$PASS fail=$FAIL"
[ "$FAIL" -eq 0 ]
