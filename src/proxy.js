// Local OpenAI-compatible proxy: lets any editor that supports a custom
// OpenAI-compatible endpoint (the editor Custom Endpoint, Continue, Cline,
// Antigravity Enterprise Gateway in `openai` wire mode, ...) talk to your
// personal muse.ai agent through muse-cli.
//
// Security model:
// - Binds 127.0.0.1 only. Never expose this port publicly: anyone who can
//   reach it with the token can spend your Muse quota and read replies.
// - Requires `Authorization: Bearer <token>` on every /v1 route. The token
//   is generated at install time and stored in your user config dir
//   (see local-config.js). muse.ai auth stays inside muse-cli; this
//   proxy never sees cookies.
// - Streaming is buffered: muse-cli returns the complete reply, which is
//   then emitted as SSE chunks. Tool calls use the same strict-JSON
//   envelope protocol as the OpenCode plugin (see core.js).
import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  parseReply, estimateTokens, MODEL_ID, discoverModels,
  UNSUPPORTED_ATTACHMENT_MESSAGE,
} from "./core.js";
import { resolveOptions, startHeartbeat } from "./muse-cli.js";
import {
  createProgressRenderer, formatProgressCounters, newProgressCounters,
} from "./progress-events.js";
import { sendWithDelta } from "./delta.js";
import { DEFAULT_PORT, appConfigDir, ensureToken, proxyPort } from "./local-config.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logRawReply } from "./debug.js";
import { defaultConversationsFile } from "./conversations.js";
import { serveEventStream } from "./event-hub.js";
import { cancelTurn } from "./turn-registry.js";

const MAX_BODY_BYTES = 10 * 1024 * 1024;

function openAiError(res, status, message, type = "invalid_request_error") {
  const body = JSON.stringify({ error: { message, type, code: status } });
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
}

function authorized(req, token) {
  const header = req.headers.authorization ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** OpenAI messages -> core prompt snapshot [{role, content}]. */
export function convertMessages(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const role = m.role === "developer" ? "system" : (m.role ?? "user");
    if (role === "tool" || role === "function") {
      out.push({
        role: "tool",
        content: [{
          type: "tool-result",
          toolName: m.name ?? "",
          toolCallId: m.tool_call_id ?? "",
          output: typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""),
        }],
      });
      continue;
    }
    const parts = [];
    if (typeof m.content === "string" && m.content) parts.push({ type: "text", text: m.content });
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === "text" && part.text) parts.push({ type: "text", text: part.text });
        else if (["image_url", "input_image", "input_file", "file",
          "input_audio", "audio", "video"].includes(part?.type)) {
          // Never silently omit: reject before anything is sent.
          throw Object.assign(
            new Error(UNSUPPORTED_ATTACHMENT_MESSAGE), { status: 400 });
        }
      }
    }
    for (const call of m.tool_calls ?? []) {
      let input = call.function?.arguments ?? {};
      if (typeof input === "string") {
        try { input = JSON.parse(input); } catch { /* keep raw string */ }
      }
      parts.push({ type: "tool-call", toolName: call.function?.name ?? "", toolCallId: call.id ?? "", input });
    }
    out.push({ role, content: parts.length ? parts : "" });
  }
  return out;
}

/** OpenAI tools -> core tools [{type:"function",name,description,inputSchema}]. */
export function convertTools(tools) {
  return (Array.isArray(tools) ? tools : [])
    .map((t) => {
      const fn = t?.function ?? t;
      if (!fn?.name) return null;
      return {
        type: "function",
        name: fn.name,
        description: fn.description ?? "",
        inputSchema: fn.parameters ?? fn.inputSchema ?? { type: "object", properties: {} },
      };
    })
    .filter(Boolean);
}

export function convertToolChoice(toolChoice) {
  if (toolChoice === "required") return { type: "required" };
  if (toolChoice === "none") return { type: "none" };
  if (toolChoice && typeof toolChoice === "object" && toolChoice.function?.name) {
    return { type: "tool", toolName: toolChoice.function.name };
  }
  return undefined;
}

function requestedModel(body, env) {
  const discovered = discoverModels(env);
  return discovered.find((m) => m.id === body?.model) ?? discovered[0];
}

/** Client conversation id, when the client sends one (never guessed). */
export function conversationIdOf(req, body) {
  const header = req?.headers?.["x-muse-conversation-id"];
  const fromBody = body?.metadata?.conversation_id;
  const id = typeof header === "string" && header.trim() ? header
    : typeof fromBody === "string" && fromBody.trim() ? fromBody : null;
  return id ? id.trim().slice(0, 200) : null;
}

async function complete(body, providerOptions, abortSignal, onProgress) {
  const opts = resolveOptions(providerOptions);
  // Termux fork: --strip-tools / OPENCODE_MUSE_PLUGIN_STRIP_TOOLS=1 drops
  // client tool schemas entirely (some clients' schemas fail upstream).
  const stripTools = providerOptions.stripTools
    ?? (providerOptions.env ?? process.env).OPENCODE_MUSE_PLUGIN_STRIP_TOOLS === "1";
  const tools = stripTools ? [] : convertTools(body.tools);
  const turnOptions = stripTools
    ? { ...providerOptions, toolCallsEnabled: false }
    : providerOptions;
  const { text, promptText } = await sendWithDelta({
    conversationId: providerOptions.conversationId ?? null,
    providerOptions: turnOptions,
    prompt: convertMessages(body.messages),
    tools,
    toolChoice: stripTools ? undefined : convertToolChoice(body.tool_choice),
    modelId: requestedModel(body, providerOptions.env).id,
    abortSignal,
    onProgress,
  });
  const parsed = parseReply(text, opts.toolCallsEnabled ? tools : []);
  logRawReply({ source: "proxy", rawText: text, parsed, promptText });
  return { parsed, promptText, rawText: text };
}

function completionObject(body, { parsed, promptText, rawText }, env) {
  const message = parsed.kind === "tool_calls"
    ? {
        role: "assistant",
        content: null,
        tool_calls: parsed.calls.map((c) => ({
          id: `call_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.input) },
        })),
      }
    : { role: "assistant", content: parsed.text };
  return {
    id: `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: requestedModel(body, env).id,
    choices: [{
      index: 0,
      message,
      finish_reason: parsed.kind === "tool_calls" ? "tool_calls" : "stop",
    }],
    usage: {
      prompt_tokens: estimateTokens(promptText),
      completion_tokens: estimateTokens(rawText),
      total_tokens: estimateTokens(promptText) + estimateTokens(rawText),
    },
  };
}

/**
 * Streaming completion with the connection held open from the first byte:
 * headers + role chunk go out immediately, SSE comment heartbeats follow
 * while the Muse turn (subagents included) runs, then the real chunks.
 * Previously nothing was written until the whole reply landed, so client
 * idle/header timeouts killed long turns and the reply was lost.
 */
async function streamCompletion(res, body, providerOptions, abortSignal) {
  const base = {
    id: `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: requestedModel(body, providerOptions.env).id,
  };
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  const send = (delta, finishReason = null) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`);
    }
  };
  send({ role: "assistant", content: "" });
  // One renderer per turn: list-formatted, deduped progress lines and
  // backed-off still-working (see progress-events.js). The extend leg
  // forwards reasoning_content as visible Antigravity text, so this
  // is the single source — extend adds no still-working of its own.
  const renderer = createProgressRenderer();
  const stopHeartbeat = startHeartbeat(
    () => {
      if (res.writableEnded) return;
      res.write(": keep-alive\n\n");
      const still = renderer.stillWorking();
      if (still) send({ reasoning_content: still });
    },
    resolveOptions(providerOptions).heartbeatMs,
  );
  const counters = newProgressCounters();
  try {
    const result = await complete(body,
      { ...providerOptions, progressCounters: counters }, abortSignal, (ev) => {
        const rendered = renderer.render(ev);
        if (rendered) send({ reasoning_content: rendered });
      });
    const choice = completionObject(body, result, providerOptions.env).choices[0];
    if (choice.message.tool_calls) {
      send({
        tool_calls: choice.message.tool_calls.map((c, index) => ({
          index, id: c.id, type: "function",
          function: { name: c.function.name, arguments: c.function.arguments },
        })),
      });
    } else {
      const text = choice.message.content ?? "";
      for (let i = 0; i < text.length; i += 2000) {
        send({ content: text.slice(i, i + 2000) });
      }
    }
    send({}, choice.finish_reason);
  } catch (e) {
    // Headers are already sent: report as an SSE error frame, never a
    // silent close the client cannot distinguish from a lost reply.
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({
        error: { message: e?.message ?? String(e), type: "upstream_error", code: 502 },
      })}\n\n`);
    }
  } finally {
    stopHeartbeat();
    // Safe per-turn progress counters: numbers only, no bodies/tokens.
    console.log(`[muse-proxy] ${formatProgressCounters(counters)}`);
    if (!res.writableEnded) {
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Create (but do not listen) the proxy HTTP server.
 * options: { token (required), providerOptions (passed to muse-cli layer) }
 */
export function createProxyServer(options = {}) {
  const { token, providerOptions = {} } = options;
  if (!token) throw new Error("createProxyServer requires a bearer token");
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, model: MODEL_ID, models: discoverModels(providerOptions.env).map((m) => m.id) }));
      }
      if (!url.pathname.startsWith("/v1/")) {
        return openAiError(res, 404, `Unknown path ${url.pathname}`, "not_found");
      }
      if (!authorized(req, token)) {
        return openAiError(res, 401, "Missing or invalid bearer token", "authentication_error");
      }
      if (req.method === "GET" && url.pathname === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({
          object: "list",
          data: discoverModels(providerOptions.env).map((m) => ({
            id: m.id, object: "model", created: 0,
            owned_by: "opencode-muse-plugin", name: m.name,
          })),
        }));
      }
      if (req.method === "GET" && url.pathname === "/v1/muse/events") {
        // Live panel events (SSE). The panel reads them as they happen;
        // the panel-events.ndjson file remains the durable record.
        return serveEventStream(req, res);
      }
      if (req.method === "POST" && url.pathname === "/v1/muse/cancel") {
        // Panel Cancel: abort the real running turn (by groupId =
        // whole chat/main task, or by turnId). Same bearer auth.
        let body;
        try { body = JSON.parse(await readBody(req)); }
        catch { return openAiError(res, 400, "Request body is not valid JSON"); }
        const id = typeof body?.id === "string" ? body.id.slice(0, 200) : "";
        const canceled = cancelTurn(id);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ ok: true, canceled }));
      }
      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return openAiError(res, e.status ?? 400, e.status ? e.message : "Request body is not valid JSON");
        }
        if (!Array.isArray(body.messages) || body.messages.length === 0) {
          return openAiError(res, 400, "`messages` must be a non-empty array");
        }
        const ac = new AbortController();
        res.on("close", () => { if (!res.writableEnded) ac.abort(); });
        const turnOptions = { ...providerOptions,
          conversationId: conversationIdOf(req, body) };
        if (body.stream) return streamCompletion(res, body, turnOptions, ac.signal);
        const result = await complete(body, turnOptions, ac.signal);
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify(completionObject(body, result, providerOptions.env)));
      }
      return openAiError(res, 404, `Unsupported ${req.method} ${url.pathname}`, "not_found");
    } catch (e) {
      if (!res.headersSent) {
        openAiError(res, 502, e?.message ?? String(e), "upstream_error");
      } else {
        res.end();
      }
    }
  });
  // Long Muse turns (subagents) outlive Node's 300s requestTimeout and
  // socket inactivity defaults; the muse-cli per-turn timeout is the one
  // explicit limit, heartbeats keep streaming clients alive meanwhile.
  server.requestTimeout = 0;
  server.timeout = 0;
  return server;
}

/** Start listening on 127.0.0.1. Returns { server, port, token, tokenPath }. */
export async function startProxy(options = {}) {
  const env = options.env ?? process.env;
  const home = options.home;
  const ensured = options.token
    ? { token: options.token, path: null, created: false }
    : ensureToken(env, home);
  const port = proxyPort(env, options.port);
  // The standalone server remembers which side chat belongs to which
  // editor chat across restarts (fingerprints only, see conversations.js).
  const conversationsFile = defaultConversationsFile(env);
  const providerOptions = {
    ...(conversationsFile ? { conversationsFile } : {}),
    ...(options.providerOptions ?? {}),
  };
  const server = createProxyServer({ token: ensured.token, providerOptions });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actualPort = server.address().port;
  // Tell the panel where the live event channel is (port only, no token).
  try {
    const dir = appConfigDir(env, home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "server.json"),
      JSON.stringify({ port: actualPort, pid: process.pid, startedAt: Date.now() }));
  } catch { /* the panel then tries the default port */ }
  return { server, port: actualPort, token: ensured.token, tokenPath: ensured.path };
}
