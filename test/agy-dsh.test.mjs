import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter, on, once } from "node:events";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-dsh-test-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const dataDir = path.join(tmp, "plugin data");
Object.assign(process.env, {
  DSH_HOME: path.join(tmp, "desktop"),
  PLUGIN_DATA: dataDir,
  AGY_CONVERSATIONS_DIR: path.join(tmp, "conversations"),
});
const shared = await import("../scripts/shared.mjs");
const { apply } = await import("../agy-dsh-bridge/lib/index.js");
function hook(lastUserInput, conversationId = "alpha") {
  const input = JSON.stringify({ conversationId, lastUserInput, workspacePaths: [tmp] });
  return JSON.parse(execFileSync(process.execPath, ["scripts/agy-dsh-hook.mjs"], { input }));
}
function enqueue(mailbox, sessionId, seq, inReplyTo, status = "done") {
  const { inboxDir } = shared.ensureMailboxDirs(mailbox, sessionId);
  shared.atomicWriteJson(path.join(inboxDir, seq + ".json"), { sessionId, inReplyTo, status });
}
function runWait(command) {
  const args = Array.from(command.matchAll(/"([^"]*)"|(\S+)/g), (m) => m[1] ?? m[2]);
  assert.equal(args.shift(), "node");
  assert.equal(args[0], shared.BRIDGE_SCRIPT_PATH);
  const run = promisify(execFile)(process.execPath, [...args, "--timeout-sec", "6"], { timeout: 9000 });
  return { child: run.child, result: run.then(({ stdout }) => JSON.parse(stdout)) };
}

test("hook enters, deduplicates and restores only this conversation's pool", () => {
  assert.deepEqual(hook("hello"), {});
  assert.ok(hook("/agy-dsh").injectSteps);
  assert.deepEqual(hook("/agy-dsh"), {});
  shared.addWorkerToConversationPool(dataDir, "alpha", { sessionId: "worker-1" });
  hook("退出指挥模式");
  hook("/agy-dsh", "beta");
  for (const id of ["", "unknown", "alpha"]) {
    assert.throws(() => shared.resolveTargetConversationId(dataDir, id), /conversationId/);
  }
  assert.match(hook("/agy-dsh").injectSteps[0].systemMessage.systemMessage, /worker-1/);
  const sessions = shared.loadSessions(dataDir);
  assert.match(sessions.alpha.mailboxDir, /mailboxes/);
  assert.notEqual(sessions.alpha.mailboxDir, sessions.beta.mailboxDir);
  assert.deepEqual(sessions.beta.workers, []);
});

test("target commands accept a task, respect an existing pool and reject similar names", () => {
  const id = "menu";
  assert.deepEqual(hook("/agy-dsh-webhook", id), {});
  assert.deepEqual(hook("解释一下 /agy-dsh-desktop", id), {});
  assert.equal(shared.loadSessions(dataDir)[id], undefined);
  const task = "/agy-dsh-web 只读检查 README";
  assert.match(hook(task, id).injectSteps[0].systemMessage.systemMessage, /固定使用 DSH 网页版/);
  assert.deepEqual(hook(task, id), {});
  shared.addWorkerToConversationPool(dataDir, id, { sessionId: "web-worker", target: "web" });
  const blocked = hook("/agy-dsh-desktop", id);
  assert.match(blocked.injectSteps[0].systemMessage.systemMessage, /新建 AGY 对话后使用 \/agy-dsh-desktop/);
  assert.equal(shared.loadSessions(dataDir)[id].target, "web");
  hook("退出指挥模式", id);
  assert.match(hook("/agy-dsh web", id).injectSteps[0].systemMessage.systemMessage, /web-worker/);
  assert.match(hook("/agy-dsh desktop", "legacy").injectSteps[0].systemMessage.systemMessage, /固定使用 DSH 桌面版/);
});

test("sidebar actions activate and exit through the configured hook", () => {
  const hooks = JSON.parse(fs.readFileSync("hooks.json"));
  assert.equal(hooks["agy-dsh-mode"].PreInvocation[0].command, "node scripts/agy-dsh-hook.mjs");
  const html = fs.readFileSync("ui/dist/app.html", "utf8");
  for (const action of ["ENTER", "EXIT"]) {
    const marker = action === "ENTER" ? "[AGY_DSH:ENTER web]" : "[AGY_DSH:EXIT]";
    assert.ok(html.includes(marker.split(" ")[0]));
    assert.ok(hook(marker, "sidebar").injectSteps);
    assert.equal(shared.loadSessions(dataDir).sidebar.active, action === "ENTER");
    assert.equal(shared.loadSessions(dataDir).sidebar.target, "web");
  }
});

test("wait any continuation rejects old, untagged and cross-session replies", async () => {
  const mailboxDir = path.join(tmp, "any");
  const command = shared.buildWaitCommand({
    sessionIds: ["a", "b"], inReplyToIds: ["one", "two"], mailboxDir, dataDir,
  });
  enqueue(mailboxDir, "a", 1, "two");
  enqueue(mailboxDir, "a", 2, "one");
  enqueue(mailboxDir, "b", 1, "old");
  enqueue(mailboxDir, "b", 2, undefined);
  enqueue(mailboxDir, "b", 3, "two");
  const first = await runWait(command).result;
  assert.equal(first.received[0].message.inReplyTo, "one");
  assert.deepEqual(first.remainingSessions, ["b"]);
  assert.ok(first.nextWaitCommand.includes(dataDir));
  assert.match(first.nextWaitCommand, /--in-reply-to "two"/);
  const last = await runWait(first.nextWaitCommand).result;
  assert.equal(last.received[0].message.inReplyTo, "two");
  assert.equal(last.complete, true);
});

test("wait all interrupts for approvals and continues with only unfinished requests", async () => {
  const mailboxDir = path.join(tmp, "all");
  const command = shared.buildWaitCommand({
    sessionIds: ["a", "b", "c"], inReplyToIds: ["one", "two", "three"], mailboxDir, dataDir, mode: "all",
  });
  enqueue(mailboxDir, "a", 1, "one");
  enqueue(mailboxDir, "b", 1, "two", "need_input");
  const first = await runWait(command).result;
  assert.equal(first.complete, false);
  assert.deepEqual(first.remainingSessions, ["b", "c"]);
  assert.equal(first.received.at(-1).message.status, "need_input");
  assert.match(first.nextWaitCommand, /--mode all --in-reply-to "two,three"/);
  enqueue(mailboxDir, "b", 2, "two");
  enqueue(mailboxDir, "c", 1, "three");
  const last = await runWait(first.nextWaitCommand).result;
  assert.equal(last.complete, true);
  assert.deepEqual(last.received.map((x) => x.message.status), ["done", "done"]);
});

test("CLI wakes on a mailbox event after the listener is ready", async () => {
  const mailboxDir = path.join(tmp, "late");
  const command = shared.buildWaitCommand({ sessionIds: ["late"], inReplyToIds: ["m"], mailboxDir, dataDir });
  const wait = runWait(command);
  await once(wait.child.stderr, "data");
  enqueue(mailboxDir, "late", 1, "m");
  const result = await wait.result;
  assert.equal(result.transport, "fs-event-mailbox");
  assert.equal(result.complete, true);
});

test("history and cleanup use the plugin data root only", () => {
  const root = path.join(tmp, "pruning");
  const id = "00000000-0000-4000-8000-000000000001";
  const outside = path.join(tmp, "external", id);
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(process.env.AGY_CONVERSATIONS_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.AGY_CONVERSATIONS_DIR, "live.db"), "");
  shared.saveSessions(root, { [id]: { conversationId: id, mailboxDir: outside } });
  for (let i = 0; i < 205; i++) shared.appendHistoryRecord(root, { conversationId: id, i });
  assert.equal(shared.readRecentJsonl(shared.getStatePaths(root).historyPath, 500).length, 200);
  const mailbox = shared.getConversationMailboxDir(root, id);
  shared.ensureMailboxDirs(mailbox, "worker");
  assert.deepEqual(shared.pruneDeletedConversations(root).prunedIds, [id]);
  assert.ok(fs.existsSync(outside));
  assert.ok(!fs.existsSync(mailbox));
  assert.deepEqual(shared.readRecentJsonl(shared.getStatePaths(root).historyPath), []);
});

async function dshFixture(target = "desktop") {
  // Every events.on() iterator registers its own error listener.
  const events = new EventEmitter().setMaxListeners(32);
  const listeners = new Map();
  const cancelled = [];
  const prompts = [];
  const reads = [];
  const controller = {
    async state({ sessionId }) { reads.push(sessionId); return { cursor: 0 }; },
    async list() { return { items: [{ sessionId: "unrelated", running: true }] }; },
    async prompt({ sessionId }) { prompts.push(sessionId); },
    async create() { return { sessionId: "created" }; },
    async *observeState({ sessionId }, signal) {
      const states = on(events, sessionId, { signal });
      yield { cursor: 0, running: false };
      yield { cursor: 1, running: true };
      for await (const [state] of states) yield state;
    },
    async wait() {
      return {
        reason: "idle", state: { cursor: 2 },
        output: { records: [{ content: [{ type: "reasoning", text: "hidden" }, { type: "text", text: "x".repeat(4200) }] }] },
      };
    },
    cancel({ sessionId }) { cancelled.push(sessionId); return { accepted: true }; },
  };
  let dispose;
  await new Promise((resolve, reject) => apply({
    inject(_, connect) {
      connect({
        profileContext: { name: target, home: process.env.DSH_HOME },
        sessionController: controller,
        on(name, handler) { listeners.set(name, handler); },
        logger: { info: resolve, warn: reject },
        effect(setup) { dispose = setup(); },
      });
    },
  }));
  return { dispose, events, listeners, cancelled, prompts, reads };
}

test("MCP dispatch, desktop subscription, approval, HTTP reply and overflow storage", { timeout: 22000 }, async (t) => {
  hook("/agy-dsh", "demo");
  const fixture = await dshFixture();
  const client = new Client({ name: "agy-dsh-test", version: "1.0.0" });
  t.after(async () => { await client.close(); fixture.dispose(); });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["server/index.mjs"], stderr: "ignore",
    env: { ...process.env, PLUGIN_DATA: dataDir },
  }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const state = (await call("open_agy_dsh")).structuredContent;
  assert.ok(state.connections.find(c => c.target === "desktop")?.connected);
  assert.equal(state.settings.maxConcurrency, 6);
  const resource = await client.readResource({ uri: "ui://agy-dsh/app.html" });
  assert.match(resource.contents[0].text, /agy-dsh/);
  const bad = await call("dsh_send", { conversationId: "missing", sessionId: "z", message: "test" });
  assert.ok(bad.isError);
  assert.deepEqual(fixture.prompts, []);
  const task = { conversationId: "demo", sessionId: "worker", message: "test" };
  await call("app_update_settings", { maxConcurrency: 1 });
  const sent = (await call("dsh_send", task)).structuredContent;
  const overflow = await call("dsh_send", { ...task, sessionId: "other" });
  assert.ok(overflow.isError);
  assert.deepEqual(fixture.prompts, ["worker"]);
  let answer;
  const approval = new Promise((resolve) => { answer = resolve; });
  const outcome = fixture.listeners.get("approval/request")({ agent: { id: "worker" } }, () => approval);
  assert.equal(outcome, approval);
  const initial = await runWait(sent.waitCommand).result;
  assert.equal(initial.message.status, "need_input");
  assert.equal(initial.complete, false);
  assert.deepEqual(initial.remainingSessions, ["worker"]);
  const continuation = runWait(initial.nextWaitCommand);
  await once(continuation.child.stderr, "data");
  answer("allow");
  assert.equal(await outcome, "allow");
  fixture.events.emit("worker", { cursor: 2, running: false });
  const final = await continuation.result;
  assert.equal(final.transport, "http-push");
  assert.equal(final.message.status, "done");
  assert.equal(final.message.inReplyTo, sent.id);
  assert.equal(fs.readFileSync(final.message.fullReplyPath, "utf8"), "x".repeat(4200));
  assert.deepEqual(fixture.reads, ["worker"]);
  const tasks = Array.from({ length: 32 }, (_, i) => ({ sessionId: "batch-" + i, message: "task" }));
  assert.ok((await call("dsh_dispatch_many", { conversationId: "demo", tasks })).isError);
  await call("app_update_settings", { maxConcurrency: 32 });
  const batch = await call("dsh_dispatch_many", { conversationId: "demo", tasks });
  assert.equal(batch.structuredContent?.dispatchedCount, 32, batch.content[0].text);
  const stopped = await call("app_cancel_all");
  assert.equal(stopped.structuredContent.lastCancelResult.cancelled.length, 32);
  assert.ok(!fixture.cancelled.includes("unrelated"));
  const cancelled = await runWait(batch.structuredContent.waitAllCommand).result;
  assert.equal(cancelled.receivedCount, 32);
  assert.ok(cancelled.received.every((item) => item.message.status === "cancelled"));
  assert.equal(fixture.events.listenerCount("error"), 0);
});

test("Web and Desktop pin separate pools, approvals, wait commands and stops even with identical session IDs", { timeout: 26000 }, async t => {
  const web = await dshFixture("web");
  t.after(() => web.dispose());
  hook("/agy-dsh", "browser");
  assert.equal(shared.loadSessions(dataDir).browser.target, "web");
  const desktop = await dshFixture("desktop");
  t.after(() => desktop.dispose());
  // Keep the mock bridges responsive while the hook checks both profiles.
  const entry = promisify(execFile)(process.execPath, ["scripts/agy-dsh-hook.mjs"]);
  entry.child.stdin.end(JSON.stringify({ conversationId: "ambiguous", lastUserInput: "/agy-dsh" }));
  assert.match((await entry).stdout, /agy-dsh-web/);
  assert.equal(shared.loadSessions(dataDir).ambiguous, undefined);
  hook("/agy-dsh-desktop", "native");
  hook("/agy-dsh-desktop", "browser");
  assert.equal(shared.loadSessions(dataDir).browser.target, "web");

  const client = new Client({ name: "dual-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["server/index.mjs"], stderr: "ignore",
    env: { ...process.env, PLUGIN_DATA: dataDir },
  }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const state = (await call("open_agy_dsh")).structuredContent;
  assert.deepEqual(state.connections.filter(c => c.connected).map(c => c.target), ["desktop", "web"]);
  assert.ok((await call("dsh_list_sessions")).isError);
  assert.equal((await call("dsh_list_sessions", { conversationId: "browser" })).structuredContent.target, "web");
  const task = { sessionId: "same", message: "local" };
  const native = (await call("dsh_send", { ...task, conversationId: "native" })).structuredContent;
  const batch = (await call("dsh_dispatch_many", { conversationId: "browser", tasks: [task] })).structuredContent;
  assert.deepEqual(desktop.prompts, ["same"]);
  assert.deepEqual(web.prompts, ["same"]);
  assert.match(native.waitCommand, /--target desktop/);
  assert.match(batch.waitAllCommand, /--target web/);
  assert.ok((await call("dsh_cancel", { target: "desktop", conversationId: "browser", all: true })).isError);
  assert.ok((await call("app_cancel_all")).isError);
  assert.deepEqual(desktop.cancelled, []);

  let answer;
  const response = new Promise(resolve => { answer = resolve; });
  web.listeners.get("user-questions/request")({ agent: { id: "same" } }, () => response);
  const pending = await runWait(batch.waitAllCommand).result;
  assert.equal(pending.received[0].message.status, "need_input");
  assert.match(pending.received[0].message.body, /网页版/);
  assert.match(pending.nextWaitCommand, /--target web/);
  answer("continue");
  await call("app_cancel_all", { target: "desktop" });
  assert.deepEqual(desktop.cancelled, ["same"]);
  assert.deepEqual(web.cancelled, []);
  assert.equal((await runWait(native.waitCommand).result).message.status, "cancelled");
  web.events.emit("same", { cursor: 2, running: false });
  const done = (await runWait(pending.nextWaitCommand).result).received[0].message;
  assert.equal(done.target, "web");
  assert.equal(done.status, "done");
  assert.equal(done.inReplyTo, batch.results[0].id);
  web.dispose();
  assert.equal(shared.readDshBridgeRuntime("web"), null);
  assert.ok((await shared.checkDshHealth("desktop")).connected);
  const offline = await call("dsh_send", { ...task, conversationId: "browser" });
  assert.ok(offline.isError);
  assert.deepEqual(desktop.prompts, ["same"]);
});
