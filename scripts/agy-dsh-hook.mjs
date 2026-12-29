#!/usr/bin/env node
/**
 * agy-dsh-hook.mjs — PreInvocation lifecycle hook for persistent,
 * per-conversation autonomous Dynamic Worker Pool Commander Mode.
 *
 * Design principles:
 *   1. User only controls ENTER / EXIT of coordination mode (no manual session binding).
 *   2. Antigravity autonomously creates, reuses, and scales DSH sessions inside
 *      this conversation's dynamic worker pool (`sessions[conversationId].workers`).
 *   3. Exiting Commander Mode sets `active: false` while PRESERVING the conversation's
 *      dynamic worker pool so re-entering seamlessly resumes the same pool.
 *   4. Deleted Antigravity conversations are automatically pruned (no stale data left behind).
 *   5. Anti-token-bloat: 0 tokens on non-commander turns and normal subsequent turns.
 */

import fs from "node:fs";
import crypto from "node:crypto";
import { commandName, TARGET_LABEL } from "./targets.mjs";
import {
  availableTargets,
  checkDshHealth,
  selectTarget,
  resolveDataDir,
  getConversationMailboxDir,
  loadSessions,
  saveSessions,
  loadSettings,
  getSessionWorkers,
  pruneDeletedConversations,
} from "./shared.mjs";

function isExitCommand(text, isActive) {
  if (!text) return false;
  if (/\[AGY_DSH:EXIT\]/i.test(text)) return true;
  if (!isActive) return false;
  const trimmed = text.trim();
  const exitPatterns = [
    /^(请)?(退出|结束|关闭|停止|解除)\s*(dsh|deepseek(\s*harness)?)?\s*(多兵团)?(指挥|commander)(模式)?[。！!.\s]*$/i,
    /(退出\s*dsh\s*指挥|退出\s*deepseek\s*指挥|退出指挥模式|结束指挥模式|解除指挥模式|关闭指挥模式)/i,
    /\b(exit|stop|leave|disable)\s+(dsh\s+|deepseek\s+)?commander\s*mode\b/i,
  ];
  return exitPatterns.some((re) => re.test(trimmed));
}

function parseEntry(text) {
  // Match the whole command, not prefixes such as /agy-dsh-webhook.
  // Older raw prompts used a space between the plugin name and the target.
  const slash = text.trim().match(/^\/agy-dsh(?:(?:-|\s+)(desktop|web))?(?=\s|$)/i);
  const match = slash || text.match(/\[AGY_DSH:ENTER(?:_MULTI)?(?: (desktop|web))?\]/i);
  return match && { target: match[1]?.toLowerCase() };
}

function buildCommanderSystemDirective(session, settings, mode = "active") {
  const workers = getSessionWorkers(session);
  const maxConcurrency = settings.maxConcurrency;
  const mailboxDir = session.mailboxDir;
  const workspaceDir = session.workspaceDir || "";

  const header =
    mode === "enter"
      ? workers.length > 0
        ? `[DSH 指挥模式已重新激活（已无缝恢复本对话原有动态工作池：${workers.length} 个 DSH 会话）]`
        : `[DSH 指挥模式已激活并持久锁定（全权由你动态调度 DeepSeek Harness 会话）]`
      : `[DSH 指挥模式持续生效中（未退出前保持锁定）]`;

  const lines = [
    header,
    `- 本对话固定使用 DSH ${TARGET_LABEL[session.target || "desktop"]}。列出或取消会话时传 conversationId，审批和提问请用户在同一端处理。不得转发到另一端。`,
    `- 当前对话 ID: \`${session.conversationId}\`（调用 \`dsh_create_session\` / \`dsh_send\` / \`dsh_dispatch_many\` 时请传入此 \`conversationId\`，以自动维护本对话专属动态工作池）`,
    `- 最大并发护栏: 最多同时并发 ${maxConcurrency} 个 DSH 会话`,
    `- 默认目标目录: ${workspaceDir || "当前为空窗口，由你按用户需求指定绝对路径 cwd（目录不存在会自动创建）"}`,
    `- 零轮询收件箱目录: ${mailboxDir}`,
  ];

  if (workers.length > 0) {
    lines.push(`- 本对话动态工作池（已保留的 DSH 会话，优先按职责与目录复用；若会话已被用户删除则按需新建替代）：`);
    workers.forEach((w, idx) => {
      const meta = [w.role ? `角色=${w.role}` : "", w.cwd ? `目录=${w.cwd}` : ""]
        .filter(Boolean)
        .join(" | ");
      lines.push(`  ${idx + 1}. [${w.alias}] sessionId="${w.sessionId}"${meta ? ` (${meta})` : ""}`);
    });
  } else {
    lines.push(
      `- 本对话动态工作池当前为空：无需询问用户“要建几个”，请直接根据任务复杂度自主决策——简单单任务新建 1 个会话，多模块可并行任务拆成多个会话并发执行（新建后会自动登记进本对话工作池，供后续回合复用）。`
    );
  }

  lines.push(
    `- 分工红线：你（Antigravity）负责拆解需求、自主决定会话数量与职责、审查验收与优化打回；DeepSeek Harness 负责具体代码修改、文档编写与命令执行。除非用户明确要求退出或临时授权，否则禁止越权直接代写业务代码。`,
    `- 多会话防冲突：并发修改同一仓库时必须明确各自的独占文件/目录边界（或分配独立 Git worktree），严禁两个会话同时改同一文件。`,
    `- 派单与零轮询收信（严禁轮询/sleep）：单会话调用 \`dsh_send\`，多会话或动态建会话并发优先一次调用 \`dsh_dispatch_many\`（传入 \`conversationId: "${session.conversationId}"\` 与 \`mailboxDir: "${mailboxDir}"\`）；随后立即用 \`run_command\` 启动返回的 \`waitCommand\` / \`waitAnyCommand\` / \`waitAllCommand\`（\`WaitMsBeforeAsync: 500\`, \`NotificationTimeoutSeconds: 600\`）并结束本轮等待事件唤醒。`,
    `- 收到 need_input 时立即提醒用户去该对话绑定的 DSH 端审批，任务仍未结束。只要返回 nextWaitCommand，就按原样运行它继续接收剩余任务。done 才能进入验收，blocked 或 cancelled 需要单独汇报。超长正文按 fullReplyPath 读取。仅收到运行中提醒时保留现有监听。`,
    `- 退出方式：仅当用户在面板点击「退出指挥模式」或明确说「退出指挥模式」/「退出 DSH 指挥模式」时解除锁定（退出后本对话工作池仍会保留，同对话再次进入可无缝续接）。`
  );

  return lines.join("\n");
}

function buildShortAnchorDirective(session, settings) {
  const workers = getSessionWorkers(session);
  const summary = workers.length
    ? `池内 ${workers.length} 个会话（${workers.map((w) => w.alias).slice(0, 4).join("、")}${workers.length > 4 ? "…" : ""}）`
    : "按需动态建会话";
  return `[DSH 指挥模式锁定中] 对话=${session.conversationId}｜${summary}｜并发上限 ${settings.maxConcurrency}｜继续由 DSH 执行、你负责拆单/零轮询收信/审查验收（未退出前勿越权代写）。`;
}

const ANCHOR_EVERY_N_TURNS = 8;

async function entryTarget(requested, existing) {
  if (existing) {
    const pinned = existing.target || "desktop";
    if (requested && requested !== pinned) {
      selectTarget(requested);
      throw new Error(`该对话绑定了${TARGET_LABEL[pinned]}。请新建 AGY 对话后使用 /${commandName(requested)}，原工作池保持不变。`);
    }
    return selectTarget(pinned);
  }
  if (requested) return selectTarget(requested);
  const targets = availableTargets();
  if (targets.length > 1) {
    const health = await Promise.all(targets.map(checkDshHealth));
    const online = health.filter(t => t.connected);
    if (online.length === 1) return online[0].target;
    throw new Error("请使用 /agy-dsh-desktop 或 /agy-dsh-web 指定这个对话要使用的 DSH 端。");
  }
  return selectTarget();
}

async function main() {
  const raw = fs.readFileSync(0, "utf8").trim();
  if (!raw) {
    process.stdout.write("{}");
    return;
  }
  const input = JSON.parse(raw);
  const conversationId = input.conversationId;
  if (!conversationId) {
    process.stdout.write("{}");
    return;
  }

  const dataDir = resolveDataDir();
  // Automatically clean up data for any deleted Antigravity conversations
  pruneDeletedConversations(dataDir, { protectConversationId: conversationId });

  let sessions = loadSessions(dataDir);
  const settings = loadSettings(dataDir);
  let existing = sessions[conversationId] || null;
  const lastUserInput = String(input.lastUserInput || "");
  const workspaceDir =
    (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) ||
    input.cwd ||
    "";
  const defaultMailboxDir = getConversationMailboxDir(dataDir, conversationId);

  const curSteps =
    typeof input.initialNumSteps === "number" && Number.isFinite(input.initialNumSteps)
      ? input.initialNumSteps
      : null;
  const turnHash = crypto.createHash("sha1").update(lastUserInput).digest("hex").slice(0, 12);
  const prevSteps =
    typeof existing?.lastInitialNumSteps === "number" ? existing.lastInitialNumSteps : null;
  const compacted = prevSteps !== null && curSteps !== null && curSteps < prevSteps;

  // Expanded skills include instructions explaining how to exit. Only look for
  // natural-language exit requests outside an explicit entry command.
  const entry = parseEntry(lastUserInput);
  if (!entry && isExitCommand(lastUserInput, Boolean(existing && existing.active))) {
    if (existing && !existing.active && existing.lastExitedInputHash === turnHash) {
      process.stdout.write("{}");
      return;
    }
    const preservedWorkers = getSessionWorkers(existing);
    if (existing) {
      sessions[conversationId] = {
        ...existing,
        active: false,
        conversationId,
        workers: preservedWorkers,
        lastExitedInputHash: turnHash,
        lastEnterInputHash: null,
        lastUserInputHash: turnHash,
        lastInitialNumSteps: curSteps,
        exitedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      saveSessions(dataDir, sessions);
    }
    const poolNote =
      preservedWorkers.length > 0
        ? `本对话工作池中的 ${preservedWorkers.length} 个 DSH 会话已保留，同对话再次进入指挥模式时将自动无缝续接。`
        : "";
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage:
                `[DSH 指挥模式已退出] 当前对话已恢复普通 Antigravity 模式。${poolNote}请向用户简短确认已退出指挥模式。`,
            },
          },
        ],
      })
    );
    return;
  }

  // 2. Slash command, expanded skill or panel button. Preserve the original pool.
  if (entry) {
    // Deduplicate across tool steps & background wakeups within the same enter turn
    if (existing && existing.active && !compacted && existing.lastEnterInputHash === turnHash) {
      existing.lastInitialNumSteps = curSteps;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write("{}");
      return;
    }

    let target;
    try {
      target = await entryTarget(entry.target, existing);
      // A health request can overlap a dispatch or an entry in a second AGY chat.
      // Reload before writing so these updates survive target selection.
      sessions = loadSessions(dataDir);
      existing = sessions[conversationId] || null;
      if (existing && (existing.target || "desktop") !== target) {
        throw new Error("该对话的绑定已变更，请刷新工作池后重试。");
      }
    } catch (error) {
      const systemMessage = "本次未进入新的指挥模式。不要派单，向用户说明：" + error.message;
      process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage } }] }));
      return;
    }
    const preservedWorkers = getSessionWorkers(existing);
    const now = new Date().toISOString();
    const nextSession = {
      active: true,
      target,
      conversationId,
      workers: preservedWorkers,
      workspaceDir: workspaceDir || existing?.workspaceDir || "",
      mailboxDir: defaultMailboxDir,
      activatedAt: now,
      updatedAt: now,
      lastEnterInputHash: turnHash,
      lastExitedInputHash: null,
      lastUserInputHash: turnHash,
      lastInitialNumSteps: curSteps,
      turnsSinceAnyInject: 0,
    };
    sessions[conversationId] = nextSession;
    saveSessions(dataDir, sessions);

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: buildCommanderSystemDirective(nextSession, settings, "enter"),
            },
          },
        ],
      })
    );
    return;
  }

  // 3. Persistent lock on subsequent turns (0 tokens on normal turns & tool steps)
  if (existing && existing.active) {
    if (!existing.mailboxDir) existing.mailboxDir = defaultMailboxDir;
    if (!existing.workspaceDir && workspaceDir) existing.workspaceDir = workspaceDir;
    existing.lastEnterInputHash = null;
    existing.lastExitedInputHash = null;

    if (compacted) {
      existing.lastUserInputHash = turnHash;
      existing.lastInitialNumSteps = curSteps;
      existing.turnsSinceAnyInject = 0;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write(
        JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: buildCommanderSystemDirective(existing, settings, "active"),
              },
            },
          ],
        })
      );
      return;
    }

    // Same user turn continuing across tool calls / background task wakeups -> 0 tokens
    if (existing.lastUserInputHash === turnHash) {
      existing.lastInitialNumSteps = curSteps;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write("{}");
      return;
    }

    existing.lastUserInputHash = turnHash;
    existing.lastInitialNumSteps = curSteps;

    const turnsSince = (Number(existing.turnsSinceAnyInject) || 0) + 1;
    if (turnsSince >= ANCHOR_EVERY_N_TURNS) {
      existing.turnsSinceAnyInject = 0;
      sessions[conversationId] = existing;
      saveSessions(dataDir, sessions);
      process.stdout.write(
        JSON.stringify({
          injectSteps: [
            {
              systemMessage: {
                systemMessage: buildShortAnchorDirective(existing, settings),
              },
            },
          ],
        })
      );
      return;
    }

    existing.turnsSinceAnyInject = turnsSince;
    sessions[conversationId] = existing;
    saveSessions(dataDir, sessions);
    process.stdout.write("{}");
    return;
  }

  // 4. Normal conversation (0 tokens)
  process.stdout.write("{}");
}

try {
  await main();
} catch {
  process.stdout.write("{}");
}
