import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from "../scripts/limits.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const entryFile = path.join(__dirname, "src", "app.ts");
const outDir = path.join(__dirname, "dist");
const outHtml = path.join(outDir, "app.html");

const result = await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
});

const jsCode = result.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");

const css = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--color-background-primary, #111418);
  color: var(--color-text-primary, #e6edf3);
  font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
  font-size: 13px;
  line-height: 1.45;
}
.shell {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 720px;
  margin: 0 auto;
}
.topbar {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.brand {
  font-size: 15px;
  font-weight: 600;
  margin: 0;
}
.topbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
}
.targets { display: flex; gap: 8px; }
.target { flex: 1; padding: 8px; background: transparent; color: inherit; border: 1px solid var(--color-border-primary, #8886); border-radius: 8px; cursor: pointer; font: inherit; }
.target[aria-pressed="true"] { border-color: #0ea5e9; background: rgba(14, 165, 233, .12); }
.target small { display: block; margin-top: 4px; font-size: 11px; }
.pill {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.25));
  white-space: nowrap;
}
.pill-ok {
  background: var(--color-background-success, rgba(34, 197, 94, 0.14));
  color: var(--color-text-success, #16a34a);
  border-color: var(--color-border-success, rgba(34, 197, 94, 0.35));
}
.pill-warn {
  background: var(--color-background-warning, rgba(245, 158, 11, 0.15));
  color: var(--color-text-warning, #d97706);
  border-color: var(--color-border-warning, rgba(245, 158, 11, 0.35));
}
.card {
  background: var(--color-background-secondary, rgba(128,128,128,0.06));
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.22));
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.section-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary, #6b7280);
  letter-spacing: 0.02em;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field label {
  font-size: 11.5px;
  color: var(--color-text-secondary, #6b7280);
}
.guard-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.num-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-secondary, #6b7280);
}
input[type="number"], textarea {
  background: var(--color-background-primary, #ffffff);
  color: var(--color-text-primary, inherit);
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
  border-radius: 7px;
  padding: 6px 8px;
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
}
input[type="number"] {
  width: 62px;
  text-align: center;
}
textarea {
  width: 100%;
  resize: vertical;
  min-height: 58px;
}
input:focus, textarea:focus {
  border-color: var(--color-ring-info, #0284c7);
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.btn {
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 7px 12px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.12s ease, transform 0.08s ease;
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn:active:not(:disabled) {
  transform: translateY(1px);
}
.btn-primary {
  flex: 1 1 200px;
  background: #0284c7;
  color: #ffffff;
}
.btn-primary:hover:not(:disabled) {
  background: #0369a1;
}
.btn-danger {
  background: var(--color-background-danger, rgba(239, 68, 68, 0.14));
  color: var(--color-text-danger, #dc2626);
  border-color: var(--color-border-danger, rgba(239, 68, 68, 0.35));
}
.btn-ghost {
  background: transparent;
  color: var(--color-text-primary, inherit);
  border-color: var(--color-border-primary, rgba(128,128,128,0.28));
}
.btn-danger-ghost {
  background: transparent;
  color: var(--color-text-danger, #dc2626);
  border-color: var(--color-border-danger, rgba(239, 68, 68, 0.32));
}
.btn-xs {
  padding: 3px 8px;
  font-size: 11px;
}
.cap-banner {
  background: var(--color-background-info, rgba(56, 189, 248, 0.14));
  color: var(--color-text-info, #0284c7);
  border: 1px solid var(--color-border-info, rgba(56, 189, 248, 0.35));
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
}
.muted-note {
  font-size: 12px;
  color: var(--color-text-secondary, #6b7280);
}
.pool-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 300px;
  overflow-y: auto;
}
.pool-card {
  flex-shrink: 0;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.22));
  border-radius: 8px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--color-background-primary, transparent);
}
.pool-card-active {
  border-color: var(--color-border-success, rgba(34, 197, 94, 0.42));
  background: var(--color-background-tertiary, rgba(34, 197, 94, 0.06));
}
.pool-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.pool-conv {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
  margin-right: auto;
}
.worker-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.worker-row {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 7px;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.18));
  background: var(--color-background-secondary, rgba(128,128,128,0.05));
}
.worker-row-dead {
  opacity: 0.72;
  border-style: dashed;
}
.worker-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.worker-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.worker-title {
  font-weight: 600;
  font-size: 12.5px;
}
.worker-sub {
  color: var(--color-text-secondary, #6b7280);
  word-break: break-all;
}
.worker-act {
  flex-shrink: 0;
}
.msg-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}
.msg-item {
  flex-shrink: 0;
  border: 1px solid var(--color-border-primary, rgba(128,128,128,0.18));
  border-radius: 7px;
  padding: 7px 9px;
  background: var(--color-background-primary, transparent);
}
.msg-warn {
  border-color: rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.08);
}
.msg-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  flex-wrap: wrap;
}
.msg-time {
  margin-left: auto;
  font-size: 11px;
  color: var(--color-text-tertiary, #6b7280);
}
.msg-body {
  font-size: 12px;
  word-break: break-word;
}
.badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
}
.badge-live {
  background: rgba(34, 197, 94, 0.16);
  color: #16a34a;
}
.badge-paused {
  background: rgba(107, 114, 128, 0.16);
  color: #6b7280;
}
.badge-role {
  background: rgba(139, 92, 246, 0.16);
  color: #7c3aed;
}
.badge-out {
  background: rgba(56, 189, 248, 0.16);
  color: #0284c7;
}
.badge-in {
  background: rgba(6, 182, 212, 0.16);
  color: #0891b2;
}
@media (prefers-color-scheme: dark) {
  .badge-live { color: #4ade80; }
  .badge-paused { color: #9ca3af; }
  .badge-role { color: #c4b5fd; }
  .badge-out { color: #38bdf8; }
  .badge-in { color: #22d3ee; }
}
.tag {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-background-secondary, rgba(128,128,128,0.12));
  color: var(--color-text-secondary, #6b7280);
}
.tag-warn {
  background: rgba(245, 158, 11, 0.18);
  color: #d97706;
}
.divider {
  border: none;
  border-top: 1px solid var(--color-border-primary, rgba(128,128,128,0.18));
  margin: 2px 0;
}
.toast {
  position: fixed;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%) translateY(16px);
  opacity: 0;
  pointer-events: none;
  padding: 7px 12px;
  border-radius: 8px;
  font-size: 12px;
  background: #1f2937;
  color: #f9fafb;
  border: 1px solid rgba(255,255,255,0.14);
  transition: opacity 0.18s ease, transform 0.18s ease;
  z-index: 99;
}
.toast.show {
  opacity: 1;
  transform: translateX(-50%) translateY(0);
}
.toast-success { border-color: rgba(34, 197, 94, 0.5); }
.toast-error { border-color: rgba(239, 68, 68, 0.5); }
`;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>agy-dsh</title>
  <style>${css}</style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <h1 class="brand">agy-dsh</h1>
      <div class="topbar-right">
        <span id="connection-pill" class="pill">检测中…</span>
        <button id="btn-refresh" class="btn btn-xs btn-ghost">刷新</button>
      </div>
    </div>

    <div id="cap-banner" class="cap-banner" style="display:none">
      当前为全局视图，未绑定到具体对话。请到某个对话里说 <strong>打开 agy-dsh</strong> 或点右侧辅助栏 <strong>+ → agy-dsh</strong>，即可一键控制当前对话。
    </div>

    <div class="card">
      <div class="section-title">
        <span>指挥模式</span>
      </div>
      <div class="targets" role="group" aria-label="选择 DSH 端" id="targets"></div>
      <div class="muted-note" id="target-note"></div>
      <div class="field">
        <label for="input-task">首轮任务（可选，留空仅开启指挥模式）</label>
        <textarea id="input-task" placeholder="写下需求，Antigravity 会拆分任务、调度所选端的 DSH 会话并审查结果。"></textarea>
      </div>
      <div class="btn-row">
        <button id="btn-enter" class="btn btn-primary">进入指挥模式</button>
        <button id="btn-exit" class="btn btn-danger">退出指挥模式</button>
      </div>
      <hr class="divider" />
      <div class="guard-row">
        <div class="num-wrap">
          <label for="input-max-concurrency">每个对话最多并发</label>
          <input id="input-max-concurrency" type="number" min="1" max="${MAX_CONCURRENCY}" value="${DEFAULT_CONCURRENCY}" />
        </div>
        <button id="btn-stop-all" class="btn btn-xs btn-danger-ghost">停止所选端全部任务</button>
      </div>
    </div>

    <div class="card">
      <div class="section-title">
        <span>工作池</span>
        <span id="pool-summary" class="muted-note">加载中…</span>
      </div>
      <div id="pool-list" class="pool-list"></div>
    </div>

    <div class="card">
      <div class="section-title">
        <span>最近收发记录</span>
        <button id="btn-clear-history" class="btn btn-xs btn-ghost">清空</button>
      </div>
      <div id="msg-list" class="msg-list"></div>
    </div>
  </div>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>
  <script>${jsCode}</script>
</body>
</html>
`;

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outHtml, html, "utf8");
console.log(`Built minimal MCP App UI -> ${outHtml} (${Buffer.byteLength(html, "utf8")} bytes)`);
