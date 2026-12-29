import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";

const PLUGIN_NAME = "agy-dsh-bridge";
const PLUGIN_VERSION = "1.0.0";
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");

function nowStamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-` +
    `${pad(d.getMilliseconds(), 3)}`
  );
}

function makeMessageId(prefix = "dsh") {
  return `${prefix}-${nowStamp()}-${crypto.randomBytes(3).toString("hex")}`;
}

function sanitizeSlot(sessionId) {
  return String(sessionId || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function atomicWriteJson(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.json`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

function appendJsonl(filePath, record, maxEntries = 0) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(record) + "\n", "utf8");
  if (maxEntries > 0) {
    try {
      const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
      if (lines.length > maxEntries) {
        const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmpPath, lines.slice(-maxEntries).join("\n") + "\n", "utf8");
        fs.renameSync(tmpPath, filePath);
      }
    } catch {
      // ignore
    }
  }
}

function ensureMailboxDirs(mailboxDir, sessionId) {
  const slot = sanitizeSlot(sessionId);
  const inboxDir = path.join(mailboxDir, "inbox", slot);
  const consumedDir = path.join(mailboxDir, "consumed", slot);
  const repliesDir = path.join(mailboxDir, "replies");
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(consumedDir, { recursive: true });
  fs.mkdirSync(repliesDir, { recursive: true });
  const gitignorePath = path.join(mailboxDir, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    try {
      fs.writeFileSync(gitignorePath, "*\n", "utf8");
    } catch {
      // ignore
    }
  }
  return { slot, inboxDir, consumedDir, repliesDir };
}

function httpPostJson(urlStr, token, payload, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }
    const bodyStr = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(bodyStr),
          "x-bridge-token": token || "",
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ statusCode: res.statusCode, body: data });
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("HTTP push timeout")));
    req.on("error", reject);
    req.write(bodyStr);
    req.end();
  });
}

function readRequestBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function normalizePathKey(p) {
  if (!p || typeof p !== "string") return "";
  try {
    const resolved = path.resolve(p).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return p;
  }
}

function extractTextFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (!part) continue;
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    if (typeof part === "object") {
      if ((part.type === "text" || part.type === "output_text") && typeof part.text === "string") {
        parts.push(part.text);
      } else if (!part.type && typeof part.text === "string") {
        parts.push(part.text);
      }
    }
  }
  return parts.join("\n").trim();
}

function extractAssistantReply(records) {
  if (!Array.isArray(records) || records.length === 0) {
    return { text: "", messageCount: 0, toolNames: [] };
  }
  // SessionWaitOutput.records is newest-first -> reverse to chronological
  const chrono = records.slice().reverse();
  const texts = [];
  const toolNames = [];

  for (const rec of chrono) {
    const ev = rec?.event ?? rec;
    const data = ev?.data ?? ev?.message ?? ev;
    if (!data || typeof data !== "object") continue;

    const rawContent = data.message?.content ?? data.content ?? data.parts ?? null;
    if (Array.isArray(rawContent)) {
      for (const p of rawContent) {
        if (
          p &&
          typeof p === "object" &&
          (p.type === "tool_use" || p.type === "tool-call" || p.type === "tool_call") &&
          p.name
        ) {
          toolNames.push(String(p.name));
        }
      }
    }

    const txt =
      extractTextFromContent(rawContent) ||
      (typeof data.message?.text === "string" ? data.message.text.trim() : "") ||
      (typeof data.text === "string" ? data.text.trim() : "");
    if (txt) {
      texts.push(txt);
    }
  }

  // Prefer the final assistant text when multiple intermediate tool-call narrations exist,
  // or join if the final one is very short and earlier text carries context.
  let finalText = "";
  if (texts.length === 1) {
    finalText = texts[0];
  } else if (texts.length > 1) {
    const last = texts[texts.length - 1];
    finalText = last.length >= 120 ? last : texts.slice(-2).join("\n\n---\n\n");
  } else if (toolNames.length > 0) {
    finalText = `（本轮执行了工具调用：${Array.from(new Set(toolNames)).join(", ")}，未输出额外正文）`;
  }

  return {
    text: finalText,
    messageCount: chrono.length,
    toolNames: Array.from(new Set(toolNames)),
  };
}

function extractSessionTitle(item) {
  const vals = item?.projections?.values;
  if (vals && typeof vals === "object") {
    for (const k of ["title", "sessionTitle", "session-title", "name"]) {
      const v = vals[k];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (v && typeof v === "object" && typeof v.title === "string" && v.title.trim()) {
        return v.title.trim();
      }
    }
  }
  if (typeof item?.title === "string" && item.title.trim()) return item.title.trim();
  return "";
}

function listWorkspacesFromRegistry(registry) {
  if (!registry) return [];
  try {
    let raw = null;
    if (typeof registry.list === "function") raw = registry.list();
    else if (typeof registry.all === "function") raw = registry.all();
    else if (typeof registry.values === "function") raw = Array.from(registry.values());
    else if (registry.entities && typeof registry.entities.values === "function") {
      raw = Array.from(registry.entities.values());
    }
    if (!Array.isArray(raw)) return [];
    return raw.map((w) => ({
      workspaceId: w.id ?? w.workspaceId ?? "",
      path: w.path ?? "",
      title: w.title ?? path.basename(w.path || "") ?? "",
      sessionIds: Array.isArray(w.sessionIds) ? [...w.sessionIds] : [],
    }));
  } catch {
    return [];
  }
}

async function deliverReplyToAntigravity({
  target,
  sessionId,
  conversationId,
  alias,
  inReplyTo,
  status,
  body,
  pendingInput,
  toolNames,
  mailboxDir,
  agyHttpUrl,
  agyHttpToken,
  agyDataDir,
  maxInlineChars = 4000,
}) {
  const id = makeMessageId("dsh");
  const fullText = String(body || "");
  let inlineBody = fullText;
  let fullReplyPath = null;
  let truncated = false;

  if (mailboxDir && maxInlineChars > 0 && fullText.length > maxInlineChars) {
    try {
      const { repliesDir } = ensureMailboxDirs(mailboxDir, sessionId);
      fullReplyPath = path.join(repliesDir, `${nowStamp()}-${id}.md`);
      fs.writeFileSync(fullReplyPath, fullText, "utf8");
      inlineBody =
        fullText.slice(0, maxInlineChars) +
        `\n\n...[回复较长，共 ${fullText.length} 字符，完整正文已落盘: ${fullReplyPath}]`;
      truncated = true;
    } catch {
      // keep inlineBody as fullText
    }
  }

  const message = {
    id,
    timestamp: new Date().toISOString(),
    direction: "dsh->agy",
    from: `dsh-${target}`,
    target,
    to: "antigravity",
    conversationId: conversationId || null,
    sessionId,
    threadId: sessionId,
    alias: alias || null,
    status,
    inReplyTo: inReplyTo || null,
    mailboxDir: mailboxDir || null,
    body: inlineBody,
    truncated,
    fullReplyPath,
    ...(pendingInput && pendingInput.length ? { pendingInput } : {}),
    ...(toolNames && toolNames.length ? { toolNames } : {}),
  };

  let deliveredVia = null;
  const errors = [];

  // Transport 1: Direct HTTP push to active `agy-dsh.mjs wait` listener
  if (mailboxDir) {
    const listenerPath = path.join(mailboxDir, `listener-${sanitizeSlot(sessionId)}.json`);
    const listener = readJsonSafe(listenerPath, null);
    if (listener && listener.port && listener.token) {
      try {
        await httpPostJson(`http://127.0.0.1:${listener.port}/reply`, listener.token, message, 2500);
        deliveredVia = "http-push-wait";
      } catch (err) {
        errors.push(`wait-http: ${err.message}`);
      }
    }
  }

  // Transport 2: Direct HTTP push to Antigravity MCP Server bridge
  if (!deliveredVia && agyHttpUrl && agyHttpToken) {
    try {
      await httpPostJson(agyHttpUrl, agyHttpToken, message, 2500);
      deliveredVia = "http-push-mcp-bridge";
    } catch (err) {
      errors.push(`mcp-http: ${err.message}`);
    }
  }

  // Transport 3: Atomic file drop into mailbox (OS kernel fs.watch)
  if (!deliveredVia && mailboxDir) {
    const { inboxDir } = ensureMailboxDirs(mailboxDir, sessionId);
    const fileName = `${nowStamp()}-${id}.json`;
    atomicWriteJson(path.join(inboxDir, fileName), message);
    deliveredVia = "fs-event-mailbox";
  }

  // Avoid duplicate history rows when MCP bridge already appended it on /reply
  if (agyDataDir && deliveredVia !== "http-push-mcp-bridge") {
    try {
      appendJsonl(path.join(agyDataDir, "history.jsonl"), { ...message, deliveredVia }, 200);
    } catch {
      // ignore
    }
  }
  if (mailboxDir) {
    try {
      appendJsonl(path.join(mailboxDir, "messages.jsonl"), { ...message, deliveredVia }, 200);
    } catch {
      // ignore
    }
  }

  return { id, deliveredVia, errors, truncated, fullReplyPath };
}

export const name = PLUGIN_NAME;

export function apply(root) {
  root.inject(["sessionController", "workspaceController", "workspaceRegistry", "profileContext"], (ctx) => {
    const target = ctx.profileContext.name;
    if (target !== "desktop" && target !== "web") {
      ctx.logger?.warn?.(`[${PLUGIN_NAME}] Unsupported profile: ${target}`);
      return;
    }
    const runtimeFile = path.join(ctx.profileContext.home || DSH_HOME, `agy-dsh-bridge.${target}.json`);
    const label = target === "web" ? "网页版" : "桌面版";
    const token = crypto.randomBytes(16).toString("hex");
    const startedAt = new Date().toISOString();
    const activeWatchers = new Map(); // key: `${sessionId}:${requestId}` -> mutable watchMeta
    const deliveredDoneRequests = new Map(); // requestId -> timestampMs (capped at 200)
    let server = null;
    let boundPort = null;

    function markDeliveredDone(requestId) {
      if (!requestId) return;
      deliveredDoneRequests.set(requestId, Date.now());
      if (deliveredDoneRequests.size > 200) {
        const firstKey = deliveredDoneRequests.keys().next().value;
        if (firstKey) deliveredDoneRequests.delete(firstKey);
      }
    }

    function findActiveWatcher(sessionId, requestId = "") {
      if (requestId) {
        const exact = activeWatchers.get(`${sessionId}:${requestId}`);
        return exact || null;
      }
      for (const entry of activeWatchers.values()) {
        if (entry.sessionId === sessionId) return entry;
      }
      return null;
    }

    function cancelWatchersForSession(sessionId, disposing = false) {
      let count = 0;
      for (const [key, entry] of activeWatchers.entries()) {
        if (!sessionId || entry.sessionId === sessionId) {
          try {
            entry.disposing = disposing;
            entry.cancelled = !disposing;
            entry.ac.abort(new Error("已中止DSH 会话"));
          } catch {}
          activeWatchers.delete(key);
          count++;
        }
      }
      return count;
    }

    async function watchSessionTurn({
      sessionId,
      conversationId,
      requestId,
      afterSeq,
      alias,
      mailboxDir,
      agyHttpUrl,
      agyHttpToken,
      agyDataDir,
      maxInlineChars,
      waitTimeoutSec,
    }) {
      const watchKey = `${sessionId}:${requestId}`;
      const ac = new AbortController();
      // Mutable meta allows /sessions/watch to refresh callback endpoints without restarting watcher
      const meta = {
        sessionId,
        requestId,
        afterSeq,
        conversationId: conversationId || "",
        alias: alias || "",
        mailboxDir: mailboxDir || "",
        agyHttpUrl: agyHttpUrl || "",
        agyHttpToken: agyHttpToken || "",
        agyDataDir: agyDataDir || "",
        maxInlineChars: Number(maxInlineChars) || 4000,
        ac,
        startedAt: new Date().toISOString(),
      };
      activeWatchers.set(watchKey, meta);

      // Approval requests are not guaranteed to change the session cursor. The
      // Cordis observer below also wakes this watcher for those two events.
      let pendingSignature = "";
      let delivery = Promise.resolve();
      const push = (status, body, extras = {}) => {
        delivery = delivery.then(async () => {
          const result = await deliverReplyToAntigravity({
            ...meta, target, inReplyTo: requestId, status, body, ...extras,
          });
          if (status !== "need_input" && result.deliveredVia) markDeliveredDone(requestId);
        }).catch((err) => ctx.logger?.warn?.(`[${PLUGIN_NAME}] delivery failed: ${err.message}`));
        return delivery;
      };
      meta.notifyInput = (pending) => {
        const signature = pending.join(",");
        if (ac.signal.aborted || pendingSignature === signature) return;
        pendingSignature = signature;
        void push("need_input", `请在 DeepSeek Harness ${label}确认或回答问题（${pending.join(", ")}）。确认后会继续接收本次任务的最终回复。`, { pendingInput: pending });
      };
      meta.clearInput = () => { pendingSignature = ""; };
      const timeoutSec = waitTimeoutSec > 0 ? Math.max(30, waitTimeoutSec) : 86400;
      const timer = setTimeout(() => ac.abort(new Error("等待DSH 会话超时")), timeoutSec * 1000);
      try {
        const stream = ctx.sessionController.observeState({ sessionId }, ac.signal);
        for await (const state of stream) {
          ac.signal.throwIfAborted();
          if (state.pendingInput?.length) {
            meta.notifyInput(state.pendingInput);
            continue;
          }
          meta.clearInput();
          if (state.running || state.queue?.length || state.cursor <= afterSeq) continue;

          // Read the bounded assistant output once the session reports idle.
          // wait() also confirms that the driver has settled after the last event.
          const result = await ctx.sessionController.wait(
            { sessionId, afterSeq, timeoutMs: 30000, maxMessages: 30 }, ac.signal
          );
          ac.signal.throwIfAborted();
          if (result.reason === "input-required") {
            meta.notifyInput(result.state?.pendingInput?.length ? result.state.pendingInput : ["other"]);
            continue;
          }
          if (result.reason !== "idle" || result.state?.queue?.length) continue;
          const extracted = extractAssistantReply(result.output?.records);
          await push("done", extracted.text || "（DSH 会话已结束，未返回正文。）", {
            toolNames: extracted.toolNames,
          });
          return;
        }
        throw ac.signal.reason || new Error("DSH 会话状态订阅已结束");
      } catch (err) {
        if (meta.disposing) return;
        const reason = ac.signal.reason || err;
        await push(meta.cancelled ? "cancelled" : "blocked", reason.message || String(reason));
      } finally {
        clearTimeout(timer);
        ac.abort();
        if (activeWatchers.get(watchKey) === meta) activeWatchers.delete(watchKey);
      }
    }

    // Always delegate to the host. We never answer, inspect the content of, or
    // change a decision. Skip requests resolved synchronously by DSH rules.
    for (const [event, kind] of [["approval/request", "approval"], ["user-questions/request", "question"]]) {
      ctx.on(event, (req, next) => {
        const sessionId = req.agent?.id;
        const result = next();
        if (!sessionId) return result;
        const watchers = [...activeWatchers.values()].filter((w) => w.sessionId === sessionId);
        if (!watchers.length) return result;
        const notification = setImmediate(() => {
          for (const watcher of watchers) watcher.notifyInput([kind]);
        });
        const clear = () => {
          clearImmediate(notification);
          for (const watcher of watchers) watcher.clearInput();
        };
        Promise.resolve(result).then(clear, clear);
        return result;
      }, { global: true, prepend: true });
    }

    // Count a session while prompt() is still awaiting admission as well as
    // while it is running. Multiple concurrent MCP calls share the same limit.
    const admissions = new Map();
    function reserveSession(sessionId, conversationId, requestId, maxConcurrency) {
      const busy = new Set();
      for (const entry of [...activeWatchers.values(), ...admissions.values()]) {
        if (entry.sessionId === sessionId && entry.conversationId !== conversationId) {
          throw new Error("该会话正在执行其他对话的任务。");
        }
        if (entry.conversationId === conversationId) busy.add(entry.sessionId);
      }
      if (!busy.has(sessionId) && busy.size >= maxConcurrency) {
        throw new Error(`本对话已达到并发上限 ${maxConcurrency}，请先等待运行中的任务结束。`);
      }
      admissions.set(requestId, { sessionId, conversationId });
    }

    async function handleRequest(req, res) {
      const reqToken = req.headers["x-agy-dsh-token"];
      if (reqToken !== token) {
        sendJson(res, 403, { ok: false, error: "Forbidden: invalid bridge token" });
        return;
      }

      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;

      try {
        if (req.method === "GET" && pathname === "/health") {
          sendJson(res, 200, {
            ok: true,
            plugin: PLUGIN_NAME,
            target,
            version: PLUGIN_VERSION,
            pid: process.pid,
            port: boundPort,
            startedAt,
            activeWatchers: activeWatchers.size,
          });
          return;
        }

        if (req.method === "GET" && pathname === "/workspaces") {
          const workspaces = listWorkspacesFromRegistry(ctx.workspaceRegistry);
          sendJson(res, 200, { ok: true, workspaces });
          return;
        }

        if (req.method === "GET" && pathname === "/sessions") {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 15_000);
          try {
            const listRes = await ctx.sessionController.list({}, ac.signal);
            const workspaces = listWorkspacesFromRegistry(ctx.workspaceRegistry);
            const wsBySession = new Map();
            const wsByPath = new Map();
            for (const w of workspaces) {
              if (w.path) wsByPath.set(normalizePathKey(w.path), w);
              for (const sid of w.sessionIds) {
                wsBySession.set(sid, w);
              }
            }
            const sessions = (listRes?.items || [])
              .filter((item) => !item.parentSessionId)
              .map((item) => {
                const ws = wsBySession.get(item.sessionId) || wsByPath.get(normalizePathKey(item.cwd));
                return {
                  sessionId: item.sessionId,
                  title: extractSessionTitle(item),
                  cwd: item.cwd || ws?.path || "",
                  workspaceId: ws?.workspaceId || null,
                  workspaceTitle: ws?.title || "",
                  running: Boolean(item.running),
                  blank: Boolean(item.blank),
                  agentAvailable: Boolean(item.agentAvailable),
                  updatedAt: item.updatedAt || null,
                };
              });
            sendJson(res, 200, { ok: true, sessions, workspaces });
          } finally {
            clearTimeout(timer);
          }
          return;
        }

        if (req.method === "GET" && pathname === "/sessions/state") {
          const sessionId = url.searchParams.get("sessionId") || "";
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: "Missing sessionId" });
            return;
          }
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 10_000);
          try {
            const state = await ctx.sessionController.state({ sessionId }, ac.signal);
            sendJson(res, 200, { ok: true, sessionId, state });
          } finally {
            clearTimeout(timer);
          }
          return;
        }

        if (req.method === "POST" && pathname === "/sessions/create") {
          const body = await readRequestBody(req);
          const rawCwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
          let workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
          let resolvedCwd = rawCwd ? path.resolve(rawCwd) : "";
          let workspaceCreated = false;
          let workspaceTitle = "";

          if (!workspaceId && resolvedCwd) {
            fs.mkdirSync(resolvedCwd, { recursive: true });
            try {
              const wsRes = await ctx.workspaceController.create({ path: resolvedCwd });
              if (wsRes?.workspace?.workspaceId) {
                workspaceId = wsRes.workspace.workspaceId;
                workspaceCreated = Boolean(wsRes.created);
                workspaceTitle = wsRes.workspace.title || "";
              }
            } catch {
              // Fallback to cwd-only session creation if workspace registration rejects path
            }
          }

          if (!workspaceId && !resolvedCwd) {
            sendJson(res, 400, {
              ok: false,
              error: "Must provide cwd or workspaceId to create a DeepSeek Harness session.",
            });
            return;
          }

          const createReq = {};
          if (workspaceId) createReq.workspaceId = workspaceId;
          else createReq.cwd = resolvedCwd;
          if (typeof body.agentPreset === "string" && body.agentPreset.trim()) {
            createReq.agentPreset = body.agentPreset.trim();
          }

          const created = await ctx.sessionController.create(createReq);
          const sessionId = created.sessionId;
          const title = typeof body.title === "string" ? body.title.trim() : "";
          let titleApplied = false;

          if (title) {
            try {
              await ctx.sessionController.rename({ sessionId, title });
              titleApplied = true;
            } catch {
              // non-fatal
            }
          }

          let modelApplied = false;
          if (body.model && typeof body.model === "object" && body.model.provider && body.model.model) {
            try {
              await ctx.sessionController.selectModel({
                sessionId,
                provider: String(body.model.provider),
                model: String(body.model.model),
                ...(body.model.reasoningEffort ? { reasoningEffort: String(body.model.reasoningEffort) } : {}),
              });
              modelApplied = true;
            } catch {
              // non-fatal
            }
          }

          sendJson(res, 200, {
            ok: true,
            sessionId,
            workspaceId: workspaceId || null,
            workspaceTitle,
            workspaceCreated,
            cwd: resolvedCwd || null,
            title: title || null,
            titleApplied,
            agentPreset: created.agentPreset || null,
            modelApplied,
          });
          return;
        }

        if (req.method === "POST" && pathname === "/sessions/send") {
          const body = await readRequestBody(req);
          const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
          const message = typeof body.message === "string" ? body.message : "";
          if (!sessionId || !message.trim()) {
            sendJson(res, 400, { ok: false, error: "sessionId and non-empty message are required" });
            return;
          }

          const requestId =
            typeof body.messageId === "string" && body.messageId.trim()
              ? body.messageId.trim()
              : makeMessageId("agy");
          const mode = body.mode === "steer" ? "steer" : "queue";

          if (typeof ctx.sessionController.observeState !== "function") {
            throw new Error("请升级 DeepSeek Harness 以使用 observeState 会话订阅。");
          }
          const conversationId = String(body.conversationId || "").trim();
          const maxConcurrency = Number.isInteger(body.maxConcurrency) ? body.maxConcurrency : 6;
          reserveSession(sessionId, conversationId, requestId, maxConcurrency);
          let afterSeq;
          try {
            const before = await ctx.sessionController.state({ sessionId }, AbortSignal.timeout(8000));
            afterSeq = before.cursor;
            if (!Number.isSafeInteger(afterSeq)) throw new Error("DSH 未提供有效的会话游标。");
            await ctx.sessionController.prompt(
              { requestId, sessionId, mode, content: [{ type: "text", text: message }] },
              AbortSignal.timeout(30000)
            );
            if (body.watch !== false) {
              void watchSessionTurn({
                sessionId, conversationId, requestId, afterSeq,
                alias: body.alias, mailboxDir: body.mailboxDir,
                agyHttpUrl: body.agyHttpUrl, agyHttpToken: body.agyHttpToken,
                agyDataDir: body.agyDataDir, maxInlineChars: body.maxInlineChars,
                waitTimeoutSec: body.waitTimeoutSec,
              });
            }
          } finally {
            admissions.delete(requestId);
          }

          sendJson(res, 200, {
            ok: true,
            accepted: true,
            sessionId,
            requestId,
            afterSeq,
            mode,
          });
          return;
        }

        if (req.method === "POST" && pathname === "/sessions/watch") {
          const body = await readRequestBody(req);
          const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: "sessionId is required" });
            return;
          }
          const requestId =
            typeof body.requestId === "string" && body.requestId.trim()
              ? body.requestId.trim()
              : "";
          const afterSeq =
            typeof body.afterSeq === "number" && Number.isSafeInteger(body.afterSeq)
              ? body.afterSeq
              : -1;
          const conversationId =
            typeof body.conversationId === "string" ? body.conversationId.trim() : "";
          const alias = typeof body.alias === "string" ? body.alias.trim() : "";
          const mailboxDir = typeof body.mailboxDir === "string" ? body.mailboxDir.trim() : "";
          const agyHttpUrl = typeof body.agyHttpUrl === "string" ? body.agyHttpUrl.trim() : "";
          const agyHttpToken = typeof body.agyHttpToken === "string" ? body.agyHttpToken.trim() : "";
          const agyDataDir = typeof body.agyDataDir === "string" ? body.agyDataDir.trim() : "";
          const maxInlineChars = Number(body.maxInlineChars) || 4000;
          const waitTimeoutSec = Number(body.waitTimeoutSec) || 0;

          // 1. If a watcher is already active for this session, refresh its callback metadata and return
          const existing = findActiveWatcher(sessionId, requestId);
          if (existing) {
            if ((conversationId && existing.conversationId !== conversationId) ||
                (mailboxDir && existing.mailboxDir !== mailboxDir)) {
              throw new Error("该请求不属于当前对话或收件箱。");
            }
            if (mailboxDir) existing.mailboxDir = mailboxDir;
            if (agyHttpUrl) existing.agyHttpUrl = agyHttpUrl;
            if (agyHttpToken) existing.agyHttpToken = agyHttpToken;
            if (agyDataDir) existing.agyDataDir = agyDataDir;
            if (alias) existing.alias = alias;
            if (conversationId) existing.conversationId = conversationId;
            if (maxInlineChars > 0) existing.maxInlineChars = maxInlineChars;
            sendJson(res, 200, {
              ok: true,
              action: "already_watching",
              sessionId,
              requestId: existing.requestId,
              activeWatchers: activeWatchers.size,
            });
            return;
          }

          // 2. If this exact requestId already delivered a done reply, don't duplicate
          if (requestId && deliveredDoneRequests.has(requestId)) {
            sendJson(res, 200, {
              ok: true,
              action: "already_delivered",
              sessionId,
              requestId,
            });
            return;
          }

          if (!conversationId || !requestId) {
            sendJson(res, 200, { ok: true, action: "no_dispatch_record", sessionId });
            return;
          }
          if (findActiveWatcher(sessionId) || admissions.has(requestId)) {
            sendJson(res, 200, { ok: true, action: "other_request_active", sessionId });
            return;
          }

          // 3. Inspect current live session state
          const stAc = new AbortController();
          const stTimer = setTimeout(() => stAc.abort(), 8_000);
          let st;
          try {
            st = await ctx.sessionController.state({ sessionId }, stAc.signal);
          } finally {
            clearTimeout(stTimer);
          }

          const hasPendingInput = Array.isArray(st?.pendingInput) && st.pendingInput.length > 0;
          const hasQueue = Array.isArray(st?.queue) && st.queue.length > 0;
          const isBusy = Boolean(st?.running) || hasPendingInput || hasQueue;

          if (isBusy) {
            const effectiveReqId = requestId || makeMessageId("watch");
            void watchSessionTurn({
              sessionId,
              conversationId,
              requestId: effectiveReqId,
              afterSeq,
              alias,
              mailboxDir,
              agyHttpUrl,
              agyHttpToken,
              agyDataDir,
              maxInlineChars,
              waitTimeoutSec,
            });
            sendJson(res, 200, {
              ok: true,
              action: "reattached",
              sessionId,
              requestId: effectiveReqId,
              state: st,
            });
            return;
          }

          // 4. Session is already idle; if cursor advanced past afterSeq, replay missed final reply now
          if (afterSeq >= -1 && typeof st?.cursor === "number" && st.cursor > afterSeq) {
            const replayAc = new AbortController();
            const replayTimer = setTimeout(() => replayAc.abort(), 10_000);
            let waitRes;
            try {
              waitRes = await ctx.sessionController.wait(
                {
                  sessionId,
                  afterSeq,
                  timeoutMs: 5_000,
                  maxMessages: 30,
                },
                replayAc.signal
              );
            } finally {
              clearTimeout(replayTimer);
            }
            const extracted = extractAssistantReply(waitRes?.output?.records);
            if (waitRes.reason === "idle" && !waitRes.state?.queue?.length && (extracted.messageCount > 0 || extracted.text)) {
              const effectiveReqId = requestId || null;
              const delivered = await deliverReplyToAntigravity({
                target,
                sessionId,
                conversationId,
                alias,
                inReplyTo: effectiveReqId,
                status: "done",
                toolNames: extracted.toolNames,
                body:
                  extracted.text ||
                  `（DeepSeek Harness 会话 ${sessionId} 已进入空闲状态，cursor=${st?.cursor ?? "?"}）`,
                mailboxDir,
                agyHttpUrl,
                agyHttpToken,
                agyDataDir,
                maxInlineChars,
              });
              if (delivered.deliveredVia) markDeliveredDone(effectiveReqId);
              sendJson(res, 200, {
                ok: true,
                action: "replayed_done",
                sessionId,
                requestId: effectiveReqId,
                deliveredVia: delivered.deliveredVia,
                messageCount: extracted.messageCount,
              });
              return;
            }
          }

          sendJson(res, 200, {
            ok: true,
            action: "idle_no_new_output",
            sessionId,
            state: st,
          });
          return;
        }

        if (req.method === "POST" && pathname === "/sessions/cancel") {
          const body = await readRequestBody(req);
          if (body.all === true) {
            const targetIds = new Set();
            for (const entry of activeWatchers.values()) {
              targetIds.add(entry.sessionId);
            }
            const cancelled = [];
            let watchersAborted = 0;
            for (const sid of targetIds) {
              try {
                const result = await ctx.sessionController.cancel({ sessionId: sid });
                if (result?.accepted !== false) {
                  cancelled.push(sid);
                  watchersAborted += cancelWatchersForSession(sid);
                }
              } catch {}
            }
            sendJson(res, 200, { ok: true, cancelled, watchersAborted });
            return;
          }

          const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
          if (!sessionId) {
            sendJson(res, 400, { ok: false, error: "Provide sessionId or all: true" });
            return;
          }
          let accepted = false;
          try {
            const resCancel = await ctx.sessionController.cancel({ sessionId });
            accepted = Boolean(resCancel?.accepted);
          } catch (err) {
            sendJson(res, 500, { ok: false, error: err?.message || String(err) });
            return;
          }
          const watchersAborted = accepted ? cancelWatchersForSession(sessionId) : 0;
          sendJson(res, accepted ? 200 : 409, {
            ok: accepted, sessionId, accepted, watchersAborted,
            ...(!accepted && { error: "DSH 未接受中止请求，会话可能已结束。" }),
          });
          return;
        }

        sendJson(res, 404, { ok: false, error: `Not Found: ${req.method} ${pathname}` });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err?.message || String(err),
          code: err?.code || null,
        });
      }
    }

    server = http.createServer((req, res) => {
      void handleRequest(req, res);
    });

    server.on("error", (err) => {
      ctx.logger?.warn?.(`[${PLUGIN_NAME}] HTTP server error: ${err.message}`);
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      boundPort = addr && typeof addr === "object" ? addr.port : null;
      if (boundPort) {
        try {
          atomicWriteJson(runtimeFile, {
            target,
            plugin: PLUGIN_NAME,
            version: PLUGIN_VERSION,
            pid: process.pid,
            port: boundPort,
            token,
            startedAt,
          });
          ctx.logger?.info?.(`[${PLUGIN_NAME}] listening on http://127.0.0.1:${boundPort}`);
        } catch (err) {
          ctx.logger?.warn?.(`[${PLUGIN_NAME}] failed to write runtime file: ${err.message}`);
        }
      }
    });

    ctx.effect(() => () => {
      cancelWatchersForSession(null, true);
      try {
        const cur = readJsonSafe(runtimeFile, null);
        if (cur && cur.token === token) {
          fs.unlinkSync(runtimeFile);
        }
      } catch {
        // ignore
      }
      if (server) {
        try {
          server.close();
        } catch {}
      }
    }, `${PLUGIN_NAME}:http-server`);
  });
}

export default {
  name: PLUGIN_NAME,
  apply,
};
