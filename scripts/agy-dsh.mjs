#!/usr/bin/env node
/**
 * agy-dsh.mjs — STRICT ZERO-POLLING bidirectional bridge CLI
 * supporting single-session and multi-session (1-to-N) DeepSeek Harness orchestration.
 *
 * ZERO POLLING GUARANTEE:
 *   - No setInterval, no sleep loop, no fs.watchFile.
 *   - `wait` blocks purely on OS kernel events:
 *       1) Direct local HTTP push (http.createServer on 127.0.0.1:0)
 *       2) OS filesystem change notifications (N x fs.watch / Win32 ReadDirectoryChangesW)
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import {
  resolveDataDir,
  readJsonSafe,
  atomicWriteJson,
  readRecentJsonl,
  nowStamp,
  makeMessageId,
  sanitizeSlot,
  ensureMailboxDirs,
  getStatePaths,
  loadSessions,
  availableTargets,
  selectTarget,
  checkDshHealth,
  fetchDshSessions,
  cancelDshSession,
  ensureDshWatch,
  buildWaitCommand,
} from "./shared.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function parseCsvList(value) {
  if (typeof value !== "string" || !value.trim()) return [];
  return Array.from(
    new Set(
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

function resolveMailboxDir(flags) {
  if (typeof flags["mailbox-dir"] === "string" && flags["mailbox-dir"].trim()) {
    return path.resolve(flags["mailbox-dir"].trim());
  }
  return path.join(resolveDataDir(flags["data-dir"]), "mailbox");
}

function getListenerFilePath(mailboxDir, sessionId) {
  return path.join(mailboxDir, `listener-${sanitizeSlot(sessionId)}.json`);
}

function matchesReplyFilter(msg, info) {
  return (!info.target || msg.target === info.target) && (msg.sessionId || msg.threadId) === info.sessionId &&
    (!info.requestId || msg.inReplyTo === info.requestId);
}

function tryConsumeMatchingFile(info) {
  const { inboxDir, consumedDir } = info;
  const files = fs
    .readdirSync(inboxDir)
    .filter((f) => f.endsWith(".json") && !f.startsWith(".tmp-"))
    .sort();

  for (const file of files) {
    const fullPath = path.join(inboxDir, file);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch {
      continue;
    }
    if (!parsed || !matchesReplyFilter(parsed, info)) continue;
    const dest = path.join(consumedDir, file);
    try {
      fs.renameSync(fullPath, dest);
    } catch {
      continue;
    }
    return { message: parsed, transport: "fs-event-mailbox", archivedPath: dest };
  }
  return null;
}

function cmdWait(flags) {
  const multi = parseCsvList(flags.sessions || flags.threads);
  const single = String(flags.session || flags.thread || "").trim();
  const sessionIds = multi.length > 0 ? multi : [single || "default"];
  const isMulti = multi.length > 1 || flags.mode === "all" || flags.mode === "any";
  const mode = flags.mode === "all" ? "all" : "any";
  const mailboxDir = resolveMailboxDir(flags);
  const dataDir = resolveDataDir(flags["data-dir"]);
  const target = flags.target === undefined ? undefined : selectTarget(flags.target);
  const replyIds = parseCsvList(flags["in-reply-to"]);
  if (replyIds.length && replyIds.length !== sessionIds.length) {
    throw new Error("--in-reply-to must contain one request ID per session in the same order.");
  }
  const timeoutSec = flags["timeout-sec"] ? Number(flags["timeout-sec"]) : 0;

  const slotInfoBySession = new Map();
  const sessionBySlot = new Map();
  for (const [index, sid] of sessionIds.entries()) {
    const dirs = ensureMailboxDirs(mailboxDir, sid);
    const listenerPath = getListenerFilePath(mailboxDir, sid);
    slotInfoBySession.set(sid, { target, sessionId: sid, requestId: replyIds[index], ...dirs, listenerPath });
    sessionBySlot.set(dirs.slot, sid);
  }

  const receivedBySession = new Map();
  const receivedList = [];
  const token = crypto.randomBytes(16).toString("hex");
  let settled = false;
  const watchers = [];
  let server = null;
  let expiryTimer = null;

  function remainingSessions() {
    return sessionIds.filter((sid) => !receivedBySession.has(sid));
  }

  function cleanupListeners() {
    for (const info of slotInfoBySession.values()) {
      try {
        const cur = readJsonSafe(info.listenerPath, null);
        if (cur && cur.pid === process.pid) {
          fs.unlinkSync(info.listenerPath);
        }
      } catch {
        // ignore
      }
    }
  }

  function finish(exitCode = 0) {
    if (settled) return;
    settled = true;
    if (expiryTimer) clearTimeout(expiryTimer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {}
    }
    cleanupListeners();
    if (server) {
      try {
        server.close();
      } catch {}
    }
    if (exitCode === 0 && receivedList.length > 0) {
      const rem = remainingSessions();
      const continuation = {
        complete: rem.length === 0,
        remainingSessions: rem,
        ...(rem.length ? {
          nextWaitCommand: buildWaitCommand({
            sessionIds: rem,
            inReplyToIds: rem.map((sid) => slotInfoBySession.get(sid).requestId),
            target, mailboxDir, dataDir, mode, multi: isMulti,
          }),
        } : {}),
      };
      if (!isMulti && sessionIds.length === 1) {
        const first = receivedList[0];
        console.log(
          JSON.stringify(
            {
              ok: true,
              transport: first.transport,
              archivedPath: first.archivedPath,
              message: first.message,
              ...continuation,
            },
            null,
            2
          )
        );
      } else {
        console.log(
          JSON.stringify(
            {
              ok: true,
              mode,
              watchedSessions: sessionIds,
              receivedCount: receivedList.length,
              ...continuation,
              received: receivedList,
            },
            null,
            2
          )
        );
      }
    }
    // Let stdout drain, especially for large multi-session JSON piped to AGY.
    process.exitCode = exitCode;
  }

  function recordItem(sid, item) {
    if (settled) return false;
    if (receivedBySession.has(sid)) return false;
    receivedList.push(item);
    // Interrupt either wait mode for a human decision. Keep this request pending.
    if (item.message.status === "need_input") return true;
    receivedBySession.set(sid, item);
    return mode === "any" || receivedBySession.size === sessionIds.length;
  }

  function scanOnceForPending() {
    for (const [sid, info] of slotInfoBySession.entries()) {
      if (mode === "all" && receivedBySession.has(sid)) continue;
      const hit = tryConsumeMatchingFile(info);
      if (hit && recordItem(sid, hit)) {
        return true;
      }
    }
    return false;
  }

  if (scanOnceForPending()) {
    finish(0);
    return;
  }

  process.on("SIGINT", () => finish(130));
  process.on("SIGTERM", () => finish(143));

  // Event Listener A: Direct local HTTP push
  server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/reply") {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    if (req.headers["x-bridge-token"] !== token) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        const msg = JSON.parse(raw);
        const sid = msg.sessionId || msg.threadId || sessionIds[0];
        const info =
          slotInfoBySession.get(sid) ||
          slotInfoBySession.get(sessionBySlot.get(sanitizeSlot(sid)));
        if (
          !info ||
          !matchesReplyFilter(msg, info) ||
          (mode === "all" && receivedBySession.has(info.sessionId))
        ) {
          const targetDirs = info || ensureMailboxDirs(mailboxDir, sid);
          const fileName = `${nowStamp()}-${msg.id || makeMessageId("dsh")}.json`;
          atomicWriteJson(path.join(targetDirs.inboxDir, fileName), msg);
          res.writeHead(202, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, queued: true }));
          return;
        }
        const archivedPath = path.join(
          info.consumedDir,
          `${nowStamp()}-${msg.id || makeMessageId("dsh")}.json`
        );
        atomicWriteJson(archivedPath, msg);
        const doneNow = recordItem(info.sessionId, {
          message: msg,
          transport: "http-push",
          archivedPath,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, received: true }), () => {
          if (doneNow) finish(0);
        });
      } catch (err) {
        res.writeHead(400);
        res.end(`Bad JSON: ${err.message}`);
      }
    });
  });

  // Event Listener B: N x OS Kernel ReadDirectoryChangesW via fs.watch
  for (const [sid, info] of slotInfoBySession.entries()) {
    const w = fs.watch(info.inboxDir, { persistent: true }, (_eventType, filename) => {
      if (settled) return;
      if (filename && filename.startsWith(".tmp-")) return;
      if (mode === "all" && receivedBySession.has(sid)) return;
      const hit = tryConsumeMatchingFile(info);
      if (hit && recordItem(sid, hit)) {
        finish(0);
      }
    });
    watchers.push(w);
  }

  server.listen(0, "127.0.0.1", () => {
    if (settled) return;
    const addr = server.address();
    for (const [sid, info] of slotInfoBySession.entries()) {
      atomicWriteJson(info.listenerPath, {
        pid: process.pid,
        port: addr.port,
        token,
        sessionId: sid,
        mode,
        watchedSessions: sessionIds,
        startedAt: new Date().toISOString(),
      });
    }
    if (scanOnceForPending()) {
      finish(0);
      return;
    }
    // One-shot zero-polling reconciliation with DSH on wait startup:
    // re-attaches watcher if lost, or replays missed final reply if session already finished.
    void reconcileDshWatchers({
      target,
      sessions: remainingSessions().map((sid) => slotInfoBySession.get(sid)),
      mailboxDir,
      dataDir,
      isSettled: () => settled,
    });
    console.error(
      `[agy-dsh] Event-driven wait active (ZERO polling, mode=${mode}, sessions=${sessionIds.length}): http://127.0.0.1:${addr.port}/reply + ${watchers.length}x fs.watch`
    );
  });

  if (timeoutSec > 0) {
    expiryTimer = setTimeout(() => {
      console.error(`[agy-dsh] Wait timed out after ${timeoutSec}s.`);
      finish(124);
    }, timeoutSec * 1000);
  }
}

async function reconcileDshWatchers({ target, sessions, mailboxDir, dataDir, isSettled }) {
  try {
    const { historyPath } = getStatePaths(dataDir);
    const recent = readRecentJsonl(historyPath, 200).reverse();

    await Promise.all(
      sessions.map(async ({ sessionId: sid, requestId }) => {
        if (isSettled()) return;
        const dispatch = recent.find((rec) =>
          rec?.direction === "agy->dsh" && rec.sessionId === sid &&
          (!requestId || rec.id === requestId) && rec.mailboxDir === mailboxDir);
        if (!dispatch && !requestId) return;
        const backend = target || dispatch?.target;
        if (!backend || (dispatch && dispatch.target !== backend)) return;
        // Never replay a later task's text under an older dispatch ID.
        const last = recent.find((rec) => rec?.direction === "agy->dsh" && rec.target === backend && rec.sessionId === sid);
        if (dispatch && last?.id !== dispatch.id) return;
        try {
          const res = await ensureDshWatch({
            target: backend,
            sessionId: sid,
            requestId: requestId || dispatch.id,
            afterSeq: typeof dispatch?.afterSeq === "number" ? dispatch.afterSeq : -1,
            alias: dispatch?.alias || "",
            conversationId: dispatch?.conversationId || "",
            mailboxDir,
            dataDir,
            waitTimeoutSec: 0,
          });
          if (res?.action && res.action !== "already_watching") {
            console.error(`[agy-dsh] DSH reconcile (${sid}): ${res.action}`);
          }
        } catch {
          // DSH bridge offline or old plugin without /sessions/watch; ignore silently
        }
      })
    );
  } catch {
    // non-fatal
  }
}

async function cmdStatus(flags) {
  const dataDir = resolveDataDir(flags["data-dir"]);
  const mailboxDir = flags["mailbox-dir"] ? resolveMailboxDir(flags) : getStatePaths(dataDir).mailboxesRoot;
  const targets = flags.target === undefined ? availableTargets() : [selectTarget(flags.target)];
  const connections = await Promise.all(targets.map(checkDshHealth));
  console.log(
    JSON.stringify(
      {
        connections,
        mailboxDir,
        dataDir,
        activeCommanderSessions: loadSessions(dataDir),
      },
      null,
      2
    )
  );
}

async function cmdSessions(flags) {
  const res = await fetchDshSessions(selectTarget(flags.target));
  console.log(JSON.stringify(res, null, 2));
}

async function cmdCancel(flags) {
  const res = await cancelDshSession({
    target: selectTarget(flags.target),
    sessionId: typeof flags.session === "string" ? flags.session.trim() : "",
    all: flags.all === true,
  });
  console.log(JSON.stringify(res, null, 2));
}

function cmdHistory(flags) {
  const dataDir = resolveDataDir(flags["data-dir"]);
  const limit = flags.limit ? Number(flags.limit) : 20;
  const { historyPath } = getStatePaths(dataDir);
  console.log(JSON.stringify(readRecentJsonl(historyPath, limit), null, 2));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { flags } = parseArgs(rest);
  switch (command) {
    case "wait":
      cmdWait(flags);
      break;
    case "status":
      await cmdStatus(flags);
      break;
    case "sessions":
      await cmdSessions(flags);
      break;
    case "cancel":
      await cmdCancel(flags);
      break;
    case "history":
      cmdHistory(flags);
      break;
    default:
      console.log(`agy-dsh.mjs (agy-dsh plugin — 1-to-N zero-polling bridge for DeepSeek Harness)
Commands:
  wait      --session <id> | --sessions <id1,id2,...> [--mode any|all] [--mailbox-dir <dir>] [--in-reply-to <msgId1,msgId2>] [--timeout-sec <n>]
  status    [--target desktop|web] [--mailbox-dir <dir>]
  sessions  [--target desktop|web]
  cancel    [--target desktop|web] --session <id> | --all
  history   [--limit <n>]`);
      process.exit(command ? 1 : 0);
  }
}

main().catch((err) => {
  console.error(`[agy-dsh] ERROR: ${err.message}`);
  process.exit(1);
});
