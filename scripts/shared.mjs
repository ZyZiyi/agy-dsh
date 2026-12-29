import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { TARGETS, TARGET_LABEL, installedTargets, validateTarget } from "./targets.mjs";
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from "./limits.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, "..");
export const BRIDGE_SCRIPT_PATH = path.join(PLUGIN_ROOT, "scripts", "agy-dsh.mjs");
const home = process.env.DSH_HOME?.trim() || "~/.dsh";
export const DSH_HOME = path.resolve(home.replace(/^~(?=[\\/]|$)/, () => os.homedir()));

function runtimeFile(target) {
  return path.join(DSH_HOME, `agy-dsh-bridge.${validateTarget(target)}.json`);
}

export function availableTargets() {
  const configured = installedTargets(PLUGIN_ROOT);
  if (configured) return configured;
  // A source checkout has no local installation record.
  const found = TARGETS.filter(t => readDshBridgeRuntime(t));
  return found.length ? found : ["desktop"];
}

export function selectTarget(requested) {
  if (requested !== undefined) {
    const target = validateTarget(requested);
    const configured = installedTargets(PLUGIN_ROOT);
    if (configured && !configured.includes(target)) {
      throw new Error(`尚未安装${TARGET_LABEL[target]}桥接，请运行 node scripts/install.mjs --target ${target}。`);
    }
    return target;
  }
  const targets = availableTargets();
  if (targets.length === 1) return targets[0];
  if (!targets.length) throw new Error("尚未安装 DSH 桥接，请重新运行安装命令。");
  throw new Error("请明确选择 desktop 或 web，避免操作错误的 DSH 会话。");
}

export function conversationTarget(dataDir, conversationId, requested) {
  if (!conversationId) return selectTarget(requested);
  const sessions = loadSessions(dataDir);
  if (!Object.hasOwn(sessions, conversationId)) throw new Error("未知的 AGY 对话。");
  const target = selectTarget(sessions[conversationId].target ?? "desktop");
  if (requested && requested !== target) throw new Error("目标端与该对话的工作池不匹配。");
  return target;
}

export const DEFAULT_SETTINGS = {
  maxConcurrency: DEFAULT_CONCURRENCY,
  maxInlineChars: 4000,
};

export const MAX_HISTORY_ENTRIES = 200;
const TRIM_HISTORY_THRESHOLD = MAX_HISTORY_ENTRIES;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getAgyConversationsDir() {
  if (process.env.AGY_CONVERSATIONS_DIR) {
    return process.env.AGY_CONVERSATIONS_DIR;
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "conversations");
}

export function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

export function resolveDataDir(explicitDir) {
  if (explicitDir && typeof explicitDir === "string" && !explicitDir.includes("${PLUGIN_DATA}")) {
    return explicitDir;
  }
  if (process.env.PLUGIN_DATA && !process.env.PLUGIN_DATA.includes("${PLUGIN_DATA}")) {
    return process.env.PLUGIN_DATA;
  }
  const agyPluginData = path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-dsh");
  if (fs.existsSync(agyPluginData)) {
    return agyPluginData;
  }
  return path.join(os.homedir(), ".gemini", "config", "plugin-data", "agy-dsh");
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function atomicWriteJson(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.json`
  );
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

export function appendJsonl(filePath, record) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(record) + "\n", "utf8");
}

export function trimJsonlFile(filePath, maxEntries = MAX_HISTORY_ENTRIES, threshold = TRIM_HISTORY_THRESHOLD) {
  try {
    if (!fs.existsSync(filePath)) return;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length <= threshold) return;
    const kept = lines.slice(-maxEntries);
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, kept.join("\n") + "\n", "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    // ignore
  }
}

export function appendHistoryRecord(dataDir, record) {
  const { historyPath } = getStatePaths(resolveDataDir(dataDir));
  appendJsonl(historyPath, record);
  trimJsonlFile(historyPath);
}

export function clearHistory(dataDir) {
  const { historyPath } = getStatePaths(resolveDataDir(dataDir));
  try {
    if (fs.existsSync(historyPath)) {
      fs.writeFileSync(historyPath, "", "utf8");
    }
  } catch {
    // ignore
  }
}

export function readRecentJsonl(filePath, limit = 30) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter(Boolean);
    return lines.slice(-limit).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { raw: l };
      }
    });
  } catch {
    return [];
  }
}

export function nowStamp() {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-` +
    `${pad(d.getMilliseconds(), 3)}`
  );
}

export function makeMessageId(prefix = "agy") {
  return `${prefix}-${nowStamp()}-${crypto.randomBytes(3).toString("hex")}`;
}

export function sanitizeSlot(id) {
  return String(id || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function getConversationMailboxDir(dataDir, conversationId) {
  const convSlot = sanitizeSlot(conversationId || "global");
  if (convSlot === "." || convSlot === "..") throw new Error("Invalid conversation ID");
  return path.join(resolveDataDir(dataDir), "mailboxes", convSlot);
}

export function ensureMailboxDirs(mailboxDir, sessionId) {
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

export function getStatePaths(dataDir) {
  return {
    dataDir,
    sessionsPath: path.join(dataDir, "sessions.json"),
    settingsPath: path.join(dataDir, "settings.json"),
    historyPath: path.join(dataDir, "history.jsonl"),
    httpBridgePath: path.join(dataDir, "http-bridge.json"),
    mailboxesRoot: path.join(dataDir, "mailboxes"),
  };
}

export function loadSessions(dataDir) {
  const { sessionsPath } = getStatePaths(dataDir);
  const data = readJsonSafe(sessionsPath, {});
  return data && typeof data === "object" ? data : {};
}

export function saveSessions(dataDir, sessions) {
  const { sessionsPath } = getStatePaths(dataDir);
  atomicWriteJson(sessionsPath, sessions);
}

export function loadSettings(dataDir) {
  const { settingsPath } = getStatePaths(dataDir);
  const saved = readJsonSafe(settingsPath, {});
  return {
    maxConcurrency:
      Number.isInteger(saved.maxConcurrency) && saved.maxConcurrency >= 1 && saved.maxConcurrency <= MAX_CONCURRENCY
        ? saved.maxConcurrency
        : DEFAULT_SETTINGS.maxConcurrency,
    maxInlineChars:
      Number.isInteger(saved.maxInlineChars) && saved.maxInlineChars >= 500
        ? saved.maxInlineChars
        : DEFAULT_SETTINGS.maxInlineChars,
  };
}

export function saveSettings(dataDir, patch) {
  const cur = loadSettings(dataDir);
  const next = {
    maxConcurrency:
      Number.isInteger(patch.maxConcurrency) && patch.maxConcurrency >= 1 && patch.maxConcurrency <= MAX_CONCURRENCY
        ? patch.maxConcurrency
        : cur.maxConcurrency,
    maxInlineChars:
      Number.isInteger(patch.maxInlineChars) && patch.maxInlineChars >= 500
        ? patch.maxInlineChars
        : cur.maxInlineChars,
  };
  const { settingsPath } = getStatePaths(dataDir);
  atomicWriteJson(settingsPath, next);
  return next;
}

export function normalizeWorker(raw, fallbackIdx = 0) {
  if (!raw) return null;
  if (typeof raw === "string") {
    const sessionId = raw.trim();
    if (!sessionId) return null;
    return {
      sessionId,
      alias: `dsh-${fallbackIdx + 1}`,
      title: "",
      role: "",
      cwd: "",
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
    };
  }
  const sessionId = String(raw.sessionId || raw.threadId || raw.id || "").trim();
  if (!sessionId) return null;
  const title = String(raw.title || raw.label || "").trim();
  const alias = String(raw.alias || title || `dsh-${fallbackIdx + 1}`).trim();
  const now = new Date().toISOString();
  return {
    sessionId,
    alias,
    title,
    role: String(raw.role || "").trim(),
    cwd: String(raw.cwd || raw.workdir || "").trim(),
    createdAt: raw.createdAt || now,
    lastUsedAt: raw.lastUsedAt || now,
  };
}

export function normalizeWorkersList(workersInput) {
  const rawList = Array.isArray(workersInput) ? workersInput : [];
  const seen = new Set();
  const result = [];
  for (let i = 0; i < rawList.length; i++) {
    const w = normalizeWorker(rawList[i], result.length);
    if (!w || seen.has(w.sessionId)) continue;
    seen.add(w.sessionId);
    result.push(w);
  }
  return result;
}

export function getSessionWorkers(session) {
  if (!session) return [];
  return normalizeWorkersList(session.workers);
}

/**
 * Automatically prune plugin state (sessions.json, per-conversation mailboxes,
 * and history.jsonl entries) belonging to Antigravity conversations that have
 * been deleted (no corresponding `<conversationId>.db` in Antigravity's
 * conversations directory).
 */
export function pruneDeletedConversations(dataDir, { protectConversationId = "" } = {}) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const convDir = getAgyConversationsDir();
  if (!fs.existsSync(convDir)) {
    return { prunedIds: [], skipped: "conversations-dir-missing" };
  }

  let dbFiles;
  try {
    dbFiles = fs.readdirSync(convDir).filter((f) => f.endsWith(".db"));
  } catch {
    return { prunedIds: [], skipped: "conversations-dir-unreadable" };
  }

  // Safety guard: only prune when the conversations directory actually holds .db files
  if (dbFiles.length === 0) {
    return { prunedIds: [], skipped: "no-db-files" };
  }

  const liveConvIds = new Set(dbFiles.map((f) => f.slice(0, -3).toLowerCase()));
  const protectLower = String(protectConversationId || "").trim().toLowerCase();

  const sessions = loadSessions(resolvedDataDir);
  const prunedIds = [];
  const prunedSet = new Set();

  for (const convId of Object.keys(sessions)) {
    if (!isUuid(convId)) continue;
    const lower = convId.toLowerCase();
    if (protectLower && lower === protectLower) continue;
    if (!liveConvIds.has(lower)) {
      prunedIds.push(convId);
      prunedSet.add(lower);
    }
  }

  // Also check orphaned mailbox folders under `${dataDir}/mailboxes/<uuid>`
  const { mailboxesRoot, historyPath } = getStatePaths(resolvedDataDir);
  if (fs.existsSync(mailboxesRoot)) {
    try {
      for (const entry of fs.readdirSync(mailboxesRoot)) {
        if (!isUuid(entry)) continue;
        const lower = entry.toLowerCase();
        if (protectLower && lower === protectLower) continue;
        if (!liveConvIds.has(lower)) {
          if (!prunedSet.has(lower)) {
            prunedIds.push(entry);
            prunedSet.add(lower);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  if (prunedIds.length === 0) {
    return { prunedIds: [] };
  }

  // Only remove UUID folders under this plugin's own data root.
  let sessionsChanged = false;
  for (const convId of prunedIds) {
    if (sessions[convId]) {
      delete sessions[convId];
      sessionsChanged = true;
    }
    const localMailbox = path.join(mailboxesRoot, sanitizeSlot(convId));
    if (fs.existsSync(localMailbox)) {
      try {
        fs.rmSync(localMailbox, { recursive: true, force: true });
      } catch {}
    }
  }
  if (sessionsChanged) {
    saveSessions(resolvedDataDir, sessions);
  }

  // 2. Filter history.jsonl to remove entries belonging to deleted conversations
  if (fs.existsSync(historyPath)) {
    try {
      const lines = fs.readFileSync(historyPath, "utf8").split(/\r?\n/).filter(Boolean);
      const kept = [];
      let dropped = 0;
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          const cid = typeof parsed?.conversationId === "string" ? parsed.conversationId.toLowerCase() : "";
          if (cid && prunedSet.has(cid)) {
            dropped++;
            continue;
          }
        } catch {
          // keep unparseable line
        }
        kept.push(line);
      }
      if (dropped > 0) {
        const tmpPath = `${historyPath}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmpPath, kept.length ? kept.join("\n") + "\n" : "", "utf8");
        fs.renameSync(tmpPath, historyPath);
      }
    } catch {
      // ignore
    }
  }

  return { prunedIds };
}

export function resolveTargetConversationId(dataDir, preferredConvId = "") {
  const resolvedDataDir = resolveDataDir(dataDir);
  const sessions = loadSessions(resolvedDataDir);
  const trimmed = String(preferredConvId || "").trim();
  if (!trimmed || !Object.hasOwn(sessions, trimmed) || !sessions[trimmed]?.active) {
    throw new Error("请先在当前对话的 / 菜单选择对应的 agy-dsh 命令，并传入该对话的 conversationId。");
  }
  return trimmed;
}

export function addWorkerToConversationPool(dataDir, conversationId, workerEntry) {
  const resolvedDataDir = resolveDataDir(dataDir);
  // An admitted request can finish after the user exits the mode.
  const convId = String(conversationId || "").trim();
  if (!convId) return null;

  const sessions = loadSessions(resolvedDataDir);
  const session = Object.hasOwn(sessions, convId) ? sessions[convId] : null;
  if (!session || (workerEntry.target && (session.target ?? "desktop") !== workerEntry.target)) return null;

  const sid = String(workerEntry?.sessionId || "").trim();
  if (!sid) return null;

  const workers = getSessionWorkers(session);
  const now = new Date().toISOString();
  const idx = workers.findIndex((w) => w.sessionId === sid);
  const prev = idx >= 0 ? workers[idx] : {};

  const merged = {
    sessionId: sid,
    alias: String(workerEntry.alias || workerEntry.title || prev.alias || `dsh-${workers.length + 1}`).trim(),
    title: String(workerEntry.title !== undefined ? workerEntry.title : prev.title || "").trim(),
    role: String(workerEntry.role !== undefined ? workerEntry.role : prev.role || "").trim(),
    cwd: String(workerEntry.cwd !== undefined ? workerEntry.cwd : prev.cwd || "").trim(),
    createdAt: prev.createdAt || now,
    lastUsedAt: now,
  };

  if (idx >= 0) {
    workers[idx] = merged;
  } else {
    workers.push(merged);
  }

  session.workers = workers;
  session.updatedAt = now;
  sessions[convId] = session;
  saveSessions(resolvedDataDir, sessions);
  return { conversationId: convId, worker: merged, workers };
}

export function removeWorkerFromConversationPool(dataDir, conversationId, sessionId) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const sessions = loadSessions(resolvedDataDir);
  const session = sessions[conversationId];
  if (!session) return false;
  const before = getSessionWorkers(session);
  const after = before.filter((w) => w.sessionId !== sessionId);
  if (after.length === before.length) return false;
  session.workers = after;
  session.updatedAt = new Date().toISOString();
  sessions[conversationId] = session;
  saveSessions(resolvedDataDir, sessions);
  return true;
}

export function buildWaitCommand({ target, sessionIds, inReplyToIds, mailboxDir, dataDir, mode = "any", multi = false }) {
  const list = (Array.isArray(sessionIds) ? sessionIds : [sessionIds]).filter(Boolean);
  const args = [`node "${BRIDGE_SCRIPT_PATH}" wait`];
  if (target) args.push(`--target ${validateTarget(target)}`);
  if (list.length === 1 && !multi) {
    args.push(`--session "${list[0]}"`);
  } else {
    args.push(`--sessions "${list.join(",")}"`);
    args.push(`--mode ${mode}`);
  }
  const replyList = (Array.isArray(inReplyToIds) ? inReplyToIds : [inReplyToIds]).filter(Boolean);
  if (replyList.length > 0) {
    args.push(`--in-reply-to "${replyList.join(",")}"`);
  }
  if (mailboxDir) {
    args.push(`--mailbox-dir "${mailboxDir}"`);
  }
  if (dataDir) {
    args.push(`--data-dir "${dataDir}"`);
  }
  return args.join(" ");
}

export function readDshBridgeRuntime(target) {
  const info = readJsonSafe(runtimeFile(target), null);
  if (info?.plugin !== "agy-dsh-bridge" || info.target !== target || !info.token ||
      !Number.isInteger(info.port) || info.port < 1 || info.port > 65535) return null;
  return info;
}

export function dshBridgeRequest(target, method, apiPath, body = null, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const runtime = readDshBridgeRuntime(target);
    if (!runtime) {
      reject(new Error(`未找到 DSH ${TARGET_LABEL[target]}桥接。请确认已安装并重启${target === "web" ? " dsh web" : "桌面版"}。`));
      return;
    }

    const bodyStr = body !== null ? JSON.stringify(body) : null;
    const headers = {
      "x-agy-dsh-token": runtime.token,
    };
    if (bodyStr !== null) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      headers["Content-Length"] = Buffer.byteLength(bodyStr);
    }

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: runtime.port,
        path: apiPath,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { ok: false, raw: data };
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parsed);
          } else {
            reject(new Error(parsed?.error || `DSH Bridge HTTP ${res.statusCode}: ${data}`));
          }
        });
      }
    );

    req.on("timeout", () => req.destroy(new Error(`DSH Bridge 请求超时 (${method} ${apiPath})`)));
    req.on("error", (err) => {
      reject(
        new Error(
          `无法连接 DSH ${TARGET_LABEL[target]} (127.0.0.1:${runtime.port})，请确认该端正在运行。${err.message}`
        )
      );
    });
    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

export async function checkDshHealth(target) {
  try {
    const res = await dshBridgeRequest(target, "GET", "/health", null, 2000);
    if (!res?.ok || res.target !== target || res.plugin !== "agy-dsh-bridge") {
      throw new Error("DSH 桥接与目标端不匹配。");
    }
    const { port, pid, version, activeWatchers, startedAt } = res;
    return { target, connected: true, port, pid, version, activeWatchers, startedAt, error: null };
  } catch (err) {
    return { target, connected: false, activeWatchers: 0, error: err.message };
  }
}

export async function fetchDshSessions(target) {
  return dshBridgeRequest(target, "GET", "/sessions", null, 10_000);
}

export async function createDshSession({ target, cwd, workspaceId, title, agentPreset, model }) {
  return dshBridgeRequest(
    target, "POST",
    "/sessions/create",
    {
      ...(cwd ? { cwd } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(title ? { title } : {}),
      ...(agentPreset ? { agentPreset } : {}),
      ...(model ? { model } : {}),
    },
    20_000
  );
}

export async function cancelDshSession({ target, sessionId, all = false }) {
  return dshBridgeRequest(
    target, "POST",
    "/sessions/cancel",
    all ? { all: true } : { sessionId },
    10_000
  );
}

export async function ensureDshWatch({
  target,
  sessionId,
  requestId = "",
  afterSeq = -1,
  alias = "",
  conversationId = "",
  mailboxDir = "",
  dataDir,
  maxInlineChars,
  waitTimeoutSec = 0,
}) {
  const resolvedDataDir = resolveDataDir(dataDir);
  const settings = loadSettings(resolvedDataDir);
  const { httpBridgePath } = getStatePaths(resolvedDataDir);
  const httpBridge = readJsonSafe(httpBridgePath, null);
  return dshBridgeRequest(
    target, "POST",
    "/sessions/watch",
    {
      sessionId,
      ...(requestId ? { requestId } : {}),
      ...(typeof afterSeq === "number" && Number.isSafeInteger(afterSeq) ? { afterSeq } : {}),
      ...(alias ? { alias } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(mailboxDir ? { mailboxDir } : {}),
      agyHttpUrl:
        httpBridge && httpBridge.port ? `http://127.0.0.1:${httpBridge.port}/reply` : "",
      agyHttpToken: httpBridge?.token || "",
      agyDataDir: resolvedDataDir,
      maxInlineChars: Number(maxInlineChars) || settings.maxInlineChars,
      waitTimeoutSec,
    },
    10_000
  );
}

export async function sendToDshSession({
  target: expectedTarget,
  sessionId,
  conversationId = "",
  alias = "",
  message,
  type = "task",
  mode = "queue",
  mailboxDir = "",
  dataDir,
  maxInlineChars,
  waitTimeoutSec = 0,
}) {
  const resolvedDataDir = resolveDataDir(dataDir);
  ensureDir(resolvedDataDir);

  const resolvedConvId = resolveTargetConversationId(resolvedDataDir, conversationId);
  const target = conversationTarget(resolvedDataDir, resolvedConvId, expectedTarget);
  const resolvedMailboxDir = getConversationMailboxDir(resolvedDataDir, resolvedConvId);
  if (mailboxDir && path.relative(resolvedMailboxDir, mailboxDir.trim())) {
    throw new Error("收件箱与当前对话不匹配，请省略 mailboxDir。");
  }

  ensureMailboxDirs(resolvedMailboxDir, sessionId);

  const settings = loadSettings(resolvedDataDir);
  const { historyPath, httpBridgePath } = getStatePaths(resolvedDataDir);
  const httpBridge = readJsonSafe(httpBridgePath, null);
  const id = makeMessageId("agy");

  const resp = await dshBridgeRequest(
    target, "POST",
    "/sessions/send",
    {
      sessionId,
      message,
      mode,
      messageId: id,
      maxConcurrency: settings.maxConcurrency,
      alias,
      mailboxDir: resolvedMailboxDir,
      agyHttpUrl:
        httpBridge && httpBridge.port ? `http://127.0.0.1:${httpBridge.port}/reply` : "",
      agyHttpToken: httpBridge?.token || "",
      agyDataDir: resolvedDataDir,
      conversationId: resolvedConvId || null,
      maxInlineChars: Number(maxInlineChars) || settings.maxInlineChars,
      waitTimeoutSec,
      watch: true,
    },
    40_000
  );

  const record = {
    id,
    timestamp: new Date().toISOString(),
    direction: "agy->dsh",
    from: "antigravity",
    to: `dsh-${target}`,
    target,
    conversationId: resolvedConvId || null,
    sessionId,
    alias: alias || null,
    type,
    mode,
    mailboxDir: resolvedMailboxDir,
    body: String(message),
    accepted: Boolean(resp?.accepted),
    afterSeq: resp?.afterSeq ?? null,
  };

  try {
    appendHistoryRecord(resolvedDataDir, record);
  } catch {
    // ignore
  }

  // Keep dynamic pool fresh whenever Antigravity dispatches to a session
  if (resolvedConvId) {
    addWorkerToConversationPool(resolvedDataDir, resolvedConvId, {
      target, sessionId,
      ...(alias ? { alias } : {}),
    });
  }

  const waitCommand = buildWaitCommand({
    target,
    sessionIds: [sessionId],
    inReplyToIds: [id],
    mailboxDir: resolvedMailboxDir,
    dataDir: resolvedDataDir,
  });

  return {
    ok: Boolean(resp?.ok),
    target,
    id,
    conversationId: resolvedConvId || null,
    sessionId,
    alias: alias || null,
    type,
    mode,
    afterSeq: resp?.afterSeq ?? null,
    mailboxDir: resolvedMailboxDir,
    waitCommand,
  };
}
