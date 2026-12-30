# Termux packaging & compatibility audit — opencode-muse-plugin

Date: 2026-12-30. Target: Android 11, aarch64, Termux (not PRoot),
Python 3.14.11, Node v24.24.0, ~4 GB free; loopback 8080/8787/8765 taken.

## Version drift (read first)

- **Observed:** `chemseddine201/opencode-muse-plugin` main is
  `1d23512` (2026-12-28), `package.json` version **0.10.1**, MIT,
  `engines.node >=18`, and **zero runtime dependencies** — the plugin
  itself is pure JS and needs no compiler on Termux.
- **Observed:** npm still serves **0.8.6** (exports list is smaller:
  no `./doctor`, `./pc-agent`, `./panel-*`). The 0.8.6 tarball was
  not unpacked in this audit (execution-risk hold on the fetched
  content), so line numbers below are **main/0.10.1** and the patch
  in `patches/` is cut against main. Re-check context before
  applying it to a 0.8.6 tree; the touched files
  (`local-config.js`, `proxy.js`, `installer-cli.js`,
  `installer-main.js`) all exist in 0.8.6's export surface.
- **Inferred:** 0.8.6 predates the "instant loop" (default in
  0.10.1; the blocking `send --wait` path is labelled "0.9.2
  behaviour" in `src/send-wait-legacy.js:1-6`), so 0.8.6 most likely
  uses blocking send + history polling and may not spawn `watch`.
  Unverified until the tarball is inspected.

## How the plugin talks to its backend (Observed, main)

Subprocess only, `shell:false`, argv arrays (`src/muse-process.js:41-52`
spawn spec, `:54-112` runOnce with timeout/abort/process-group kill).
Command is pluggable already: `options.command ?? museCliPath ??
OPENCODE_MUSE_PLUGIN_MUSE_CLI ?? "muse-cli"` (`src/muse-cli.js:27`).

Exact invocations:

| Call | Where | Output contract |
|---|---|---|
| `session-start --title "<title> <date>"` | `src/muse-cli.js:109` | JSON, session id found by recursive key search (`src/core.js:307-325`) |
| `send <text> [--thread <id>] --wait <s>` (chunks, then final) | `src/muse-cli.js:169`, `src/turn-loop.js:154-155`, `src/send-wait-legacy.js:229` | JSON `{sent, reply:{text}}` (`src/core.js:300-305`); payload validated in `send-ack.js` |
| `history [--thread <id>] --raw --limit <n>` | `src/turn-source.js:27-28`, `src/send-wait-legacy.js:193-194` | Raw history JSON (`chat_events[]` shape assumed by progress/history parsers) |
| `watch [--thread <id>] --timeout <s> --n 1000000 --all` | `src/turn-source.js:117-118`, `src/send-wait-legacy.js:156-159` | NDJSON rows on stdout, `event` field drives history re-reads; stderr drained, never logged |
| `raw subagents.list` (legacy mode, best-effort) | `src/send-wait-legacy.js:77` | JSON; any failure is silent |

Parsing: `parseJsonOutput` (`src/muse-process.js:119-139`) trims
stdout, falls back to the first `{...}` block if a banner precedes
JSON, and on non-zero exit / unparseable output throws with the
first 600 chars of stderr (auth-looking text gets a re-login hint).
Long prompts are chunked at 10,000 chars across sequential `send`
calls because the text rides argv, not stdin (`src/muse-cli.js:150-185`).

## OpenAI-compatible `/v1` surface (Observed, `src/proxy.js`)

- Binds **127.0.0.1 only** (`proxy.js:384`), bearer token required on
  every `/v1/*` route (`proxy.js:44-51, 300-302`); `/health` is
  unauthenticated and returns ok/model ids (`proxy.js:296-299`).
- `GET /v1/models` (`proxy.js:304-313`): `{object:"list", data:[{id,
  object:"model", created:0, owned_by:"opencode-muse-plugin", name}]}`.
  Default model id `muse-desktop` (`src/models.js:20`).
- `POST /v1/chat/completions` (`proxy.js:330-348`): messages/tools/
  tool_choice converted at `proxy.js:56-119`; tool results and prior
  `tool_calls` in history are serialized into the prompt snapshot
  (`src/core.js:10-35, 61-72`).
- **Tools are prompt-level, not native:** schemas are embedded in the
  prompt with a strict-JSON envelope protocol
  (`{"type":"tool_calls","calls":[...]}` / `{"type":"text",...}`,
  `src/core.js:85-160`), and the reply is parsed/validated against
  the declared tool names with argument-alias repair
  (`src/core.js:230-298`). Unknown tools or unparseable replies
  degrade to plain text, never invented execution.
  `OPENCODE_MUSE_PLUGIN_TOOL_CALLS=off` already disables this
  (`src/muse-cli.js:85`); the fork patch adds per-serve
  `--strip-tools` so schemas never enter the prompt at all.
- **Streaming is buffered-then-SSE:** headers + role chunk go out
  immediately, heartbeat comments + `reasoning_content` progress
  while the turn runs, then the completed reply is emitted in
  2,000-char content chunks (or one tool_calls chunk), finish chunk,
  `data: [DONE]` (`proxy.js:188-262`). Errors after headers are an
  SSE error frame; errors before headers are HTTP 502
  (`proxy.js:349-355`). Attachments are rejected with 400 before
  anything is sent (`proxy.js:74-82`).

## Host/port configuration (Observed)

- Default port **8787** (`src/local-config.js:11`) — collides on the
  target device. `--port` is parsed (`src/installer-cli.js:50-51`)
  and threaded to `startProxy` (`src/installer-main.js:151-156`).
- **Bug:** `startProxy` calls `proxyPort(env, options.port ??
  DEFAULT_PORT)` (`src/proxy.js:373`), so the override is never
  undefined and `OPENCODE_MUSE_PLUGIN_PORT` is shadowed on the serve
  path. Plain `PORT` is not read anywhere.
- Token/config dir already honours `XDG_CONFIG_HOME`
  (`src/local-config.js:13-16`), token file mode 0600.
- Fork patch: default **18787**, `--port` > `OPENCODE_MUSE_PLUGIN_PORT`
  > `CHEMSEDDINE201_PORT` > `PORT` > 18787, shadowing bug fixed,
  bind stays 127.0.0.1.

## Backend comparison: can Python be avoided? (Observed)

### OpenSWE/muse-bot 1.0.3 (MIT) — yes, drop-in

- `package.json`: `engines.node >=24` (target has v24.24.0 ✓),
  runtime deps only `@bufbuild/protobuf`, `commander`,
  `noise-c.wasm`, `ws` — **no node-gyp/napi/native addons**; Noise
  runs as WASM (`src/noise.ts:6,33-38`). Dev-only tooling
  (tsup/typescript/vitest/biome) is not installed with `--omit=dev`.
  The PyPI wheel in `pyproject.toml` wraps a bun-compiled binary —
  not needed on Termux; use the npm package.
- CLI surface matches what the plugin spawns, JSON on stdout /
  NDJSON for watch (`src/cli.ts:2`): `auth export|import`
  (`cli.ts:76,91`), `status` (`:106`), `threads` (`:121`),
  `history --thread --limit --raw` (`:151-165`), `send <text>
  --thread --wait` returning `{sent, stream, reply:{seq, role,
  message_id, text}}` (`:167-205`, `src/chat.ts:17-25`),
  `watch --timeout --n --all --thread` NDJSON (`cli.ts:206-243`),
  `session-start --title` returning `{session_id, title}` (`:360-380`).
  That is exactly the plugin's contract above, so
  `OPENCODE_MUSE_PLUGIN_MUSE_CLI=<path-to-muse-bot>` (or the patch's
  `--backend`) swaps it in with no plugin code change.
- Caveats: `watch` rows are reduced to `{event, seq, display_text|
  content|text|activity_text|status}` truncated to 300 chars
  (`cli.ts:228-238`) — progress detail degrades, turn completion
  still comes from history re-reads. `auth export` borrows a
  desktop Chrome/ego login (`src/auth.ts:103-284`) and will try to
  install `agent-browser` — **do not use it on Termux**; use
  `auth import <file>` / stdin (`cli.ts:91-99`). Config honours
  `XDG_CONFIG_HOME` (`src/auth.ts:23-25`). Whether `ws` +
  `noise-c.wasm` run cleanly under Termux Node 24 aarch64 is
  **Unverified** until tested on device (no native code, so
  expected to work).

### joutvhu/muse-assistant 0.1.1 (MIT) — no, not without an adapter

- Runtime deps include **`impit`** (`package.json:35`), a Rust napi
  binding; its lockfile platform packages cover only
  darwin/linux-gnu/linux-musl/win32 (`package-lock.json:1176-1195`) —
  **no android-arm64 build**, so on Termux (Node platform `android`)
  the native binding will be missing at runtime. **Inferred** from
  the lockfile; not device-tested.
- CLI surface does not match the plugin: `ask` not `send`,
  `history --session` not `--thread`, `watch --max/--timeout <ms>`,
  `session start` not `session-start`, human text by default with
  `--json` opt-in (`src/cli/index.ts:183,211,315,339`). It would
  need a translation shim plus the impit problem solved. Not
  recommended for this fork.

### Python muse-cli (current blocker, Reported by user)

`cryptography` needs Rust/maturin unless Termux's prebuilt
`python-cryptography` is exposed via `--system-site-packages`;
`cffi` needs `aarch64-linux-android-clang`. The installer's
`--backend python` path handles both (prebuilt pkg + constraints pin
so pip never rebuilds cryptography; cffi via existing import →
caller-supplied wheel → temporary clang+libffi with cleanup), but
the Node backend makes the whole chain unnecessary.

## Scaffold in this folder

- `patches/termux-defaults.patch` — port 18787 + `PORT` fallback +
  env-shadowing fix, `serve --strip-tools`, `serve --backend <cmd>`.
  Antigravity code untouched, still opt-in.
- `install-termux.sh` — checks Termux/arch/Node, installs muse-bot
  (default) or Python muse-cli into XDG data dirs, writes non-secret
  `termux.env` under `XDG_CONFIG_HOME`, refuses nothing silently.
  No credentials handled, no Antigravity hooks.
- `serve-termux.sh` — sources `termux.env`, serves on 127.0.0.1:18787.
- `test-local.sh` — offline stub-backend verification (binding,
  models shape/auth, buffered + tool_calls + strip-tools + SSE,
  502 error propagation). No live calls.
- `.gitignore` — configs/logs/venv/node_modules/token excluded.

## Gaps — needs live Termux aarch64 verification

1. npm 0.8.6 tree vs main/0.10.1: patch context + whether 0.8.6
   spawns `watch` (tarball not unpacked in this audit).
2. `muse-bot@1.0.3` install + `ws`/`noise-c.wasm` runtime on Termux
   Node v24.24.0 aarch64; `auth import` with real login material
   (user's own step, never scripted here).
3. End-to-end turn through muse-bot: `send --wait 1` dispatch-ack +
   history confirmation timing on device; watch-row reduction
   effect on progress/completion.
4. Python path only if chosen: `python-cryptography` version vs
   muse-cli's pin, cffi wheel availability for cp314-android, and
   the exact PyPI spec for `muse-cli` (`MUSE_CLI_PIP_SPEC`).
5. Port 18787 free on device at serve time (installer warns,
   `test-local.sh` proves binding).
