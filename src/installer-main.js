// CLI dispatch for opencode-muse-plugin: install / update / serve /
// serve-extend / restore-antigravity. Thin routing over installer.js and
// antigravity-install.js; no install logic of its own.
import { HELP, parseArgs } from "./installer-cli.js";
import { restoreAntigravity } from "./antigravity-install.js";
import { install } from "./installer.js";

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  if (opts.logPath) process.env.OPENCODE_MUSE_PLUGIN_DEBUG_LOG = opts.logPath;
  if (opts.help || opts.command === "help") {
    console.log(HELP);
    return 0;
  }
  if (opts.command === "doctor") {
    const { runDoctor, formatDoctorReport, runSubagentsShape } =
      await import("./doctor.js");
    if (opts.subagentsShape) {
      const shape = runSubagentsShape({});
      console.log(shape.text);
      return shape.ok ? 0 : 1;
    }
    const report = runDoctor({});
    console.log(formatDoctorReport(report));
    return report.ok ? 0 : 1;
  }
  if (opts.command === "pc-agent") {
    return pcAgentMain(opts);
  }
  if (opts.command === "computer-use") {
    const { runComputerUse } = await import("../server/client.js");
    return runComputerUse(opts.computerUseArgs ?? []);
  }
  if (opts.command === "install-panel") {
    try {
      const { installPanel } = await import("./panel-install.js");
      const result = installPanel({ dryRun: opts.dryRun,
        extensionsDir: opts.extensionsDir ?? undefined,
        copyFallback: opts.copyFallback });
      if (result.failures?.length) {
        console.error(`Not installed into: ${result.failures
          .map((f) => f.editor).join(", ")} (command printed above).`);
      }
      return 0;
    } catch (e) {
      console.error(`Panel install failed: ${e.message}`);
      return 1;
    }
  }
  if (opts.command === "serve") {
    return serveMain(opts);
  }
  if (opts.command === "serve-extend") {
    return serveExtendMain(opts);
  }
  if (opts.command === "restore-antigravity") {
    try {
      restoreAntigravity({ port: opts.port ?? undefined, extendPort: opts.extendPort ?? undefined, dryRun: opts.dryRun });
      return 0;
    } catch (e) {
      console.error(`Restore failed: ${e.message}`);
      return 1;
    }
  }
  if (opts.command === "update") {
    try {
      const { runUpdate } = await import("./update.js");
      const result = await runUpdate(opts, {
        installFn: (o) => install({ ...o, checkUpdates: false }),
      });
      return result.error ? 1 : 0;
    } catch (e) {
      console.error(`Update failed: ${e.message}`);
      return 1;
    }
  }
  if (opts.command !== "install") {
    console.error(`Unknown command: ${opts.command} (supported: install, update, doctor, serve, serve-extend, pc-agent, computer-use, install-panel, restore-antigravity; try --help)`);
    return 2;
  }
  try {
    install({ ...opts, checkUpdates: true });
    return 0;
  } catch (e) {
    console.error(`Install failed: ${e.message}`);
    return 1;
  }
}

function logPcAgent(agent) {
  console.log(`pc-agent listening on http://${agent.host}:${agent.port} (optional, opt-in)`
    + `${agent.hostAuto || agent.portAuto ? " [host/port automatic]" : ""}`);
  console.log(`Token file: ${agent.tokenPath} (fingerprint ${agent.fingerprint}; keep the token private)`);
  if (agent.pairingPath) {
    console.log(`Pairing file: ${agent.pairingPath} (automatic; endpoint + token-file path only, no token)`);
    console.log("Assistant pairs automatically via: npx opencode-muse-plugin computer-use ping");
  }
  console.log("WARNING: the token is full remote code execution as your user.");
  console.log("Private network only (loopback/LAN/Tailscale); never port-forward. Ctrl+C to stop.");
  console.log("Every command will be logged visibly below.");
}

/**
 * Opt-in only: start the pc-agent server in this same process when
 * --computer-use was given to serve/serve-extend. Without the flag
 * returns null and starts nothing. Host/port automatic unless
 * --computer-use-host/--computer-use-port override them.
 */
export async function maybeStartComputerUse(opts, overrides = {}) {
  if (!opts?.computerUse) return null;
  const startPcAgent = overrides.startPcAgent
    ?? (await import("./pc-agent.js")).startPcAgent;
  const agent = await startPcAgent({
    host: opts.computerUseHost ?? undefined,
    port: opts.computerUsePort ?? undefined,
    rotateToken: opts.rotateToken,
    env: overrides.env,
    home: overrides.home,
    log: overrides.log,
  });
  if (!overrides.quiet) logPcAgent(agent);
  return agent;
}

/** Close HTTP servers (proxy/extend/pc-agent) together. */
export async function closeServers(servers) {
  await Promise.all((servers ?? []).filter(Boolean).map((entry) => {
    const server = entry.server ?? entry;
    try { server.closeAllConnections?.(); } catch { /* already closed */ }
    return new Promise((resolve) => {
      try { server.close(() => resolve()); } catch { resolve(); }
    });
  }));
}

// One Ctrl+C stops the combined process: close every server, then exit.
function installShutdown(servers) {
  process.once("SIGINT", async () => {
    console.log("\nStopping...");
    await closeServers(servers);
    process.exit(0);
  });
}

async function serveMain(opts) {
  const { startProxy } = await import("./proxy.js");
  const { MODEL_ID } = await import("./core.js");
  let proxy;
  try {
    proxy = await startProxy({
      port: opts.port ?? undefined,
      providerOptions: {
        ...(opts.stripTools ? { stripTools: true } : {}),
        ...(opts.backend ? { command: opts.backend } : {}),
      },
    });
    const { port, tokenPath } = proxy;
    console.log(`opencode-muse-plugin proxy listening on http://127.0.0.1:${port}/v1`);
    console.log(`Model: ${MODEL_ID}  |  Auth: Bearer token from ${tokenPath ?? "OPENCODE_MUSE_PLUGIN_TOKEN"}`);
    console.log("Localhost only. Keep the token private; Ctrl+C to stop.");
    const agent = await maybeStartComputerUse(opts);
    if (agent) installShutdown([proxy, agent]);
    import("./update.js")
      .then(({ checkForUpdateNotice }) => checkForUpdateNotice({}))
      .catch(() => {});
    return 0; // server keeps the process alive
  } catch (e) {
    if (proxy) await closeServers([proxy]);
    console.error(`Failed to start proxy${opts.computerUse ? " + pc-agent" : ""}: ${e.message}`);
    return 1;
  }
}

async function serveExtendMain(opts) {
  const { startProxy } = await import("./proxy.js");
  const { startExtendProxy } = await import("./antigravity-extend.js");
  const { MODEL_ID } = await import("./core.js");
  let proxy;
  let extend;
  try {
    proxy = await startProxy({ port: opts.port ?? undefined });
    extend = await startExtendProxy({
      token: proxy.token, proxyPort: proxy.port, port: opts.extendPort ?? undefined,
    });
    console.log(`opencode-muse-plugin proxy listening on http://127.0.0.1:${proxy.port}/v1`);
    console.log(`Antigravity extend proxy listening on http://127.0.0.1:${extend.port} (model: ${MODEL_ID})`);
    console.log("Native Antigravity models are forwarded to Google untouched;");
    console.log("only Muse Desktop requests go to your personal Muse via muse-cli.");
    console.log("Localhost only. Keep this running while Antigravity is open; Ctrl+C to stop.");
    console.log("Safe request logs below: method/path/status/upstream/native count/catalog counts only; no tokens or bodies.");
    console.log("Undo extend mode with: npx opencode-muse-plugin restore-antigravity");
    const agent = await maybeStartComputerUse(opts);
    if (agent) installShutdown([proxy, extend, agent]);
    import("./update.js")
      .then(({ checkForUpdateNotice }) => checkForUpdateNotice({}))
      .catch(() => {});
    return 0; // servers keep the process alive
  } catch (e) {
    await closeServers([proxy, extend]);
    console.error(`Failed to start extend proxies${opts.computerUse ? " + pc-agent" : ""}: ${e.message}`);
    return 1;
  }
}

async function pcAgentMain(opts) {
  const { startPcAgent } = await import("./pc-agent.js");
  try {
    const agent = await startPcAgent({
      host: opts.host ?? undefined,
      port: opts.port ?? undefined,
      rotateToken: opts.rotateToken,
    });
    logPcAgent(agent);
    installShutdown([agent]); // Ctrl+C closes + removes pairing file
    return 0; // server keeps the process alive
  } catch (e) {
    console.error(`Failed to start pc-agent: ${e.message}`);
    return 1;
  }
}
