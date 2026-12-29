import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from "../../scripts/limits.mjs";

type Target = "desktop" | "web";
const labels: Record<Target, string> = { desktop: "桌面版", web: "网页版" };
let selected: Target | undefined;

interface PoolWorkerItem {
  sessionId: string;
  alias: string;
  title?: string;
  role?: string;
  cwd?: string;
  workspaceTitle?: string;
  running?: boolean;
  deletedInDsh?: boolean;
  offline?: boolean;
  lastUsedAt?: string;
}

interface ConversationPoolItem {
  target: Target;
  conversationId: string;
  active: boolean;
  workspaceDir?: string;
  activatedAt?: string | null;
  exitedAt?: string | null;
  updatedAt?: string | null;
  workers: PoolWorkerItem[];
}

interface MessageItem {
  target?: Target;
  id?: string;
  timestamp?: string;
  direction?: string;
  type?: string;
  status?: string;
  conversationId?: string | null;
  sessionId?: string;
  alias?: string | null;
  body?: string;
}

interface UiState {
  version?: string;
  connections?: {
    target: Target;
    connected: boolean;
    port?: number | null;
    pid?: number | null;
    version?: string | null;
    activeWatchers?: number;
    totalSessions?: number;
    runningCount?: number;
    error?: string | null;
  }[];
  settings?: {
    maxConcurrency: number;
    maxInlineChars?: number;
  };
  conversationPools?: ConversationPoolItem[];
  recentMessages?: MessageItem[];
  updatedAt?: string;
}

const app = new App({ name: "agy-dsh", version: "1.0.0" }, {});

let state: UiState = {
  conversationPools: [],
  recentMessages: [],
  settings: { maxConcurrency: DEFAULT_CONCURRENCY },
};
let canMessage = false;
let busy = false;
let toastTimer: number | undefined;

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function showToast(text: string, kind: "info" | "success" | "error" = "info") {
  const box = el<HTMLDivElement>("toast");
  box.textContent = text;
  box.className = `toast toast-${kind} show`;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    box.classList.remove("show");
  }, 3600);
}

function escapeHtml(input: string): string {
  return String(input || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(iso?: string | number | null): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return String(iso);
  }
}

function shortId(id: string): string {
  if (!id) return "";
  return id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

function setBusy(next: boolean) {
  busy = next;
  const connected = state.connections?.find(c => c.target === selected)?.connected;
  el<HTMLButtonElement>("btn-enter").disabled = next || !canMessage || !connected;
  for (const button of document.querySelectorAll<HTMLButtonElement>(".target")) button.disabled = next;
  el<HTMLButtonElement>("btn-exit").disabled = next || !canMessage;
  el<HTMLButtonElement>("btn-stop-all").disabled = next || !connected;
  el<HTMLButtonElement>("btn-refresh").disabled = next;
  el<HTMLButtonElement>("btn-clear-history").disabled = next || (state.recentMessages || []).length === 0;
}

function render() {
  const connections = state.connections || [];
  const online = connections.filter(c => c.connected);
  if (!connections.some(c => c.target === selected)) {
    selected = connections.length === 1 ? connections[0].target : online.length === 1 ? online[0].target : undefined;
  }
  const pill = el<HTMLSpanElement>("connection-pill");
  pill.textContent = connections.length ? `${online.length}/${connections.length} 已连接` : "未连接";
  pill.className = online.length ? "pill pill-ok" : "pill pill-warn";
  const targets = el<HTMLDivElement>("targets");
  targets.replaceChildren();
  for (const c of connections) {
    const btn = document.createElement("button");
    btn.className = "target";
    btn.textContent = labels[c.target];
    btn.setAttribute("aria-pressed", String(c.target === selected));
    const status = document.createElement("small");
    status.textContent = !c.connected ? "未连接" : c.error ? "会话列表不可用" :
      `已连接 · ${c.runningCount ?? 0} 个运行中`;
    btn.title = c.error || `PID ${c.pid} · ${c.totalSessions} 个会话`;
    btn.append(status);
    btn.addEventListener("click", () => { selected = c.target; render(); });
    targets.append(btn);
  }
  const current = connections.find(c => c.target === selected);
  el<HTMLDivElement>("target-note").textContent = current?.error ||
    (!connections.length ? "请先安装并启动 DSH 桥接。" : !selected ? "请选择当前对话使用的 DSH 端。" :
      connections.length > 1 ? "每个对话绑定一端。要换端，请新建 AGY 对话。" : "");
  el<HTMLButtonElement>("btn-stop-all").textContent = selected ? `停止${labels[selected]}全部任务` : "停止所选端全部任务";
  el<HTMLButtonElement>("btn-stop-all").title = "仅中止 agy-dsh 在该端跟踪的任务，涉及所有对话。";

  // 2. Surface capability notice
  el<HTMLDivElement>("cap-banner").style.display = canMessage ? "none" : "block";

  // 3. Concurrency guardrail
  const maxInput = el<HTMLInputElement>("input-max-concurrency");
  if (document.activeElement !== maxInput) {
    maxInput.value = String(state.settings?.maxConcurrency || DEFAULT_CONCURRENCY);
  }

  // 4. Per-conversation Dynamic Worker Pools (read-only observation + emergency stop)
  const poolBox = el<HTMLDivElement>("pool-list");
  const pools = state.conversationPools || [];
  const activeCount = pools.filter((p) => p.active).length;
  el<HTMLSpanElement>("pool-summary").textContent =
    pools.length > 0 ? `${activeCount} 个指挥中 / 共 ${pools.length} 个对话池` : "暂无工作池";

  if (pools.length === 0) {
    const commands = connections.map(c => `<code>/agy-dsh-${escapeHtml(c.target)}</code>`).join(" 或 ");
    poolBox.innerHTML = `<div class="muted-note">${commands
      ? `点击上方「进入指挥模式」，或在对话中选择 ${commands}。Antigravity 会根据任务需要创建并管理 DSH 会话。`
      : "安装 DSH 桥接并重新加载 Antigravity 后，即可从 / 菜单进入指挥模式。"}</div>`;
  } else {
    poolBox.innerHTML = pools
      .map((p) => {
        const statusBadge = p.active
          ? `<span class="badge badge-live">🟢 指挥中</span>`
          : `<span class="badge badge-paused">⏸ 已暂停 · 工作池保留</span>`;
        const workersHtml =
          p.workers.length === 0
            ? `<div class="muted-note">尚未派生 DSH 会话（下达任务后由 Antigravity 自动按需创建）。</div>`
            : `<div class="worker-list">${p.workers
                .map((w) => {
                  const title = w.title || w.alias || shortId(w.sessionId);
                  let stateTag = `<span class="tag">空闲</span>`;
                  let actionBtn = "";
                  if (w.offline) {
                    stateTag = `<span class="tag tag-warn">状态未知</span>`;
                  } else if (w.deletedInDsh) {
                    stateTag = `<span class="tag tag-warn">已删除</span>`;
                    actionBtn = `<button class="btn btn-xs btn-ghost" data-prune-worker="${escapeHtml(p.conversationId)}|${escapeHtml(w.sessionId)}">清理</button>`;
                  } else if (w.running) {
                    stateTag = `<span class="badge badge-live">运行中</span>`;
                    actionBtn = `<button class="btn btn-xs btn-danger-ghost" data-conversation="${escapeHtml(p.conversationId)}" data-stop-session="${escapeHtml(w.sessionId)}">停止</button>`;
                  }
                  return `
                    <div class="worker-row${w.deletedInDsh ? " worker-row-dead" : ""}">
                      <div class="worker-main">
                        <div class="worker-head">
                          <span class="worker-title">${escapeHtml(title)}</span>
                          ${stateTag}
                          ${w.role ? `<span class="badge badge-role">${escapeHtml(w.role)}</span>` : ""}
                          ${w.workspaceTitle ? `<span class="tag">${escapeHtml(w.workspaceTitle)}</span>` : ""}
                        </div>
                        <div class="worker-sub mono">${escapeHtml(shortId(w.sessionId))}${w.cwd ? ` · ${escapeHtml(w.cwd)}` : ""}</div>
                      </div>
                      ${actionBtn ? `<div class="worker-act">${actionBtn}</div>` : ""}
                    </div>
                  `;
                })
                .join("")}</div>`;

        return `
          <div class="pool-card${p.active ? " pool-card-active" : ""}">
            <div class="pool-head">
              ${statusBadge}<span class="tag">${labels[p.target]}</span>
              <span class="pool-conv mono" title="${escapeHtml(p.conversationId)}">对话 ${escapeHtml(shortId(p.conversationId))} · ${escapeHtml(formatTime(p.updatedAt))}</span>
              <button class="btn btn-xs btn-danger-ghost" data-clear-pool="${escapeHtml(p.conversationId)}" title="清空该对话的插件侧工作池记录">清空记录</button>
            </div>
            ${workersHtml}
          </div>
        `;
      })
      .join("");
  }

  // 5. Recent messages timeline
  const msgList = el<HTMLDivElement>("msg-list");
  const msgs = state.recentMessages || [];
  if (msgs.length === 0) {
    msgList.innerHTML = `<div class="muted-note">暂无收发记录。</div>`;
  } else {
    msgList.innerHTML = msgs
      .slice(0, 14)
      .map((m) => {
        const isOut = m.direction === "agy->dsh";
        const dirBadge = isOut
          ? `<span class="badge badge-out">AGY → DSH</span>`
          : `<span class="badge badge-in">DSH → AGY</span>`;
        const tag = m.type || m.status || "";
        const isNeedInput = m.status === "need_input";
        const workerTag = m.alias || (m.sessionId ? shortId(m.sessionId) : "");
        const preview = String(m.body || "").replace(/\s+/g, " ").slice(0, 180);
        return `
          <div class="msg-item${isNeedInput ? " msg-warn" : ""}">
            <div class="msg-head">
              ${dirBadge}
              ${m.target ? `<span class="tag">${labels[m.target]}</span>` : ""}
              ${workerTag ? `<span class="tag">${escapeHtml(workerTag)}</span>` : ""}
              ${tag ? `<span class="tag${isNeedInput ? " tag-warn" : ""}">${escapeHtml(tag)}</span>` : ""}
              <span class="msg-time">${escapeHtml(formatTime(m.timestamp))}</span>
            </div>
            <div class="msg-body">${escapeHtml(preview)}${(m.body || "").length > 180 ? "…" : ""}</div>
          </div>
        `;
      })
      .join("");
  }

  setBusy(busy);
}

function applyIncomingState(next?: UiState) {
  if (!next || typeof next !== "object") return;
  state = { ...state, ...next };
  render();
}

async function refreshState() {
  setBusy(true);
  try {
    const res = await app.callServerTool({ name: "app_get_state", arguments: {} });
    if (!res.isError && res.structuredContent) {
      applyIncomingState(res.structuredContent as UiState);
    }
  } catch (err) {
    showToast(`刷新失败: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

async function handleEnterCommander() {
  if (!canMessage) {
    showToast("请从具体对话右侧 `+` 面板打开以绑定当前对话", "error");
    return;
  }
  if (!selected) return;
  const taskText = el<HTMLTextAreaElement>("input-task").value.trim();
  const maxC = state.settings?.maxConcurrency || DEFAULT_CONCURRENCY;
  setBusy(true);
  try {
    const lines = [
      `[AGY_DSH:ENTER ${selected}]`,
      `请进入 **DSH 指挥模式**，调度 DeepSeek Harness ${labels[selected]}的会话，并发上限 ${maxC}。优先复用本对话已有的工作池，直到我要求退出。`,
      taskText
        ? `- 任务需求：${taskText}\n- 请根据任务复杂度自行决定新建或复用几个 DSH 会话，派单后立即启动零轮询 \`wait\` 等待结果并审查验收。`
        : `- 请简短确认已进入 DSH 指挥模式（若本对话有保留的工作池可顺带提一句），等待我下达任务。`,
    ];

    const sendRes = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: lines.join("\n") }],
    });

    if (sendRes?.isError) {
      showToast("宿主拒绝发送启动消息，请重试", "error");
    } else {
      el<HTMLTextAreaElement>("input-task").value = "";
      showToast("已请求进入 DSH 指挥模式", "success");
      window.setTimeout(refreshState, 900);
    }
  } catch (err) {
    showToast(`启动失败: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

async function handleExitCommander() {
  if (!canMessage) {
    showToast("当前视图没有绑定对话，无法发送退出消息", "error");
    return;
  }
  setBusy(true);
  try {
    const sendRes = await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: "[AGY_DSH:EXIT]\n退出 DSH 指挥模式，恢复普通模式（保留本对话动态工作池，后续再次进入时自动续接）。",
        },
      ],
    });
    if (sendRes?.isError) {
      showToast("退出消息被拒绝", "error");
    } else {
      showToast("已退出指挥模式（本对话工作池已保留）", "success");
      window.setTimeout(refreshState, 900);
    }
  } catch (err) {
    showToast(`退出失败: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

async function handleStopAll() {
  setBusy(true);
  try {
    const res = await app.callServerTool({ name: "app_cancel_all", arguments: { target: selected } });
    if (res.isError) {
      showToast("停止失败，请确认所选端正在运行", "error");
    } else {
      if (res.structuredContent) applyIncomingState(res.structuredContent as UiState);
      showToast(res.content?.[0]?.type === "text" ? res.content[0].text : "已发送中止指令", "success");
    }
  } catch (err) {
    showToast(`全停出错: ${(err as Error).message}`, "error");
  } finally {
    setBusy(false);
  }
}

function wireEvents() {
  el<HTMLButtonElement>("btn-enter").addEventListener("click", handleEnterCommander);
  el<HTMLButtonElement>("btn-exit").addEventListener("click", handleExitCommander);
  el<HTMLButtonElement>("btn-refresh").addEventListener("click", refreshState);
  el<HTMLButtonElement>("btn-stop-all").addEventListener("click", handleStopAll);
  el<HTMLButtonElement>("btn-clear-history").addEventListener("click", async () => {
    setBusy(true);
    try {
      const res = await app.callServerTool({ name: "app_clear_history", arguments: {} });
      if (!res.isError && res.structuredContent) {
        applyIncomingState(res.structuredContent as UiState);
        showToast("已清空最近收发记录", "info");
      }
    } catch (err) {
      showToast(`清空失败: ${(err as Error).message}`, "error");
    } finally {
      setBusy(false);
    }
  });

  el<HTMLInputElement>("input-max-concurrency").addEventListener("change", async (evt) => {
    const val = Math.max(1, Math.min(MAX_CONCURRENCY, Math.floor(Number((evt.target as HTMLInputElement).value) || DEFAULT_CONCURRENCY)));
    (evt.target as HTMLInputElement).value = String(val);
    try {
      const res = await app.callServerTool({
        name: "app_update_settings",
        arguments: { maxConcurrency: val },
      });
      if (!res.isError && res.structuredContent) {
        applyIncomingState(res.structuredContent as UiState);
        showToast(`最大并发上限已设为 ${val}`, "success");
      }
    } catch (err) {
      showToast(`保存失败: ${(err as Error).message}`, "error");
    }
  });

  document.body.addEventListener("click", async (evt) => {
    const target = evt.target as HTMLElement | null;
    if (!target) return;

    const stopBtn = target.closest<HTMLButtonElement>("[data-stop-session]");
    if (stopBtn && stopBtn.dataset.stopSession) {
      setBusy(true);
      try {
        const res = await app.callServerTool({
          name: "app_cancel_session",
          arguments: { sessionId: stopBtn.dataset.stopSession, conversationId: stopBtn.dataset.conversation },
        });
        if (!res.isError && res.structuredContent) {
          applyIncomingState(res.structuredContent as UiState);
          showToast("已中止该 DSH 会话", "success");
        } else showToast("停止失败，请刷新工作池后重试", "error");
      } catch (err) {
        showToast(`停止失败: ${(err as Error).message}`, "error");
      } finally {
        setBusy(false);
      }
      return;
    }

    const pruneBtn = target.closest<HTMLButtonElement>("[data-prune-worker]");
    if (pruneBtn && pruneBtn.dataset.pruneWorker) {
      const [conversationId, sessionId] = pruneBtn.dataset.pruneWorker.split("|");
      if (conversationId && sessionId) {
        try {
          const res = await app.callServerTool({
            name: "app_prune_dead_worker",
            arguments: { conversationId, sessionId },
          });
          if (!res.isError && res.structuredContent) {
            applyIncomingState(res.structuredContent as UiState);
            showToast("已清理失效会话记录", "info");
          }
        } catch (err) {
          showToast(`清理失败: ${(err as Error).message}`, "error");
        }
      }
      return;
    }

    const clearBtn = target.closest<HTMLButtonElement>("[data-clear-pool]");
    if (clearBtn && clearBtn.dataset.clearPool) {
      try {
        const res = await app.callServerTool({
          name: "app_clear_session",
          arguments: { conversationId: clearBtn.dataset.clearPool },
        });
        if (!res.isError && res.structuredContent) {
          applyIncomingState(res.structuredContent as UiState);
          showToast("已清空该对话工作池记录", "info");
        }
      } catch (err) {
        showToast(`清空失败: ${(err as Error).message}`, "error");
      }
    }
  });
}

app.ontoolresult = (result) => {
  if (result && result.structuredContent) {
    applyIncomingState(result.structuredContent as UiState);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap() {
  wireEvents();
  await app.connect();

  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities();
  canMessage = Boolean(caps?.message);
  render();
  await refreshState();
}

bootstrap().catch((err) => {
  console.error("agy-dsh UI init error:", err);
  showToast(`初始化失败: ${err.message}`, "error");
});
