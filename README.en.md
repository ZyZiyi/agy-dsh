<p align="center"><img src="assets/logo.svg" width="72" alt="agy-dsh"></p>

<h1 align="center">agy-dsh</h1>

<p align="center">
  Use <strong>Google Antigravity</strong> as your commander to orchestrate multiple <strong>DeepSeek Harness</strong> (Desktop or local Web) sessions in parallel and review their work automatically.
</p>

<p align="center">
  <a href="./README.md">中文</a> | <strong>English</strong>
</p>

---

## What It Does

**agy-dsh** connects **Google Antigravity** and **DeepSeek Harness (DSH)** into a smooth multi-session workflow:

- **Clear division of labor**: You describe the goal in Antigravity—it breaks down tasks, assigns work, and reviews the results. DeepSeek Harness handles the actual coding, commands, and testing.
- **Parallel execution**: Each Antigravity conversation can run up to **6** DSH sessions at once by default (configurable from **1 to 32** in the sidebar)—for example, one session building a feature while another writes tests.
- **Full visibility and control**: Watch progress live in DSH, approve or reject permission prompts yourself, and stop any task whenever you want.
- **Desktop & Web, side by side**: Supports running both DSH Desktop and the local Web edition (npm) at the same time; different Antigravity conversations can bind to different targets.
- **Persistent session pools**: Each conversation keeps its own worker pool. Exit Commander Mode anytime and pick up right where you left off later.

---

## Quick Start (3 Steps)

### Step 1: Prerequisites

Make sure the following are installed on the same machine:

1. **Google Antigravity** (with support for local plugins, PreInvocation Hooks, and MCP Apps)
2. **Node.js** (≥ 18.14.1; 22 or 24 LTS recommended) and **npm**
3. **DeepSeek Harness** (choose Desktop, Web, or both; DSH must support `sessionController.observeState()`):
   - **Desktop**: Install DeepSeek Harness Desktop, **launch it once** to initialize its `desktop` profile, then **quit completely**.
   - **Web (npm)**: Install `@deepseek-ai/dsh` and `pnpm` globally, verify `dsh --version` and `pnpm --version` work, and **stop** any running `dsh web` process.
     ```bash
     # Check the Node.js requirement for @deepseek-ai/dsh (e.g., 0.4.0-rc.1 requires Node ^24.22.3 || >=26.13.1)
     npm view @deepseek-ai/dsh engines

     # Global install
     npm install -g @deepseek-ai/dsh pnpm
     ```

### Step 2: Download & Install

1. Go to GitHub **Releases → Latest → Assets**, download **`agy-dsh.zip`**, and unzip it.
2. Open a terminal inside the extracted `agy-dsh` folder (the one containing `plugin.json`) and run:

```bash
# Auto-detect and set up all installed DSH targets (recommended)
node scripts/install.mjs
```

> **Windows users** can also run `.\install.ps1` in PowerShell.
>
> **Important**: Do **not** drag-and-drop the ZIP directly into Antigravity. You must run the installer script—it mounts the bridge plugin into DSH and generates the matching `/` slash commands. An internet connection is required on first install (`npm ci --omit=dev`).

To install only one target, pass `--target`:

```bash
node scripts/install.mjs --target desktop   # Desktop only
node scripts/install.mjs --target web       # Web (npm) only
node scripts/install.mjs --target both      # Both targets
```

### Step 3: Launch & Start Commanding

1. **Start DSH**:
   - Desktop: Open DeepSeek Harness Desktop.
   - Web: Run `dsh web` in a terminal, open the local URL shown, and keep it running.
   - Make sure your model is configured in DSH.
2. **Restart or reload Antigravity**.
3. **Enter Commander Mode** using either option:
   - **Slash command**: In a new conversation, type `/agy-dsh-` and pick `/agy-dsh-desktop` or `/agy-dsh-web`. You can include your first task right after the command:
     ```text
     /agy-dsh-web Read the README in the current directory and summarize what this project does and how to run it. Read-only, do not edit files.
     ```
   - **Sidebar panel**: Click **+ → agy-dsh** on the right side of the conversation to check connection status, select your target, and click **Enter Commander Mode** (`进入指挥模式`).

---

## Everyday Usage

### Recommended First Test

Start with a quick **read-only task** to confirm the end-to-end connection works:

> Ask a DSH session to read the README in the current directory and summarize the project's purpose and how to run it. Read-only—do not modify any files. Review the findings when it finishes.

Here is what happens next:

1. Antigravity spawns a DSH session on your bound target and dispatches the task.
2. Watch the session live in DSH. If an approval or permission prompt appears, review and approve/deny it directly in DSH (Antigravity is notified right away and will never approve on your behalf).
3. Once complete, Antigravity automatically receives the result and verifies it.
4. When you're done, click **Exit Commander Mode** (`退出指挥模式`) in the sidebar—or simply tell Antigravity to exit Commander Mode.

### Good to Know

- **One target per conversation**: Want to use Desktop and Web at the same time? Open two Antigravity conversations and bind each to a different target. If one target goes offline, tasks will never silently reroute to the other.
- **Avoid conflicts when running in parallel**: Up to 6 concurrent sessions run by default (adjustable from 1 to 32 in the sidebar). When editing the same repository in parallel, assign non-overlapping files or separate Git worktrees.
- **Exit vs. Stop**:
  - **Exit Commander Mode** (`退出指挥模式`): Pauses orchestration for this conversation while keeping your worker pool intact; already running tasks continue to completion.
  - **Stop** (`停止`) next to a session: Cancels just that single session.
  - **Stop All Desktop/Web Tasks** (`停止桌面版全部任务` / `停止网页版全部任务`) in the sidebar: Cancels **all** agy-dsh-tracked tasks across every conversation on the selected target (the other target is unaffected).
- **Global panel vs. conversation panel**: Use the global panel to inspect status; entering or exiting Commander Mode must be done inside a specific conversation.

---

## Troubleshooting & FAQ

<details>
<summary><strong>1. The installer can't find my DSH CLI</strong></summary>

If DSH is installed in a custom location, pass the executable path explicitly with `--dsh-cli` (replace the paths below with your actual locations):

```powershell
# Windows examples
node scripts/install.mjs --target desktop --dsh-cli "C:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
node scripts/install.mjs --target web --dsh-cli "$(npm prefix -g)\dsh.cmd"
```

When installing both targets at once, use `--desktop-cli` and `--web-cli` separately.

- **macOS Desktop default path**: `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`
- **Linux Desktop default path**: `resources/runtime/cli/bin/dsh` inside your Desktop install directory
- **Note**: The npm CLI cannot manage the Desktop app's reserved `desktop` profile—each target requires its own CLI.

</details>

<details>
<summary><strong>2. <code>/agy-dsh-desktop</code> or <code>/agy-dsh-web</code> doesn't show up in the <code>/</code> menu</strong></summary>

Slash commands are generated automatically based on which bridges installed successfully (Desktop only → `/agy-dsh-desktop`; Web only → `/agy-dsh-web`; both → both commands). Closing DSH temporarily does not remove the menu entries.

If a command is missing:
1. Check the command list printed at the end of the installer output.
2. Restart Antigravity (or run `/skills reload` if using the Antigravity CLI).
3. If the Web bridge failed to mount, verify your Node.js version, pnpm installation, and that `dsh web` starts cleanly. Keep your existing plugin directory and retry with `node scripts/install.mjs --target web`.

</details>

<details>
<summary><strong>3. Connection failed—how do I check what's wrong?</strong></summary>

1. Verify the target DSH instance is running and the bridge plugin is enabled.
2. If you use `DSH_HOME`, make sure the installer, DSH, and Antigravity all share the exact same absolute path.
3. Run the built-in status command from the extracted folder:
   ```bash
   node scripts/agy-dsh.mjs status               # Check all discovered bridges
   node scripts/agy-dsh.mjs status --target web  # Check Web bridge only
   ```
   > Note: The output includes local paths and session details—redact sensitive info before sharing publicly.

</details>

<details>
<summary><strong>4. Are remote servers or custom DSH profiles supported?</strong></summary>

Not yet. Currently, agy-dsh connects only to the local `desktop` and `web` profiles.

</details>

---

## Updating & Uninstalling

### Update or Add the Other Target

1. Quit the relevant DSH instance(s).
2. Re-run `node scripts/install.mjs` in the extracted folder (or pass `--target desktop` / `--target web` to update or add just one target without touching the other).
3. Restart DSH and Antigravity.

### Uninstall

Quit the target DSH instance(s) first. If you plan to uninstall DSH itself, remove the bridge while its CLI is still available:

| Scope | Command |
| --- | --- |
| Web bridge only | `node scripts/install.mjs --uninstall --target web` |
| Desktop bridge only | `node scripts/install.mjs --uninstall --target desktop` |
| All registered targets | `node scripts/install.mjs --uninstall` |

Reload Antigravity afterward to refresh the `/` menu. Keep the plugin folder if the other target is still in use; once all bridges are removed, you can delete `~/.gemini/config/plugins/agy-dsh` and restart Antigravity.

> Uninstalling agy-dsh does **not** delete your original DSH sessions.

---

## Privacy, Local Data & How It Works

### Privacy & Security

- **Localhost only**: The bridge listens exclusively on a random `127.0.0.1` port with a fresh ephemeral token generated on each startup.
- **No credential access**: The plugin never reads DSH login credentials, and release packages contain only code, UI, docs, and tests—no personal configs or history.
- **AI provider note**: Task prompts are processed by the AI models you configure, so avoid putting unnecessary secrets in your tasks.

### How It Works

```text
Antigravity Chat / Sidebar
    │  PreInvocation Hook maintains Commander Mode
    ▼
agy-dsh MCP Server ── Local HTTP ──► DSH Desktop / Web Bridge Plugin
    │                                      │
    │  Manages pool & wait process         │  Subscribes to state, approvals & prompts
    ▼                                      ▼
Wait Process ◄── Local HTTP Push / File Events ── Task Results
```

- **Zero-polling, event-driven delivery**: The wait process uses local HTTP push and `fs.watch` to match replies by session ID and dispatch ID—no polling loops. A single wait listens for up to 24 hours by default and recovers missed replies on restart.
- **Instant approval wake-ups**: Whenever a task hits `need_input`, Antigravity wakes up immediately to notify you while continuing to track any remaining tasks.
- **Context-friendly**: Routine turns avoid re-injecting full system instructions, and replies over 4,000 characters are saved locally with their full file path attached.

<details>
<summary><strong>Local file locations & cleanup behavior</strong></summary>

| Location | Purpose |
| --- | --- |
| `~/.gemini/config/plugins/agy-dsh` | Plugin files and runtime dependencies |
| Antigravity `PLUGIN_DATA` | Worker pools, concurrency settings, activity timeline, and per-conversation inboxes |
| `.agy-dsh-targets.json` (in plugin dir) | Locally recorded list of mounted targets |
| `skills/agy-dsh-desktop/`, `skills/agy-dsh-web/` (in plugin dir) | Generated `/` slash command definitions (removed on uninstall) |
| `~/.dsh/agy-dsh-bridge.desktop.json` | Desktop bridge port & ephemeral token (uses `DSH_HOME` if set) |
| `~/.dsh/agy-dsh-bridge.web.json` | Web bridge port & ephemeral token (uses `DSH_HOME` if set) |

- The sidebar timeline retains up to 200 entries; clicking **Clear** (`清空`) clears only the timeline and leaves inbox archives, saved long replies, and original DSH sessions untouched.
- Local records are automatically cleaned up only when a deleted Antigravity conversation can be reliably confirmed; otherwise data is preserved to prevent accidental loss.

</details>

---

## Development & Packaging

```bash
npm ci
npm run check     # Rebuild sidebar UI and run all tests
npm run package   # Run checks and build agy-dsh.zip per scripts/files.mjs
```

Automated tests use temporary directories and mocked Desktop/Web sessions to cover installation/uninstallation, slash-command generation, dual-target isolation, MCP dispatch, concurrency limits, approval resumption, message matching, and cleanup.

## License

[MIT](./LICENSE)
