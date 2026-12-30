// Local per-user state for opencode-muse-plugin: the proxy bearer token.
// Stored in the user's config directory (never in the repo/package), mode
// 0600 where the OS supports it. The token only guards the localhost proxy
// so other local apps cannot spend your Muse quota; muse.ai auth itself
// stays entirely inside muse-cli.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 18787;

export function appConfigDir(env = process.env, home = homedir()) {
  const base = env.XDG_CONFIG_HOME || join(home, ".config");
  return join(base, "opencode-muse-plugin");
}

export function tokenPath(env = process.env, home = homedir()) {
  return join(appConfigDir(env, home), "token");
}

export function readToken(env = process.env, home = homedir()) {
  if (env.OPENCODE_MUSE_PLUGIN_TOKEN) return env.OPENCODE_MUSE_PLUGIN_TOKEN;
  if (env.CHEMSEDDINE201_TOKEN) return env.CHEMSEDDINE201_TOKEN;
  const path = tokenPath(env, home);
  if (!existsSync(path)) return null;
  const value = readFileSync(path, "utf8").trim();
  return value || null;
}

/** Return the existing token, generating and storing one if needed. */
export function ensureToken(env = process.env, home = homedir()) {
  const existing = readToken(env, home);
  if (existing) return { token: existing, path: tokenPath(env, home), created: false };
  const dir = appConfigDir(env, home);
  mkdirSync(dir, { recursive: true });
  const token = `chd_${randomBytes(32).toString("hex")}`;
  const path = tokenPath(env, home);
  writeFileSync(path, token + "\n", { mode: 0o600 });
  try { chmodSync(path, 0o600); } catch { /* Windows: best effort */ }
  return { token, path, created: true };
}

export function proxyPort(env = process.env, override) {
  const n = Number(override ?? env.OPENCODE_MUSE_PLUGIN_PORT
    ?? env.CHEMSEDDINE201_PORT ?? env.PORT ?? DEFAULT_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PORT;
}

export function proxyBaseUrl(port) {
  return `http://127.0.0.1:${port}/v1`;
}
