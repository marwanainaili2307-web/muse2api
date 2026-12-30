// CLI surface for opencode-muse-plugin: package/model constants, argument
// parsing, help text, and default paths. Pure definitions — no I/O.
import { homedir } from "node:os";
import { join } from "node:path";

export const PACKAGE_NAME = "opencode-muse-plugin";
export const MODEL_REF = "opencode-muse-plugin/muse-desktop";

const MUSE_CLI_INSTALL = {
  win32: {
    label: "Windows (PowerShell)",
    display: "irm https://raw.githubusercontent.com/nikships/muse-cli/main/install.ps1 | iex",
    file: "powershell.exe",
    args: ["-NoProfile", "-Command", "irm https://raw.githubusercontent.com/nikships/muse-cli/main/install.ps1 | iex"],
  },
  default: {
    label: "macOS/Linux (bash)",
    display: "curl -fsSL https://raw.githubusercontent.com/nikships/muse-cli/main/install.sh | bash",
    file: "bash",
    args: ["-c", "curl -fsSL https://raw.githubusercontent.com/nikships/muse-cli/main/install.sh | bash"],
  },
};

export function museCliInstallCommand(platform = process.platform) {
  return MUSE_CLI_INSTALL[platform] ?? MUSE_CLI_INSTALL.default;
}

export function parseArgs(argv) {
  const opts = { command: "install", dryRun: false, yes: false, configPath: null, pluginEntry: null, help: false, port: null, editors: null, withAntigravity: false, noAntigravity: false, extendAntigravity: false, extendPort: null, subagentsShape: false, host: null, rotateToken: false, computerUse: false, computerUseHost: null, computerUsePort: null, computerUseArgs: [], logPath: null, extensionsDir: null, copyFallback: false, stripTools: false, backend: null };
  const args = [...argv];
  if (args[0] && !args[0].startsWith("-")) {
    opts.command = args.shift();
  }
  // computer-use helper: everything after the command is its own
  // argv (ping | exec "<cmd>" | read "<path>"), passed through raw
  // so commands containing flags survive untouched.
  if (opts.command === "computer-use") {
    opts.computerUseArgs = args;
    return opts;
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--yes" || a === "-y") opts.yes = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--config") opts.configPath = args[++i] ?? null;
    else if (a.startsWith("--config=")) opts.configPath = a.slice("--config=".length);
    else if (a === "--plugin-entry") opts.pluginEntry = args[++i] ?? null;
    else if (a.startsWith("--plugin-entry=")) opts.pluginEntry = a.slice("--plugin-entry=".length);
    else if (a === "--port") opts.port = Number(args[++i]);
    else if (a.startsWith("--port=")) opts.port = Number(a.slice("--port=".length));
    else if (a === "--strip-tools") opts.stripTools = true;
    else if (a === "--backend") opts.backend = args[++i] ?? null;
    else if (a.startsWith("--backend=")) opts.backend = a.slice("--backend=".length);
    else if (a === "--editors") opts.editors = (args[++i] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    else if (a.startsWith("--editors=")) opts.editors = a.slice("--editors=".length).split(",").map((x) => x.trim()).filter(Boolean);
    else if (a === "--with-antigravity") opts.withAntigravity = true;
    else if (a === "--extend-antigravity") opts.extendAntigravity = true;
    else if (a === "--extend-port") opts.extendPort = Number(args[++i]);
    else if (a.startsWith("--extend-port=")) opts.extendPort = Number(a.slice("--extend-port=".length));
    else if (a === "--no-antigravity") opts.noAntigravity = true;
    else if (a === "--subagents-shape") opts.subagentsShape = true;
    else if (a === "--host") opts.host = args[++i] ?? null;
    else if (a.startsWith("--host=")) opts.host = a.slice("--host=".length);
    else if (a === "--rotate-token") opts.rotateToken = true;
    else if (a === "--computer-use" || a === "--use-computer") opts.computerUse = true;
    else if (a === "--computer-use-host") opts.computerUseHost = args[++i] ?? null;
    else if (a.startsWith("--computer-use-host=")) opts.computerUseHost = a.slice("--computer-use-host=".length);
    else if (a === "--computer-use-port") opts.computerUsePort = Number(args[++i]);
    else if (a.startsWith("--computer-use-port=")) opts.computerUsePort = Number(a.slice("--computer-use-port=".length));
    else if (a === "--copy-fallback") opts.copyFallback = true;
    else if (a === "--extensions-dir") opts.extensionsDir = args[++i] ?? null;
    else if (a.startsWith("--extensions-dir=")) opts.extensionsDir = a.slice("--extensions-dir=".length);
    else if (a === "--log") opts.logPath = args[++i] ?? null;
    else if (a.startsWith("--log=")) opts.logPath = a.slice("--log=".length);
    else throw new Error(`Unknown argument: ${a} (try --help)`);
  }
  return opts;
}

export const HELP = `opencode-muse-plugin — use your personal muse.ai agent as a model in OpenCode

Usage:
  npx opencode-muse-plugin [install] [options]
  npx opencode-muse-plugin update [options]
  npx opencode-muse-plugin doctor
  npx opencode-muse-plugin restore-antigravity [options]
  npx opencode-muse-plugin serve-extend [--computer-use] [options]
  npx opencode-muse-plugin serve [--computer-use] [options]
  npx opencode-muse-plugin pc-agent [options]   (optional, opt-in)
  npx opencode-muse-plugin computer-use <status|token-path|ping|exec|read> [args]
  npx opencode-muse-plugin install-panel [--dry-run] [--extensions-dir <path>] [--copy-fallback]
  opencode-muse-plugin [install] [options]

Options:
  --dry-run            Print what would happen; change and run nothing.
  --yes, -y            Allow running the muse-cli remote install script if
                       muse-cli is missing. Without this flag the installer
                       only prints the command for you to run yourself.
  --config <path>      OpenCode config file to edit
                       (default: ~/.config/opencode/opencode.jsonc).
  --plugin-entry <v>   Plugin entry to write instead of a copied local folder,
                       e.g. --plugin-entry opencode-muse-plugin to use the
                       published npm package name (OpenCode fetches it).
  --port <n>           Local proxy port (default 18787, env
                       OPENCODE_MUSE_PLUGIN_PORT or PORT).
  --strip-tools        With serve: drop client tools/tool_choice before
                       they reach the prompt (env
                       OPENCODE_MUSE_PLUGIN_STRIP_TOOLS=1).
  --backend <cmd>      With serve: CLI backend command/path (default
                       muse-cli, env OPENCODE_MUSE_PLUGIN_MUSE_CLI).
  --editors <list>     Comma list to auto-link: opencode,editor,continue
                       (default: all — each only if detected on your machine).
                       Including "antigravity" here is an explicit opt-in to
                       writing its gateway config (see --with-antigravity).
  --with-antigravity   Explicitly opt in to writing Antigravity's gateway
                       config (~/.gemini/config/config.json). WARNING:
                       gateway mode routes ALL Antigravity inference to the
                       local proxy and disables Google sign-in/models.
                       Without this flag a default install NEVER writes
                       there, even when Antigravity is detected; it also
                       cleans up gateway damage left by older versions.
  --extend-antigravity Explicitly opt in to EXTEND mode: Muse Desktop
                       appears ALONGSIDE Antigravity's existing models
                       (native models/default untouched) via a local
                       unofficial Cloud Code proxy. Sets jetski.cloudCodeUrl
                       in Antigravity IDE settings.json and hub env
                       CLOUD_CODE_URL (previous values backed up first).
                       WARNING: unofficial interception of Antigravity's
                       internal API; Google's terms may not allow it and
                       your account could be suspended. The extend proxy
                       must be running while Antigravity is open:
                         npx opencode-muse-plugin serve-extend
                       Undo with restore-antigravity. Mutually exclusive
                       with --with-antigravity.
  --extend-port <n>    Extend proxy port (default 8788,
                       env OPENCODE_MUSE_PLUGIN_EXTEND_PORT).
  --no-antigravity     Never write Antigravity's gateway config (snippet only).
                       This is already the default; the flag only overrides an
                       explicit --editors ...,antigravity.
  --help, -h           Show this help.

Other commands:
  doctor --subagents-shape
                       Print only the redacted shape (keys/types/lengths,
                       no values) of the raw subagents.list/status
                       routes. Run while a subagent turn runs.
  doctor               Read-only health checks: Node, muse-cli presence/
                       version/login, OpenCode, discovered models, and
                       Antigravity mode (untouched/extend/gateway), each
                       with timing and an exact fix command. Changes
                       nothing and prints no credentials.
  update [options]     Check npm for a newer version; if one exists, install
                       it and re-link all editors. If already current,
                       re-runs install to refresh editor links. Accepts the
                       same options as install (forwarded).
  serve [--port <n>] [--computer-use]
                       Start the local OpenAI-compatible proxy on 127.0.0.1
                       (GET /v1/models, POST /v1/chat/completions).
  serve-extend [--computer-use]
                       Start BOTH the OpenAI proxy and the Antigravity
                       extend proxy (127.0.0.1). Required while Antigravity
                       uses --extend-antigravity. Accepts --port and
                       --extend-port. Prints safe request logs
                       (method/path/status/upstream/native count only).
  --log <path>         With serve / serve-extend: append safe per-turn
                       counters (watchSpawns, historyReads,
                       collectedReplies, closedBy; numbers only, no
                       tokens/bodies) to this file, so a turn can be
                       diagnosed from a file, not terminal copy-paste.
  --computer-use       With serve / serve-extend ONLY: also start the
                       optional pc-agent command server IN THE SAME
                       process, so one command runs everything and
                       Ctrl+C stops everything. Alias: --use-computer.
                       Opt-in: without this flag serve never starts it.
                       Host/port automatic (Tailscale else 127.0.0.1;
                       8790 or next free, printed); override only if
                       needed with --computer-use-host <private-ip> /
                       --computer-use-port <n>. Same token, same
                       warnings as pc-agent below: the token is full
                       remote code execution; private network only.
  pc-agent [--host <ip>] [--port <n>] [--rotate-token]
                       OPTIONAL, opt-in only: start a small authenticated
                       command server on THIS computer so your Muse can
                       run commands here over your private network
                       (DevTools/browser work, files, logs, tests).
                       Never started by install, nor by serve/serve-extend
                       without --computer-use; the plugin works
                       fully without it. Host/port automatic by
                       default (Tailscale if present, else 127.0.0.1;
                       port 8790 or next free, printed at startup);
                       --host accepts only loopback/private/Tailscale
                       addresses, never 0.0.0.0 or a public IP. The
                       per-install token (config dir, mode 0600) is full
                       remote code execution: keep it private, never
                       port-forward, Ctrl+C stops. Every command is
                       logged visibly in this terminal. See README
                       "Optional PC-agent server" for the full guide.
  computer-use <status|token-path|ping|exec|read> [args]
                       Local helper for the paired pc-agent above.
                       Pairing is automatic: starting pc-agent (or
                       serve --computer-use) writes a discovery file
                       (host/port/token-file path, never the token)
                       in the config dir, and the model prompt is
                       told the endpoint + helper automatically.
                       This helper reads pairing + token files on
                       THIS machine and makes the authenticated
                       request — the assistant/model only calls it
                       and never sees or handles the raw token, and
                       the owner never hands the token over.
                         computer-use status   (fixed token path
                           + fingerprint, never the value; works
                           while the server is stopped)
                         computer-use ping
                         computer-use exec "<command>"
                         computer-use read "<path>"
  install-panel [--dry-run] [--extensions-dir <path>] [--copy-fallback]
                       Install the Muse Panel progress extension
                       (panel-extension/) into every detected editor
                       (Antigravity first) through that editor's own
                       command-line tool (--install-extension), then
                       confirm the editor lists it. No manual copy:
                       when the tool is missing or fails, the exact
                       one-line command to run is printed and
                       nothing is copied. --copy-fallback copies and
                       registers the folder instead (a previous
                       install is backed up, never deleted).
                       --extensions-dir installs into that folder
                       by copy + registration (no editor tool).
                       The panel starts no server. Restart the
                       editor afterwards; the Muse icon is in the
                       secondary side bar (activity bar on older
                       editors) and the bottom panel.
  restore-antigravity  Undo BOTH Antigravity modes: remove this plugin's
                       extend setting (jetski.cloudCodeUrl, restoring any
                       previous value) and its gateway section/model entries
                       from ~/.gemini/config/config.json (e.g. written by an
                       older version), restoring models.defaultModelId from
                       a timestamped backup when available. Only what this
                       plugin added is removed; other config/models stay.
                       Accepts --port <n> and --dry-run.
`;

export function defaultConfigPath(env = process.env, home = homedir()) {
  const base = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(base, "opencode", "opencode.jsonc");
}
