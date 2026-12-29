---
name: agy-dsh
disable-slash-command: true
description: >-
  从 agy-dsh 侧栏进入指挥模式或继续已绑定的对话时，按 Hook 给出的目标端调度 DeepSeek Harness 会话。
---

# agy-dsh 协作规范

## 分工

进入指挥模式后，Antigravity 拆解需求、分配工作、审查与验收。本对话绑定的 DeepSeek Harness 桌面版或网页版执行代码修改、文档编写、构建和测试。除非用户退出指挥模式或临时授权，Antigravity 不直接代写业务代码。

每个对话固定使用一个 DSH 端。以 Hook 指定的目标为准。若 Hook 提示选择目标、目标与命令不符或当前端离线，先告知用户，禁止改用另一端派单。要换端，请新建 AGY 对话，在 `/` 菜单选择相应的 agy-dsh 命令。

优先复用本对话工作池中职责和目录匹配的会话。简单任务使用一个会话，独立任务可并行派发。遵守当前并发设置，避免不同会话同时修改同一个文件。跨项目任务应确认目标目录，每项任务写清允许修改的文件范围。默认使用当前工作区，必要时指定绝对路径 `cwd`。

## 派单

- 使用 Hook 提供的当前 `conversationId`。缺少该 ID 时请用户从当前对话进入指挥模式。不要从其他对话借用 ID、收件箱或工作池。
- 使用 `dsh_create_session` 创建会话，使用 `dsh_send` 向已有会话派单。收件箱由服务自动选择。
- 使用 `dsh_dispatch_many` 并行派单。每个任务提供 `message` 和唯一的 `sessionId`。要新建会话时，改用 `create: true` 并设置 `cwd` 或 `workspaceId`，可填写 `role`、`title` 和 `alias`。
- 核对 `failedCount` 与每个任务的返回值。只重试未成功派发的任务。按需用 `dsh_status` 查看 `connections`。调用 `dsh_list_sessions` 或 `dsh_cancel` 时传当前 `conversationId`，不混用两端的会话 ID。

## 等待与验收

用 `run_command` 原样执行返回的 `waitCommand`。并发派单优先执行 `waitAnyCommand`，需要汇齐结果时执行 `waitAllCommand`。每批只启动一种等待方式。

设置 `WaitMsBeforeAsync: 500`、`IsDaemon: false` 和 `NotificationTimeoutSeconds: 600`。随后结束本轮工具调用，等待事件唤醒。避免轮询或 sleep。收到仍在运行的定时提醒时保留等待进程。

1. 查看单个 `message` 或 `received` 数组中每项的 `message`。收到 `need_input` 立即提醒用户去本对话所选端的对应会话确认，禁止代替用户审批。两种等待模式都会因审批提前返回，该端的订阅继续运行。
2. 只要返回 `nextWaitCommand`，就原样执行它继续等待。它携带剩余会话、原派单 ID 和数据目录。不要重新派单或重跑已完成会话的命令。
3. 收到 `done` 后核验实际产物与测试。必要时从 `fullReplyPath` 读取完整结果。未达标则反馈给原会话继续修改。`blocked` 和 `cancelled` 应单独汇报。`complete` 只表示本次等待的任务均已结束。
4. 退出指挥模式只暂停本对话的调度，保留工作池。停止单个任务请指定会话 ID。只有用户明确要求时才对指定端使用 `dsh_cancel` 的 `all: true`，它会停止该端所有对话中 agy-dsh 跟踪的任务。
