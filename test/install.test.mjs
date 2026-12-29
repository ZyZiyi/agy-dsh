import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { INSTALL_FILES, RELEASE_FILES } from "../scripts/files.mjs";

function menu(dir) {
  const skills = path.join(dir, "skills");
  const names = [];
  for (const folder of fs.readdirSync(skills)) {
    const file = path.join(skills, folder, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, "utf8");
    const frontmatter = content.split(/^---\r?$/m)[1];
    if (/^disable-slash-command: true\r?$/m.test(frontmatter)) continue;
    const name = frontmatter.match(/^name: (\S+)/m)?.[1];
    assert.equal(name, folder);
    const target = name.slice("agy-dsh-".length);
    assert.ok(content.includes(`[AGY_DSH:ENTER ${target}]`));
    assert.match(frontmatter, target === "desktop" ? /桌面版/ : /网页版/);
    assert.match(content, /dsh_dispatch_many/);
    names.push("/" + name);
  }
  return names.sort();
}

// Exercise real cmd.exe argument forwarding on Windows. This stand-in never
// touches the developer's desktop profile, including on the failure path.
test("installer forwards spaced paths, checks the CLI exit code and copies only listed files", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-dsh-install-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, "DeepSeek Harness (test)");
  const target = path.join(tmp, "测试 & Plugins", "agy-dsh");
  const win = process.platform === "win32";
  const cli = path.join(bin, win ? "dsh.cmd" : "dsh");
  const log = path.join(tmp, "arguments.json");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "cli.cjs"),
    'require("node:fs").writeFileSync(process.env.ARG_LOG, JSON.stringify(process.argv.slice(2))); process.exitCode=Number(process.env.MOCK_CODE);');
  fs.writeFileSync(cli, win
    ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%AGY_DSH_NODE%" "%~dp0cli.cjs" %*\r\nexit /b %errorlevel%\r\n'
    : '#!/bin/sh\nexec "$AGY_DSH_NODE" "$(dirname "$0")/cli.cjs" "$@"\n', { mode: 0o755 });
  const run = (code, ...extra) => spawnSync(process.execPath,
    ["scripts/install.mjs", "--skip-npm", "--plugin-dir", target, "--dsh-cli", cli, ...extra],
    { encoding: "utf8", timeout: 15000, env: { ...process.env, ARG_LOG: log, MOCK_CODE: String(code), AGY_DSH_NODE: process.execPath } });
  const ok = run(0);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(menu(target), ["/agy-dsh-desktop"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(log)), ["plugin", "--profile", "desktop", "add", "link:" + path.join(target, "agy-dsh-bridge")]);
  for (const item of INSTALL_FILES) assert.ok(fs.existsSync(path.join(target, item)), item);
  assert.ok(!fs.existsSync(path.join(target, "node_modules")));
  const fail = run(9);
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /mount failed/);
  assert.doesNotMatch(fail.stdout, /installation complete/i);
  assert.equal(run(9, "--uninstall").status, 1);
  assert.deepEqual(menu(target), ["/agy-dsh-desktop"]);
  assert.equal(run(0, "--uninstall").status, 0);
  assert.deepEqual(menu(target), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(log)), ["plugin", "--profile", "desktop", "remove", "agy-dsh-bridge"]);
  const custom = path.join(target, "skills", "agy-dsh-desktop", "SKILL.md");
  fs.mkdirSync(path.dirname(custom), { recursive: true });
  fs.writeFileSync(custom, "user skill");
  assert.match(run(0).stderr, /同名自定义技能/);
  assert.equal(fs.readFileSync(custom, "utf8"), "user skill");
  assert.equal(JSON.parse(fs.readFileSync(log))[3], "remove");
});

test("installer selects the Web CLI, remembers each mount and preserves the other profile on uninstall", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-dsh-both-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "测试 & Plugins", "agy-dsh");
  const win = process.platform === "win32";
  const log = path.join(tmp, "log.jsonl");
  const config = () => JSON.parse(fs.readFileSync(path.join(dir, ".agy-dsh-targets.json"))).targets;
  function fixture(name) {
    const bin = path.join(tmp, name);
    fs.mkdirSync(bin, { recursive: true });
    const cli = path.join(bin, win ? "dsh.cmd" : "dsh");
    fs.writeFileSync(path.join(bin, "cli.cjs"),
      'require("node:fs").appendFileSync(process.env.ARG_LOG, JSON.stringify([require("node:path").basename(__dirname), ...process.argv.slice(2)]) + "\\n"); if (process.argv[4] === process.env.FAIL_PROFILE) process.exitCode = 7;');
    fs.writeFileSync(cli, win
      ? '@echo off\r\n"%AGY_DSH_NODE%" "%~dp0cli.cjs" %*\r\nexit /b %errorlevel%\r\n'
      : '#!/bin/sh\nexec "$AGY_DSH_NODE" "$(dirname "$0")/cli.cjs" "$@"\n', { mode: 0o755 });
    return cli;
  }
  const desktop = fixture("Desktop CLI");
  const web = fixture("npm bin");
  const env = { ...process.env, ARG_LOG: log, AGY_DSH_NODE: process.execPath, DSH_CLI: "" };
  const run = (...args) => spawnSync(process.execPath,
    ["scripts/install.mjs", "--plugin-dir", dir, "--skip-npm", ...args],
    { encoding: "utf8", timeout: 15000, env });
  const both = ["--target", "both", "--desktop-cli", desktop, "--web-cli", web];
  assert.equal(run("--target", "unsupported").status, 1);
  assert.ok(!fs.existsSync(dir));
  env.FAIL_PROFILE = "web";
  assert.equal(run(...both).status, 1);
  assert.deepEqual(config(), ["desktop"]);
  assert.deepEqual(menu(dir), ["/agy-dsh-desktop"]);
  delete env.FAIL_PROFILE;
  const result = run(...both);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(config(), ["desktop", "web"]);
  assert.deepEqual(menu(dir), ["/agy-dsh-desktop", "/agy-dsh-web"]);
  const calls = () => fs.readFileSync(log, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.deepEqual(calls().slice(-2), [["Desktop CLI", "desktop"], ["npm bin", "web"]].map(
    ([bin, target]) => [bin, "plugin", "--profile", target, "add", "link:" + path.join(dir, "agy-dsh-bridge")]));
  assert.equal(run("--target", "desktop", "--dsh-cli", desktop, "--uninstall").status, 0);
  assert.deepEqual(config(), ["web"]);
  assert.deepEqual(menu(dir), ["/agy-dsh-web"]);
  const key = Object.keys(env).find(k => k.toUpperCase() === "PATH");
  env[key] = path.dirname(web) + path.delimiter + env[key];
  assert.equal(run("--uninstall").status, 0);
  assert.deepEqual(calls().at(-1), ["npm bin", "plugin", "--profile", "web", "remove", "agy-dsh-bridge"]);
  assert.deepEqual(config(), []);
  assert.deepEqual(menu(dir), []);
  assert.equal(run("--web-cli", web).status, 0);
  assert.deepEqual(config(), ["web"]);
  assert.deepEqual(menu(dir), ["/agy-dsh-web"]);
  assert.ok(!RELEASE_FILES.includes(".agy-dsh-targets.json"));
});

test("auto discovers both CLIs on install and update, even if the first mount fails", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-dsh-menu-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, "plugin");
  const win = process.platform === "win32";
  const env = {
    ...process.env, DSH_CLI: "", PLUGIN_DATA: path.join(tmp, "data"),
    DSH_HOME: path.join(tmp, "dsh"), AGY_CONVERSATIONS_DIR: path.join(tmp, "conversations"),
  };
  const bins = ["desktop", "web"].map(target => {
    const bin = path.join(tmp, target);
    fs.mkdirSync(bin);
    if (target === "desktop") fs.writeFileSync(path.join(bin, ".dsh-desktop-command.json"), "{}");
    fs.writeFileSync(path.join(bin, win ? "dsh.cmd" : "dsh"), win
      ? `@echo off\r\nif "%FAIL_PROFILE%"=="${target}" exit /b 1\r\nexit /b 0\r\n`
      : `#!/bin/sh\n[ "$FAIL_PROFILE" != "${target}" ]\n`, { mode: 0o755 });
    return bin;
  });
  const key = Object.keys(env).find(k => k.toUpperCase() === "PATH");
  env[key] = bins.join(path.delimiter);
  const run = (...args) => spawnSync(process.execPath,
    ["scripts/install.mjs", "--plugin-dir", dir, "--skip-npm", ...args],
    { encoding: "utf8", timeout: 15000, env });
  const enter = lastUserInput => {
    const result = spawnSync(process.execPath, ["scripts/agy-dsh-hook.mjs"], {
      cwd: dir, env, encoding: "utf8", input: JSON.stringify({ lastUserInput, conversationId: "test" }),
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).injectSteps?.[0].systemMessage.systemMessage;
  };
  env.FAIL_PROFILE = "desktop";
  assert.equal(run().status, 1);
  assert.deepEqual(menu(dir), ["/agy-dsh-web"]);
  assert.match(enter("/agy-dsh-desktop"), /尚未安装桌面版桥接/);
  const expanded = fs.readFileSync(path.join(dir, "skills/agy-dsh-web/SKILL.md"), "utf8");
  assert.match(enter(expanded), /固定使用 DSH 网页版/);
  assert.equal(enter(expanded), undefined);
  delete env.FAIL_PROFILE;
  assert.equal(run().status, 0);
  assert.deepEqual(menu(dir), ["/agy-dsh-desktop", "/agy-dsh-web"]);
  assert.match(enter("/agy-dsh-desktop"), /该对话绑定了网页版/);
  assert.equal(run("--uninstall").status, 0);
  assert.deepEqual(menu(dir), []);
  assert.equal(run().status, 0);
  assert.deepEqual(menu(dir), ["/agy-dsh-desktop", "/agy-dsh-web"]);
});

test("fresh install calls the actual npm CLI from a new directory without network access", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agy-dsh npm test "));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const source = path.join(tmp, "source");
  const target = path.join(tmp, "new profile", "agy-dsh");
  for (const item of INSTALL_FILES) {
    const output = path.join(source, item);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(item, output);
  }
  // An empty lock keeps the test deterministic even on a machine without an npm cache.
  const fixture = { name: "agy-dsh-install-test", version: "1.0.0", private: true };
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify(fixture));
  fs.writeFileSync(path.join(source, "package-lock.json"), JSON.stringify({
    ...fixture, lockfileVersion: 3, packages: { "": fixture },
  }));
  const result = spawnSync(process.execPath,
    ["scripts/install.mjs", "--skip-dsh", "--plugin-dir", target], {
      cwd: source, encoding: "utf8", timeout: 20000,
      env: { ...process.env, npm_config_offline: "true", npm_config_cache: path.join(tmp, "cache") },
    });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /npm ci --omit=dev/);
  assert.deepEqual(menu(target), []);
  assert.ok(fs.existsSync(path.join(target, "ui", "dist", "app.html")));
});

test("release manifest has no runtime state and uses pinned dependencies", () => {
  for (const name of RELEASE_FILES) {
    assert.doesNotMatch(name, /node_modules|^\.env|\.jsonl$|sessions\.json|listener-|\.zip$|^skills\/agy-dsh-/i);
    assert.ok(fs.lstatSync(name).isFile(), name);
  }
  const pkg = JSON.parse(fs.readFileSync("package.json"));
  const plugin = JSON.parse(fs.readFileSync("plugin.json"));
  const lock = JSON.parse(fs.readFileSync("package-lock.json"));
  assert.equal(plugin.name, "agy-dsh");
  assert.equal(plugin.displayName, plugin.name);
  assert.equal(pkg.name, plugin.name);
  assert.equal(lock.name, plugin.name);
  assert.equal(lock.packages[""].name, plugin.name);
  const bridge = JSON.parse(fs.readFileSync(`${plugin.name}-bridge/package.json`));
  assert.equal(bridge.name, `${plugin.name}-bridge`);
  const skill = fs.readFileSync(`skills/${plugin.name}/SKILL.md`, "utf8");
  assert.match(skill, /^name: agy-dsh\r?$/m);
  assert.match(skill, /^disable-slash-command: true\r?$/m);
  assert.equal(pkg.version, plugin.version);
  assert.equal(lock.version, pkg.version);
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    assert.equal(lock.packages["node_modules/" + name].version, version);
  }
});
