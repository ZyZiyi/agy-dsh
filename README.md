<p align="center"><img src="assets/logo.svg" width="72" alt="agy-dsh"></p>

<h1 align="center">agy-dsh</h1>

<p align="center">
  让 <strong>Google Antigravity</strong> 当总指挥，统一调度多个 <strong>DeepSeek Harness</strong>（桌面版 / 网页版）会话并行干活、自动验收。
</p>

<p align="center">
  <strong>中文</strong> | <a href="./README.en.md">English</a>
</p>

---

## 这是什么？

用 **agy-dsh**，你可以把 **Antigravity** 和 **DeepSeek Harness (DSH)** 串成一条协作流水线：

- **分工协作**：你在 Antigravity 里提需求，它负责拆任务、派活、审查验收；DSH 负责具体写代码、跑命令、做测试。
- **多开并行**：一个对话里默认可同时跑 **6** 个 DSH 会话（可在侧栏调到 **1–32**），比如一边写功能、一边补测试。
- **全程可控**：随时在 DSH 里看实时执行过程；遇到高风险操作会弹审批，由你亲自拍板，也可以随时喊停。
- **桌面 / 网页双端可用**：支持 DSH 桌面版和本机网页版（npm）同时运行，不同的 Antigravity 对话可以各用各的端。
- **进度不丢**：工作池按对话独立保存，退出指挥模式后再进来，直接续上原来的会话。

---

## 快速上手（3 步跑起来）

### 第 1 步：准备环境

确保这台电脑上已经装好：

1. **Google Antigravity**（需支持本地插件、PreInvocation Hook 与 MCP Apps）
2. **Node.js**（≥ 18.14.1，推荐 22 / 24 LTS）和 **npm**
3. **DeepSeek Harness**（以下二选一，或两个都装；DSH 需支持 `sessionController.observeState()`）：
   - **用桌面版**：安装 DeepSeek Harness Desktop，**先打开一次**完成初始化，然后**完全退出**。
   - **用网页版（npm）**：全局安装 `@deepseek-ai/dsh` 和 `pnpm`，确认 `dsh --version`、`pnpm --version` 正常，然后**先停掉**正在运行的 `dsh web`。
     ```bash
     # 先查看当前版本对 Node.js 的要求（例如 0.4.0-rc.1 要求 Node ^24.22.3 || >=26.13.1）
     npm view @deepseek-ai/dsh engines

     # 全局安装
     npm install -g @deepseek-ai/dsh pnpm
     ```

### 第 2 步：下载并安装插件

1. 前往 GitHub 仓库的 **Releases → 最新版本 → Assets**，下载 **`agy-dsh.zip`** 并解压。
2. 进入包含 `plugin.json` 的 `agy-dsh` 文件夹，在此打开终端运行安装脚本：

```bash
# 自动检测本机已安装的桌面版 / 网页版，并全部配置好（推荐）
node scripts/install.mjs
```

> **Windows 用户**也可以在 PowerShell 里直接运行 `.\install.ps1`。
>
> **注意**：不要直接把 ZIP 拖进 Antigravity 导入——必须运行上面的安装脚本，它会自动给 DSH 挂上桥接插件，并按安装结果生成对应的 `/` 快捷命令。首次安装需要联网下载依赖（`npm ci --omit=dev`）。

如果只想装其中一端，可以手动指定：

```bash
node scripts/install.mjs --target desktop   # 仅安装桌面版
node scripts/install.mjs --target web       # 仅安装网页版
node scripts/install.mjs --target both      # 同时安装两端
```

### 第 3 步：启动并开始使用

1. **启动 DSH**：
   - 桌面版：直接打开 DeepSeek Harness Desktop。
   - 网页版：在终端运行 `dsh web`，按提示打开本机页面并保持终端不关闭。
   - 确认对应端已经配好模型。
2. **重启或重新加载 Antigravity**。
3. **进入指挥模式**（两种方式任选其一）：
   - **快捷命令**：在新对话中输入 `/agy-dsh-`，按提示选择 `/agy-dsh-desktop`（桌面版）或 `/agy-dsh-web`（网页版）。你也可以直接在命令后面写上任务：
     ```text
     /agy-dsh-web 阅读当前目录的 README，概括项目用途和运行方式。只读，不要修改文件。
     ```
   - **侧栏面板**：点击对话右侧的 **「+ → agy-dsh」**，查看连接状态，选好目标端后点击 **「进入指挥模式」**。

---

## 日常怎么用

### 推荐的第一次体验

刚装好时，建议先发一条**只读任务**测通整条链路：

> 请让一个 DSH 会话阅读当前目录的 README，概括项目用途和运行方式。只读，不修改文件。你来核对结论。

接下来你会看到整个协作过程：

1. Antigravity 自动在绑定的 DSH 里新建会话并派发任务。
2. 你可以在 DSH 界面里实时围观执行过程；如果遇到权限/审批弹窗，核对内容后直接在 DSH 里决定是否批准（Antigravity 也会收到提醒，不会代替你点确认）。
3. 任务跑完后，Antigravity 自动收到结果并帮你核对审查。
4. 用完后点击侧栏的 **「退出指挥模式」**，或在对话里直接说 **「退出指挥模式」** 即可。

### 几个实用须知

- **一个对话绑定一个端**：想同时用桌面版和网页版，开两个 Antigravity 对话分别选择即可。某一端离线时，正在用的任务不会自动切到另一端。
- **并行改代码注意防冲突**：默认最多同时跑 6 个会话（侧栏可调 1–32）。并行修改同一个仓库时，建议拆成互不重叠的文件，或分配不同的 Git worktree。
- **「退出」和「停止」的区别**：
  - **退出指挥模式**：只是暂停本对话的调度，工作池会保留，已经派出去的任务会继续跑完。
  - **单个会话旁的「停止」**：只中止这一个会话。
  - **侧栏的「停止桌面版全部任务 / 停止网页版全部任务」**：会中止所选端**所有对话**里由 agy-dsh 跟踪的任务，另一端不受影响。
- **全局面板 vs 对话面板**：全局面板用来看整体状态；进入或退出指挥模式需要在具体的项目对话里操作。

---

## 常见问题与排障

<details>
<summary><strong>1. 安装时提示找不到 DSH CLI 怎么办？</strong></summary>

如果 DSH 安装在自定义目录，可以通过 `--dsh-cli` 手动指定可执行文件路径（路径请替换为你电脑上的实际位置）：

```powershell
# Windows 单独指定桌面版或网页版
node scripts/install.mjs --target desktop --dsh-cli "C:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
node scripts/install.mjs --target web --dsh-cli "$(npm prefix -g)\dsh.cmd"
```

同时安装两端时，可用 `--desktop-cli` 和 `--web-cli` 分别指定路径。

- **macOS 桌面版默认路径**：`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`
- **Linux 桌面版默认路径**：桌面版安装目录下的 `resources/runtime/cli/bin/dsh`
- **注意**：npm 版 CLI 不能管理桌面版保留的 `desktop` 配置，两者需使用各自的 CLI。

</details>

<details>
<summary><strong>2. 输入 <code>/</code> 看不到 <code>/agy-dsh-desktop</code> 或 <code>/agy-dsh-web</code>？</strong></summary>

快捷命令会根据你**成功安装了哪一端的桥接**自动生成和清理（仅桌面版 → `/agy-dsh-desktop`，仅网页版 → `/agy-dsh-web`，两端都有 → 两个都显示）。临时关闭 DSH 不会让菜单消失。

如果没有出现：
1. 查看安装脚本最后输出的命令列表，确认对应端已挂载成功。
2. 重启 Antigravity（如果用 Antigravity CLI，可执行 `/skills reload`）。
3. 如果网页版挂载失败，先检查 Node.js、pnpm 版本以及 `dsh web` 能否正常启动；保留现有插件目录，再用 `node scripts/install.mjs --target web` 单独重试。

</details>

<details>
<summary><strong>3. 连接不上 DSH，怎么快速自检？</strong></summary>

1. 确认目标端 DSH 正在运行，且桥接插件处于启用状态。
2. 如果你设置了环境变量 `DSH_HOME`，请确保运行安装脚本、启动 DSH 和启动 Antigravity 时使用的是**同一个绝对路径**。
3. 在解压目录运行状态检查命令：
   ```bash
   node scripts/agy-dsh.mjs status               # 查看已发现的所有桥接
   node scripts/agy-dsh.mjs status --target web  # 仅检查网页版
   ```
   > 提示：输出中会包含本机路径和会话信息，公开提 Issue 反馈前请先脱敏。

</details>

<details>
<summary><strong>4. 支持远程服务器或自定义配置名吗？</strong></summary>

暂不支持。目前仅连接本机的 `desktop` 和 `web` 两个配置。

</details>

---

## 更新与卸载

### 更新插件 / 补装另一端

1. 先退出相关的 DSH 实例。
2. 在解压目录重新运行 `node scripts/install.mjs`（如果只想更新或追加某一端，加上 `--target desktop` 或 `--target web`，另一端会保持不变）。
3. 重新启动 DSH 和 Antigravity。

### 卸载插件

卸载前先退出对应的 DSH 实例（如果准备卸载 DSH 本体，请趁 CLI 还能用时**先移除桥接**），再按需执行：

| 移除范围 | 命令 |
| --- | --- |
| 仅移除网页版桥接 | `node scripts/install.mjs --uninstall --target web` |
| 仅移除桌面版桥接 | `node scripts/install.mjs --uninstall --target desktop` |
| 移除所有已登记的端 | `node scripts/install.mjs --uninstall` |

完成后重新加载 Antigravity 以刷新 `/` 菜单。如果另一端还要继续用，请保留插件目录；确认所有桥接都已移除后，手动删除 `~/.gemini/config/plugins/agy-dsh` 并重启 Antigravity 即可。

> 卸载不会删除你原来的 DSH 会话记录。

---

## 隐私、数据与工作原理

### 隐私与安全

- **仅限本机通信**：桥接服务只监听 `127.0.0.1` 的随机端口，每次启动生成新的临时令牌。
- **不碰登录凭据**：插件不读取 DSH 的登录凭据；安装包只包含代码、界面、文档和测试，不会带入他人的配置或历史记录。
- **模型数据提示**：你派发的任务内容会发送给你自己配置的 AI 服务处理，请避免在任务中塞入不必要的敏感信息。

### 工作原理（简述）

```text
Antigravity 对话 / 侧栏
    │  PreInvocation Hook 维护指挥模式
    ▼
agy-dsh MCP 服务 ── 本机 HTTP ──► DSH 桌面版 / 网页版桥接插件
    │                                 │
    │  管理工作池、启动等待进程         │  订阅会话状态、审批与提问
    ▼                                 ▼
等待进程 ◄── 本机 HTTP 推送 / 文件事件 ── 任务结果
```

- **零轮询事件驱动**：等待进程通过本机 HTTP 推送和 `fs.watch` 按会话 ID 与派单 ID 精准匹配回复，不靠定时器轮询；单次监听默认最长 24 小时，重启等待会自动恢复或补收遗漏结果。
- **审批即时唤醒**：一旦任务进入等待审批/输入（`need_input`），会立刻唤醒 Antigravity 提醒你处理，同时保留其余未完成任务的监听。
- **节省上下文**：常规对话不重复塞入长指令；超过 4,000 字符的长回复会自动存成本地文件，并在消息里附上完整路径。

<details>
<summary><strong>查看本机数据存放位置与清理规则</strong></summary>

| 位置 | 用途 |
| --- | --- |
| `~/.gemini/config/plugins/agy-dsh` | 插件程序与运行依赖 |
| Antigravity 提供的 `PLUGIN_DATA` | 工作池、并发上限、收发记录及按对话隔离的收件箱 |
| 插件目录下的 `.agy-dsh-targets.json` | 本机已成功挂载的端列表 |
| 插件目录下的 `skills/agy-dsh-desktop/`、`skills/agy-dsh-web/` | 自动生成的 `/` 快捷命令文件，随卸载自动清理 |
| `~/.dsh/agy-dsh-bridge.desktop.json` | 桌面版桥接端口与临时令牌（设置 `DSH_HOME` 时存于该目录） |
| `~/.dsh/agy-dsh-bridge.web.json` | 网页版桥接端口与临时令牌（设置 `DSH_HOME` 时存于该目录） |

- 面板收发时间线最多保留 200 条；点击「清空」只会清掉时间线，不会删除收件箱归档、长回复文件或 DSH 原会话。
- 当插件能确认某个 Antigravity 对话已被删除时，会自动清理对应的本地记录；无法确认时会保留数据，避免误删。

</details>

---

## 本地开发与打包

```bash
npm ci
npm run check     # 重新构建侧栏 UI 并运行全部测试
npm run package   # 执行检查，并按 scripts/files.mjs 清单打包 agy-dsh.zip
```

自动化测试使用临时目录与模拟的桌面版 / 网页版会话，覆盖安装卸载、菜单生成、双端隔离、MCP 派单、并发限制、审批续接、消息匹配与清理逻辑。

## 许可证

[MIT](./LICENSE)
