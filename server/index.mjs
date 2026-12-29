#!/usr/bin/env node
/**
 * server/index.mjs — MCP Server + MCP App UI host + local zero-polling HTTP bridge
 * for the `agy-dsh` Antigravity plugin (autonomous Dynamic Worker Pool over DSH).
 */

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { z } from "zod";
import { TARGET_LABEL } from "../scripts/targets.mjs";
import { MAX_CONCURRENCY } from "../scripts/limits.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  PLUGIN_ROOT,
  BRIDGE_SCRIPT_PATH,
  resolveDataDir,
  ensureDir,
  ensureMailboxDirs,
  getConversationMailboxDir,
  readJsonSafe,
  atomicWriteJson,
  appendHistoryRecord,
  clearHistory,
  readRecentJsonl,
  nowStamp,
  makeMessageId,
  getStatePaths,
  loadSessions,
  saveSessions,
  loadSettings,
  saveSettings,
  getSessionWorkers,
  pruneDeletedConversations,
  resolveTargetConversationId,
  addWorkerToConversationPool,
  removeWorkerFromConversationPool,
  buildWaitCommand,
  availableTargets,
  conversationTarget,
  checkDshHealth,
  fetchDshSessions,
  createDshSession,
  sendToDshSession,
  cancelDshSession,
} from "../scripts/shared.mjs";

const APP_URI = "ui://agy-dsh/app.html";
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, "ui", "dist", "app.html");

function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--data-dir=")) {
      return argv[i].slice("--data-dir=".length);
    }
    if (argv[i] === "--data-dir" && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return "";
}

const DATA_DIR = resolveDataDir(parseDataDirArg(process.argv.slice(2)));
ensureDir(DATA_DIR);
pruneDeletedConversations(DATA_DIR);

// Host-side zero-polling HTTP push receiver for DSH replies
const bridgeToken = crypto.randomBytes(16).toString("hex");
let bridgePort = null;
let bridgeServer = null;

function startHttpBridge() {
  return new Promise((resolve) => {
    const { httpBridgePath } = getStatePaths(DATA_DIR);
    bridgeServer = http.createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/reply") {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      if (req.headers["x-bridge-token"] !== bridgeToken) {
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
          const sessionId = msg.sessionId || msg.threadId || "default";
          if (!msg.conversationId || !msg.inReplyTo) throw new Error("Missing dispatch identity");
          const mailboxDir = getConversationMailboxDir(DATA_DIR, msg.conversationId);
          if (msg.mailboxDir && path.relative(mailboxDir, msg.mailboxDir)) {
            throw new Error("Mailbox does not match conversation");
          }

          if (mailboxDir) {
            const { inboxDir } = ensureMailboxDirs(mailboxDir, sessionId);
            const fileName = `${nowStamp()}-${msg.id || makeMessageId("dsh")}.json`;
            atomicWriteJson(path.join(inboxDir, fileName), msg);
          }

          try {
            appendHistoryRecord(DATA_DIR, {
              ...msg,
              deliveredVia: "http-push-mcp-bridge",
            });
          } catch {
            // ignore
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, bridged: Boolean(mailboxDir) }));
        } catch (err) {
          res.writeHead(400);
          res.end(`Bad JSON: ${err.message}`);
        }
      });
    });

    bridgeServer.on("error", (err) => {
      console.error(`[agy-dsh] HTTP bridge warning: ${err.message}`);
      resolve();
    });

    bridgeServer.listen(0, "127.0.0.1", () => {
      const addr = bridgeServer.address();
      bridgePort = addr && typeof addr === "object" ? addr.port : null;
      if (bridgePort) {
        atomicWriteJson(httpBridgePath, {
          pid: process.pid,
          port: bridgePort,
          token: bridgeToken,
          startedAt: new Date().toISOString(),
        });
      }
      resolve();
    });
  });
}

function cleanupHttpBridge() {
  try {
    const { httpBridgePath } = getStatePaths(DATA_DIR);
    const cur = readJsonSafe(httpBridgePath, null);
    if (cur && cur.pid === process.pid) {
      fs.unlinkSync(httpBridgePath);
    }
  } catch {
    // ignore
  }
  if (bridgeServer) {
    try {
      bridgeServer.close();
    } catch {}
  }
}

process.on("SIGINT", () => {
  cleanupHttpBridge();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanupHttpBridge();
  process.exit(0);
});
process.on("exit", cleanupHttpBridge);

async function buildUiState(historyLimit = 24) {
  // Always auto-prune data belonging to deleted Antigravity conversations first
  const pruneResult = pruneDeletedConversations(DATA_DIR);

  const { historyPath } = getStatePaths(DATA_DIR);
  const sessionsObj = loadSessions(DATA_DIR);
  const settings = loadSettings(DATA_DIR);
  const recentMessages = readRecentJsonl(historyPath, historyLimit).reverse();
  const liveByTarget = new Map();
  const connections = await Promise.all(availableTargets().map(async target => {
    const health = await checkDshHealth(target);
    if (!health.connected) return health;
    try {
      const { sessions } = await fetchDshSessions(target);
      liveByTarget.set(target, new Map(sessions.map(s => [s.sessionId, s])));
      return { ...health, totalSessions: sessions.length, runningCount: sessions.filter(s => s.running).length };
    } catch (error) {
      // A failed list request is never proof that a worker was deleted.
      return { ...health, error: error.message };
    }
  }));

  const conversationPools = Object.values(sessionsObj)
    .filter((s) => s && (s.active || getSessionWorkers(s).length > 0))
    .map((s) => {
      const target = s.target || "desktop";
      const liveById = liveByTarget.get(target);
      const workers = getSessionWorkers(s).map((w) => {
        const live = liveById?.get(w.sessionId);
        return {
          ...w,
          title: live?.title || w.title || "",
          cwd: live?.cwd || w.cwd || "",
          workspaceTitle: live?.workspaceTitle || "",
          running: Boolean(live?.running),
          deletedInDsh: Boolean(liveById && !live),
          offline: !liveById,
        };
      });
      return {
        conversationId: s.conversationId,
        target,
        active: Boolean(s.active),
        workspaceDir: s.workspaceDir || "",
        activatedAt: s.activatedAt || null,
        exitedAt: s.exitedAt || null,
        updatedAt: s.updatedAt || s.activatedAt || null,
        workers,
      };
    })
    .sort((a, b) => {
      if (a.active !== b.active) return a.active ? -1 : 1;
      return (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0);
    });

  const activeSessions = conversationPools.filter((c) => c.active);

  return {
    version: "1.0.0",
    connections,
    settings,
    httpBridge: bridgePort ? { port: bridgePort, running: true } : { port: null, running: false },
    activeSessions,
    conversationPools,
    recentMessages,
    prunedCount: pruneResult.prunedIds.length,
    pluginRoot: PLUGIN_ROOT,
    bridgeScriptPath: BRIDGE_SCRIPT_PATH,
    dataDir: DATA_DIR,
    updatedAt: new Date().toISOString(),
  };
}

function readAppHtml() {
  const htmlPath = process.env.AGY_DSH_APP_HTML || DEFAULT_HTML_PATH;
  if (!fs.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>agy-dsh 尚未构建</h3><p>未找到 ${htmlPath}，请运行 <code>npm run build:ui</code>。</p></body></html>`;
  }
  return fs.readFileSync(htmlPath, "utf8");
}

const server = new McpServer(
  {
    name: "agy-dsh",
    version: "1.0.0",
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  }
);

// 1. UI Resource for MCP App
server.registerResource(
  "agy-dsh-app",
  APP_URI,
  {
    title: "agy-dsh UI",
    description:
      "Streamlined side-pane control console for autonomous Dynamic Worker Pool DeepSeek Harness orchestration",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: readAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  })
);

// 2. Entrypoint Tool (opens in aux_pane "+" menu and left sidebar global view)
server.registerTool(
  "open_agy_dsh",
  {
    title: "agy-dsh",
    description:
      "Open the agy-dsh side panel to toggle task coordination, adjust concurrency, view each conversation's worker pool, and stop running sessions.",
    inputSchema: {},
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "agy-dsh" },
          { type: "global", title: "agy-dsh" },
        ],
      },
    },
  },
  async () => {
    const state = await buildUiState();
    const statusText = state.connections.map(c =>
      c.connected ? `${TARGET_LABEL[c.target]}已连接（${c.runningCount ?? "?"} 个会话运行中）` :
        `${TARGET_LABEL[c.target]}未连接（${c.error}）`
    ).join("，") || "未安装 DSH 桥接";
    const summary = `agy-dsh 已打开。${statusText}。当前有 ${state.activeSessions.length} 个对话处于指挥模式，每个对话最多并发 ${state.settings.maxConcurrency} 个会话。`;
    return {
      content: [{ type: "text", text: summary }],
      structuredContent: state,
    };
  }
);

const routingFields = {
  conversationId: z.string().trim().min(1).optional().describe("Use the DSH profile bound to this AGY conversation"),
  target: z.enum(["desktop", "web"]).optional().describe("Specify a profile if no conversationId is available"),
};

// 3. List live DeepSeek Harness sessions (for model inspection if explicitly needed)
server.registerTool(
  "dsh_list_sessions",
  {
    title: "列出 DeepSeek Harness 实时会话",
    description:
      "List live sessions currently available in DeepSeek Harness (sessionId, title, cwd, workspaceId, running state).",
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe("Max sessions to return (default: 30)"),
      ...routingFields,
      includeBlank: z.boolean().optional().describe("Include blank placeholder sessions (default: false)"),
    },
  },
  async ({ limit = 30, includeBlank = false, conversationId, target } = {}) => {
    try {
      target = conversationTarget(DATA_DIR, conversationId, target);
      const res = await fetchDshSessions(target);
      const raw = res?.sessions || [];
      const sessions = raw
        .filter((s) => includeBlank || !s.blank)
        .slice(0, limit);
      const payload = { ok: true, target, count: sessions.length, sessions };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `dsh_list_sessions 失败: ${err.message}` }],
      };
    }
  }
);

// 4. Dynamically create a new session in DeepSeek Harness (auto-registers into conversation pool)
server.registerTool(
  "dsh_create_session",
  {
    title: "在 DeepSeek Harness 新建会话并自动入池",
    description:
      "Create a new session in DeepSeek Harness under directory `cwd` (auto-creates folder and matches/registers a DSH Workspace) or `workspaceId`, and automatically record it into the conversation's dynamic worker pool.",
    inputSchema: {
      conversationId: z
        .string()
        .trim().min(1)
        .describe("Current Antigravity conversationId to record this worker into its dynamic pool"),
      cwd: z
        .string()
        .optional()
        .describe("Absolute project/working directory path; created automatically if missing"),
      workspaceId: z
        .string()
        .optional()
        .describe("Optional existing DSH workspaceId (mutually exclusive with cwd)"),
      title: z
        .string()
        .optional()
        .describe("Human-readable title shown in DSH sidebar (e.g. '[AGY] 前端组件')"),
      role: z.string().optional().describe("Worker role label for tracing and pool reuse"),
      agentPreset: z.string().optional().describe("Optional DSH agent preset name"),
      model: z
        .object({
          provider: z.string().min(1),
          model: z.string().min(1),
          reasoningEffort: z.string().optional(),
        })
        .optional()
        .describe("Optional model selection override"),
    },
  },
  async ({ conversationId = "", cwd = "", workspaceId = "", title = "", role = "", agentPreset = "", model }) => {
    try {
      conversationId = resolveTargetConversationId(DATA_DIR, conversationId);
      const target = conversationTarget(DATA_DIR, conversationId);
      const created = await createDshSession({
        target,
        cwd: cwd.trim(),
        workspaceId: workspaceId.trim(),
        title: title.trim(),
        agentPreset: agentPreset.trim(),
        model,
      });
      let poolConvId = null;
      if (created?.sessionId) {
        const added = addWorkerToConversationPool(DATA_DIR, conversationId, {
          target, sessionId: created.sessionId,
          alias: title.trim() || role.trim() || created.workspaceTitle || "",
          title: title.trim(),
          role: role.trim(),
          cwd: created.cwd || cwd.trim(),
        });
        poolConvId = added?.conversationId || null;
      }
      const payload = { ...created, target, poolConversationId: poolConvId };
      return {
        isError: !created?.ok,
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `dsh_create_session 失败: ${err.message}` }],
      };
    }
  }
);

// 5. Send message to a single DSH session
server.registerTool(
  "dsh_send",
  {
    title: "向单个 DeepSeek Harness 会话派单",
    description:
      "Send a directive directly into a live DeepSeek Harness session via the Cordis bridge. Returns messageId and exact zero-polling `waitCommand` (bridge plugin automatically pushes reply on turn completion).",
    inputSchema: {
      conversationId: z
        .string()
        .trim().min(1)
        .describe("Current Antigravity conversationId for dynamic pool tracking and history scoping"),
      sessionId: z.string().min(1).describe("Target DeepSeek Harness sessionId"),
      alias: z.string().optional().describe("Optional worker alias/role label for tracing"),
      message: z.string().min(1).describe("Task directive, review feedback, or approval note"),
      type: z
        .enum(["handshake", "task", "review", "approve", "info"])
        .optional()
        .describe("Message type (default: task)"),
      mode: z
        .enum(["queue", "steer"])
        .optional()
        .describe("Delivery mode into DSH agent inbox (default: queue)"),
      mailboxDir: z
        .string()
        .optional()
        .describe("Shared mailbox directory for zero-polling fs.watch replies"),
    },
  },
  async ({ conversationId = "", sessionId, alias = "", message, type = "task", mode = "queue", mailboxDir = "" }) => {
    try {
      const result = await sendToDshSession({
        conversationId: conversationId.trim(),
        sessionId: sessionId.trim(),
        alias: alias.trim(),
        message,
        type,
        mode,
        mailboxDir: mailboxDir.trim(),
        dataDir: DATA_DIR,
      });
      return {
        isError: !result.ok,
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `dsh_send 失败: ${err.message}` }],
      };
    }
  }
);

// 6. Batch-dispatch tasks to 1..N DSH sessions (reusing pool or dynamically creating)
server.registerTool(
  "dsh_dispatch_many",
  {
    title: "并发派单给多个 DeepSeek Harness 会话（支持动态新建并自动入池）",
    description:
      "Dispatch directives concurrently to 1..N DeepSeek Harness sessions (each task may target an existing `sessionId` or set `create: true` with `cwd` and `title` to create a fresh DSH session automatically and register it into this conversation's dynamic pool). Returns combined zero-polling `waitAnyCommand` and `waitAllCommand`.",
    inputSchema: {
      conversationId: z
        .string()
        .trim().min(1)
        .describe("Current Antigravity conversationId to keep its dynamic worker pool in sync"),
      tasks: z
        .array(
          z.object({
            sessionId: z.string().optional().describe("Existing DSH sessionId (omit when create=true)"),
            create: z
              .boolean()
              .optional()
              .describe("If true and sessionId is omitted, dynamically create a new DSH session"),
            cwd: z.string().optional().describe("Target directory path when create=true"),
            workspaceId: z.string().optional().describe("Optional DSH workspaceId when create=true"),
            title: z.string().optional().describe("Session title when create=true"),
            role: z.string().optional().describe("Optional role label"),
            agentPreset: z.string().optional().describe("Optional DSH agentPreset when create=true"),
            alias: z.string().optional().describe("Worker alias (e.g. frontend, backend, tests)"),
            message: z.string().min(1).describe("Task instruction for this worker"),
            type: z.enum(["handshake", "task", "review", "approve", "info"]).optional(),
            mode: z.enum(["queue", "steer"]).optional(),
          })
        )
        .min(1)
        .max(MAX_CONCURRENCY)
        .describe("List of per-session tasks to dispatch concurrently"),
      mailboxDir: z
        .string()
        .optional()
        .describe("Shared mailbox directory for zero-polling fs.watch replies"),
    },
  },
  async ({ conversationId = "", tasks, mailboxDir = "" }) => {
    const settings = loadSettings(DATA_DIR);
    if (tasks.length > settings.maxConcurrency) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `本次派单数量 (${tasks.length}) 超过当前并发上限 (${settings.maxConcurrency})。请分批派发或在 agy-dsh 面板调高上限。`,
          },
        ],
      };
    }

    let resolvedConvId, target;
    try {
      resolvedConvId = resolveTargetConversationId(DATA_DIR, conversationId);
      target = conversationTarget(DATA_DIR, resolvedConvId);
      const targets = tasks.map((task) => task.sessionId?.trim()).filter(Boolean);
      if (new Set(targets).size !== targets.length) {
        throw new Error("同一批任务不能重复使用同一个 DSH 会话。");
      }
      if (tasks.some((t) => !t.sessionId?.trim() && !t.create)) {
        throw new Error("每个任务请指定 sessionId 或 create: true。");
      }
      if (mailboxDir.trim() && path.relative(getConversationMailboxDir(DATA_DIR, resolvedConvId), mailboxDir.trim())) {
        throw new Error("收件箱与当前对话不匹配，请省略 mailboxDir。");
      }
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
    const resolvedMailbox = getConversationMailboxDir(DATA_DIR, resolvedConvId);

    const settled = await Promise.all(
      tasks.map(async (item, idx) => {
        try {
          let targetSessionId = (item.sessionId || "").trim();
          let createdInfo = null;
          const workerAlias = (item.alias || item.title || `worker-${idx + 1}`).trim();
          if (!targetSessionId) {
            createdInfo = await createDshSession({
              target,
              cwd: (item.cwd || "").trim(),
              workspaceId: (item.workspaceId || "").trim(),
              title: (item.title || workerAlias).trim(),
              agentPreset: (item.agentPreset || "").trim(),
            });
            targetSessionId = createdInfo.sessionId;
            if (resolvedConvId) {
              addWorkerToConversationPool(DATA_DIR, resolvedConvId, {
                target,
                sessionId: targetSessionId,
                alias: workerAlias,
                title: createdInfo.title || item.title || workerAlias,
                role: (item.role || "").trim(),
                cwd: createdInfo.cwd || (item.cwd || "").trim(),
              });
            }
          }

          const sendRes = await sendToDshSession({
            target,
            conversationId: resolvedConvId,
            sessionId: targetSessionId,
            alias: workerAlias,
            message: item.message,
            type: item.type || "task",
            mode: item.mode || "queue",
            mailboxDir: resolvedMailbox,
            dataDir: DATA_DIR,
          });
          return {
            ...sendRes,
            created: Boolean(createdInfo),
            title: createdInfo?.title || item.title || null,
            cwd: createdInfo?.cwd || item.cwd || null,
          };
        } catch (err) {
          return {
            ok: false,
            sessionId: item.sessionId || null,
            alias: item.alias || item.title || `worker-${idx + 1}`,
            error: err.message,
          };
        }
      })
    );

    const okSessions = settled.filter((r) => r.ok && r.sessionId).map((r) => r.sessionId);
    const okMsgIds = settled.filter((r) => r.ok && r.id).map((r) => r.id);

    const waitAnyCommand =
      okSessions.length > 0
        ? buildWaitCommand({
            target, multi: true, sessionIds: okSessions,
            inReplyToIds: okMsgIds,
            mailboxDir: resolvedMailbox,
            dataDir: DATA_DIR,
            mode: "any",
          })
        : null;
    const waitAllCommand =
      okSessions.length > 0
        ? buildWaitCommand({
            target, multi: true, sessionIds: okSessions,
            inReplyToIds: okMsgIds,
            mailboxDir: resolvedMailbox,
            dataDir: DATA_DIR,
            mode: "all",
          })
        : null;

    const payload = {
      ok: okSessions.length > 0,
      conversationId: resolvedConvId || null,
      target, dispatchedCount: okSessions.length,
      failedCount: settled.length - okSessions.length,
      results: settled,
      waitAnyCommand,
      waitAllCommand,
    };

    return {
      isError: okSessions.length === 0,
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  }
);

// 7. Cancel one or all running DSH sessions
server.registerTool(
  "dsh_cancel",
  {
    title: "中止 DeepSeek Harness 会话",
    description:
      "Cancel one DeepSeek Harness session, or all sessions watched by agy-dsh on the selected DSH profile (`all: true`).",
    inputSchema: {
      ...routingFields,
      sessionId: z.string().optional().describe("Target DSH sessionId to cancel"),
      all: z.boolean().optional().describe("Cancel all sessions watched by agy-dsh on the selected DSH profile"),
    },
  },
  async ({ sessionId = "", all = false, conversationId, target }) => {
    try {
      const res = await cancelDshSession({
        target: conversationTarget(DATA_DIR, conversationId, target),
        sessionId: sessionId.trim(),
        all: Boolean(all),
      });
      return {
        isError: !res?.ok,
        content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
        structuredContent: res,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `dsh_cancel 失败: ${err.message}` }],
      };
    }
  }
);

// 8. Inspect agy-dsh status and dynamic worker pools
server.registerTool(
  "dsh_status",
  {
    title: "查看 agy-dsh 状态与动态工作池",
    description:
      "Inspect DeepSeek Harness bridge health, per-conversation dynamic worker pools (with live running/deleted checks), settings, and recent message history.",
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe("Max recent history items (default: 20)"),
    },
  },
  async ({ limit = 20 } = {}) => {
    const state = await buildUiState(limit);
    return {
      content: [{ type: "text", text: JSON.stringify(state, null, 2) }],
      structuredContent: state,
    };
  }
);

// 9. App-Only Tool: Refresh UI state (auto-prunes deleted Antigravity conversations)
server.registerTool(
  "app_get_state",
  {
    title: "Get agy-dsh UI state",
    description: "App-only tool to fetch DSH health, dynamic pools, settings, and message history.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: state,
    };
  }
);

// 10. App-Only Tool: Update concurrency guardrail
server.registerTool(
  "app_update_settings",
  {
    title: "Update agy-dsh settings",
    description: "App-only tool to update maxConcurrency guardrail.",
    inputSchema: {
      maxConcurrency: z.number().int().min(1).max(MAX_CONCURRENCY).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ maxConcurrency }) => {
    saveSettings(DATA_DIR, { maxConcurrency });
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: "已更新设置" }],
      structuredContent: state,
    };
  }
);

// 11. App-Only Tool: Stop one specific running DSH session
server.registerTool(
  "app_cancel_session",
  {
    title: "Cancel one running DSH session",
    description: "App-only tool to stop a single running DeepSeek Harness session.",
    inputSchema: {
      conversationId: z.string().trim().min(1),
      sessionId: z.string().min(1),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ sessionId, conversationId }) => {
    try {
      const target = conversationTarget(DATA_DIR, conversationId);
      const workers = getSessionWorkers(loadSessions(DATA_DIR)[conversationId]);
      if (!workers.some(w => w.sessionId === sessionId)) throw new Error("该会话不属于此工作池。");
      await cancelDshSession({ target, sessionId: sessionId.trim(), all: false });
      const state = await buildUiState();
      return {
        content: [{ type: "text", text: `已中止会话 ${sessionId}` }],
        structuredContent: state,
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `停止失败: ${err.message}` }],
      };
    }
  }
);

// 12. App-Only Tool: One-click stop all running DSH sessions
server.registerTool(
  "app_cancel_all",
  {
    title: "Cancel all agy-dsh tasks",
    description: "Stop sessions watched by agy-dsh on the selected DSH profile across all conversations.",
    inputSchema: { target: routingFields.target },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ target }) => {
    try {
      target = conversationTarget(DATA_DIR, undefined, target);
      const res = await cancelDshSession({ target, all: true });
      const state = await buildUiState();
      return {
        content: [{ type: "text", text: `已中止${TARGET_LABEL[target]} ${res?.cancelled?.length || 0} 个运行中会话` }],
        structuredContent: { ...state, lastCancelResult: res },
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `全停失败: ${err.message}` }],
      };
    }
  }
);

// 13. App-Only Tool: Clean up a dead (deleted-in-DSH) worker entry from a pool
server.registerTool(
  "app_prune_dead_worker",
  {
    title: "Remove deleted DSH session from pool",
    description: "App-only tool to remove an entry from a conversation pool after the user deleted it in DSH.",
    inputSchema: {
      conversationId: z.string().trim().min(1),
      sessionId: z.string().min(1),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ conversationId, sessionId }) => {
    removeWorkerFromConversationPool(DATA_DIR, conversationId, sessionId);
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: "已清理失效会话记录" }],
      structuredContent: state,
    };
  }
);

// 14. App-Only Tool: Clear a conversation pool record manually
server.registerTool(
  "app_clear_session",
  {
    title: "Clear commander conversation pool record",
    description: "App-only tool to clear a persisted conversation pool record by conversationId.",
    inputSchema: {
      conversationId: z.string().min(1),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ conversationId }) => {
    const sessions = loadSessions(DATA_DIR);
    delete sessions[conversationId];
    saveSessions(DATA_DIR, sessions);
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: `已清理对话记录 ${conversationId}` }],
      structuredContent: state,
    };
  }
);

// 15. App-Only Tool: Clear recent message history
server.registerTool(
  "app_clear_history",
  {
    title: "Clear recent message history",
    description: "App-only tool to clear the local recent message timeline (history.jsonl).",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  async () => {
    clearHistory(DATA_DIR);
    const state = await buildUiState();
    return {
      content: [{ type: "text", text: "已清空最近收发记录" }],
      structuredContent: state,
    };
  }
);

await startHttpBridge();
const transport = new StdioServerTransport();
await server.connect(transport);
server.server.onclose = cleanupHttpBridge;
process.stdin.once("end", () => void server.close());
console.error(`[agy-dsh] MCP server ready (dataDir=${DATA_DIR}, httpPort=${bridgePort})`);
