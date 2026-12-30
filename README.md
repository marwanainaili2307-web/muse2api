# muse2api

Portable packaging fork of
[chemseddine201/opencode-muse-plugin](https://github.com/chemseddine201/opencode-muse-plugin)
(MIT, based on upstream `1d23512` / 0.10.1). It serves your personal
Muse agent as a local OpenAI-compatible endpoint on
`http://127.0.0.1:18787/v1` — loopback only, bearer-token guarded —
on **Termux (Android aarch64), standard Linux/Docker/VMs, and macOS**.

Differences from upstream: default port **18787** (8787 collides on
the target device), `PORT` env fallback, `serve --strip-tools`,
`serve --backend <cmd>`, and a portable installer whose default
backend is the pure-Node [muse-bot](https://github.com/OpenSWE/muse-bot)
CLI — no Python `cryptography`/`cffi` compiler chain. Antigravity
hooks stay opt-in and are never enabled by the installer.
See `AUDIT.md` for the compatibility audit and
`patches/portable-defaults.patch` for the exact diff vs upstream.

## Install

Termux:

```bash
pkg install -y git nodejs curl
git clone https://github.com/marwanainaili2307-web/muse2api.git
cd muse2api
./install.sh
```

Linux / Docker / VM / macOS (Node >= 24, git, curl):

```bash
git clone https://github.com/marwanainaili2307-web/muse2api.git
cd muse2api
./install.sh
```

Options: `./install.sh --strip-tools`, `./install.sh --port 18787`,
or the Python fallback `./install.sh --backend python`
(Termux: prebuilt `python-cryptography` + venv; Linux/macOS: plain
venv + wheels — see `AUDIT.md`). The installer auto-detects Termux
(`$TERMUX_VERSION` / `$PREFIX`); `pkg` steps run only there.

## Auth: import cookies via stdin (never `auth export`)

`auth export` borrows a desktop Chrome login and may try to install
`agent-browser` — do not use it headless. Import your own login
material instead (the installer sets `MUSE_NO_AUTO_LOGIN=1` and
`MUSE_NO_UPDATE_CHECK=1` in `muse2api.env` so an expired cookie can
never trigger that path):

```bash
~/.local/share/muse2api/muse-bot/node_modules/.bin/muse-bot auth import < ~/cookies.txt
# or paste via stdin:
cat ~/cookies.txt | ~/.local/share/muse2api/muse-bot/node_modules/.bin/muse-bot auth import -
```

## Verify offline, then serve

```bash
./test-local.sh   # stub backend, no live calls; must end pass=N fail=0
./serve.sh        # http://127.0.0.1:18787/v1  (Ctrl+C to stop)
```

Add `--strip-tools` when a client's tool schemas fail upstream
(tools are dropped before they reach the prompt):

```bash
./serve.sh --strip-tools
```

## Client config

- **Base URL:** `http://127.0.0.1:18787/v1`
- **Model ID:** `muse-desktop`
- **API key / Bearer token:** contents of
  `~/.config/opencode-muse-plugin/token`
  (or `$XDG_CONFIG_HOME/opencode-muse-plugin/token`; generated on
  first serve, mode 0600 — keep it private, it spends your quota)

```json
{
  "baseURL": "http://127.0.0.1:18787/v1",
  "apiKey": "<contents of ~/.config/opencode-muse-plugin/token>",
  "model": "muse-desktop"
}
```

Smoke test:

```bash
curl -s http://127.0.0.1:18787/v1/models \
  -H "Authorization: Bearer $(cat ~/.config/opencode-muse-plugin/token)"
```

## Notes

- Non-secret config lives in
  `~/.config/opencode-muse-plugin/muse2api.env`
  (`PORT`, backend command, `MUSE_NO_AUTO_LOGIN=1`,
  `MUSE_NO_UPDATE_CHECK=1`).
- Streaming is buffered-then-SSE; tool calls use the upstream
  strict-JSON envelope protocol. Attachments are rejected (400).
- Upstream README/docs: see the original repo above. License: MIT
  (see `LICENSE`), same as upstream.
