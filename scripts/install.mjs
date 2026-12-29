#!/usr/bin/env node
/**
 * One-click cross-platform installer / uninstaller for agy-dsh (Antigravity + DeepSeek Harness Desktop / Web).
 *
 * Usage:
 *   node scripts/install.mjs [--target auto|desktop|web|both] [--dsh-cli <path>] [--plugin-dir <path>] [--skip-npm] [--skip-dsh]
 *   node scripts/install.mjs --uninstall [--target desktop|web|both] [--dsh-cli <path>] [--plugin-dir <path>]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { TARGETS, TARGETS_FILE, installedTargets, TARGET_LABEL, commandName } from "./targets.mjs";
import { INSTALL_FILES } from "./files.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SOURCE_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq !== -1) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
    } else {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    }
  }
  return flags;
}

function defaultPluginDir() {
  return path.join(os.homedir(), ".gemini", "config", "plugins", "agy-dsh");
}

function findDesktopCli() {
  // Only the CLI bundled with Desktop can manage its reserved profile.
  const candidates = [];
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || "";
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    const rel = path.join("resources", "runtime", "cli", "bin", "dsh.cmd");
    if (localApp) {
      candidates.push(path.join(localApp, "Programs", "deepseek-harness", rel));
      candidates.push(path.join(localApp, "Programs", "DeepSeek Harness", rel));
    }
    candidates.push(path.join(progFiles, "DeepSeek Harness", rel));
    candidates.push(path.join(progFiles, "deepseek-harness", rel));
    for (const drive of ["C:", "D:", "E:", "F:"]) {
      candidates.push(path.join(drive + "\\", "DeepSeek Harness", rel));
      candidates.push(path.join(drive + "\\", "deepseek-harness", rel));
    }

    // Also query Windows Uninstall registry keys for custom install locations
    const ps = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'DeepSeek.*Harness' -and $_.InstallLocation } | Select-Object -ExpandProperty InstallLocation",
      ],
      { encoding: "utf8" }
    );
    if (ps.status === 0 && ps.stdout.trim()) {
      for (const line of ps.stdout.trim().split(/\r?\n/)) {
        const loc = line.trim().replace(/^"|"$/g, "");
        if (loc) candidates.unshift(path.join(loc, rel));
      }
    }
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh");
    candidates.push(
      path.join(os.homedir(), "Applications", "DeepSeek Harness.app", "Contents", "Resources", "runtime", "cli", "bin", "dsh")
    );
  } else {
    candidates.push("/opt/DeepSeek Harness/resources/runtime/cli/bin/dsh");
    candidates.push("/usr/lib/deepseek-harness/resources/runtime/cli/bin/dsh");
  }

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function isDesktopCli(file) {
  const real = fs.realpathSync(file);
  return /resources[\\/]runtime[\\/]cli[\\/]bin[\\/]dsh(?:\.cmd)?$/i.test(real) ||
    fs.existsSync(path.join(path.dirname(real), ".dsh-desktop-command.json"));
}

function findOnPath(target) {
  const win = process.platform === "win32";
  const dirs = (process.env.PATH || "").split(path.delimiter);
  if (process.env.npm_config_prefix) {
    dirs.push(win ? process.env.npm_config_prefix : path.join(process.env.npm_config_prefix, "bin"));
  }
  if (win && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "npm"));
  for (const dir of dirs) {
    const base = dir.replace(/^"|"$/g, "");
    if (!path.isAbsolute(base)) continue;
    const file = path.join(base, win ? "dsh.cmd" : "dsh");
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    if (isDesktopCli(file) === (target === "desktop")) return file;
  }
  return null;
}

function locateCli(target, explicit) {
  if (explicit !== undefined) {
    if (typeof explicit !== "string" || !fs.statSync(explicit, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Invalid CLI for " + target + ". Specify the full path to the DSH executable.");
    }
    return path.resolve(explicit);
  }
  return findOnPath(target) || (target === "desktop" ? findDesktopCli() : null);
}

function planMounts(flags, previous) {
  const mode = flags.target ?? "auto";
  if (![...TARGETS, "auto", "both"].includes(mode)) throw new Error("--target must be auto, desktop, web or both.");
  if (flags.uninstall && previous?.length === 0 && mode === "auto") return [];
  const explicit = { desktop: flags["desktop-cli"], web: flags["web-cli"] };
  const specified = TARGETS.filter(t => explicit[t] !== undefined);
  const auto = mode === "auto";
  const canUseEnv = mode !== "both" && !specified.length && !(auto && previous?.length > 1);
  const single = flags["dsh-cli"] ?? (canUseEnv ? process.env.DSH_CLI?.trim() || undefined : undefined);
  let targets = mode === "both" ? TARGETS : [mode];
  if (auto) {
    if (flags.uninstall && previous?.length) targets = previous;
    else if (specified.length) targets = specified;
    else if (single !== undefined) targets = previous?.length === 1 ? previous : ["desktop"];
    else targets = TARGETS;
  }
  if (single !== undefined) {
    if (targets.length !== 1 || specified.length) throw new Error("Use --desktop-cli and --web-cli for separate CLI paths.");
    explicit[targets[0]] = single;
  }
  const cli = Object.fromEntries(targets.map(t => [t, locateCli(t, explicit[t])]));
  if (auto && !(flags.uninstall && previous?.length)) {
    targets = targets.filter(t => cli[t]);
    if (!targets.length) throw new Error("未找到 DSH。请用 --target desktop 或 --target web 并用 --dsh-cli 指定对应 CLI。");
    if (flags.uninstall && targets.length > 1) {
      throw new Error("没有本机挂载记录，请指定要卸载的 --target desktop、web 或 both。");
    }
  }
  return targets.map(target => {
    if (!cli[target]) throw new Error("未找到" + TARGET_LABEL[target] + " CLI，请用 --" + target + "-cli 指定路径。");
    return { target, cli: cli[target] };
  });
}

// Antigravity discovers /<name> from skills/<name>/SKILL.md. Keep the shared
// sidebar skill hidden and publish only commands for successfully mounted profiles.
const GENERATED = "<!-- Generated by agy-dsh installer -->";

// Check for collisions before making any changes to DSH or existing commands.
function commandFiles(dir) {
  const skills = path.join(dir, "skills");
  const root = fs.lstatSync(skills, { throwIfNoEntry: false });
  if (root && !root.isDirectory()) throw new Error("无效的技能目录 " + skills);
  return TARGETS.map(target => {
    const name = commandName(target);
    const folder = path.join(skills, name);
    const file = path.join(folder, "SKILL.md");
    const folderStat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (folderStat && !folderStat.isDirectory()) throw new Error("无效的技能目录 " + folder);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || !fs.readFileSync(file, "utf8").includes(GENERATED))) {
      throw new Error("发现同名自定义技能，请先移走该文件再重试 " + file);
    }
    return { target, name, folder, file };
  });
}

function syncCommands(files, installed) {
  const template = fs.readFileSync(path.join(SOURCE_ROOT, "skills", "agy-dsh", "SKILL.md"), "utf8");
  const body = template.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trimStart();
  for (const { target, name, folder, file } of files) {
    if (!installed.has(target)) {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
        if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
      }
      continue;
    }
    const label = TARGET_LABEL[target];
    const skill = [
      "---",
      "name: " + name,
      `description: DSH ${label} · 进入指挥模式，使用本机 DeepSeek Harness ${label}会话执行任务。`,
      "---",
      "",
      GENERATED,
      `[AGY_DSH:ENTER ${target}]`,
      `仅使用 DSH ${label}。如果没有附带任务，简短确认进入指挥模式即可。`,
      "",
      body,
    ].join("\n");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, skill);
  }
  const commands = TARGETS.filter(t => installed.has(t)).map(t => "/" + commandName(t));
  console.log("重新加载 Antigravity 后的命令：" + (commands.join("、") || "无"));
}

function mountProfiles(plan, dir, previous, uninstall, files) {
  const installed = new Set(previous || []);
  const failures = [];
  const saveTargets = () => {
    const file = path.join(dir, TARGETS_FILE);
    const temp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(temp, JSON.stringify({ targets: [...installed] }) + "\n");
    fs.renameSync(temp, file);
  };
  // Distinguish a new installation with no successful mount from a source checkout.
  if (!uninstall && !previous) saveTargets();
  for (const { target, cli } of plan) {
    const action = uninstall ? "remove" : "add";
    const spec = uninstall ? "agy-dsh-bridge" : "link:" + path.join(dir, "agy-dsh-bridge");
    console.log("DSH " + target + " (" + cli + "): " + action + " " + spec);
    if (!runCmd(cli, ["plugin", "--profile", target, action, spec])) {
      const hint = target === "web" ? "请检查 Node.js 与 pnpm，确认 dsh web 能启动。" : "请先启动一次桌面版再完全退出。";
      failures.push(target + (uninstall ? " removal failed. " : " mount failed. ") + hint +
        " 可加 --target " + target + " 单独重试。请保留现有插件目录。");
      continue;
    }
    if (uninstall) installed.delete(target);
    else installed.add(target);
    if (fs.existsSync(dir)) saveTargets();
  }
  if (fs.existsSync(dir)) syncCommands(files, installed);
  if (failures.length) throw new Error(failures.join("\n"));
  return [...installed];
}

function runCmd(cmd, args, opts = {}) {
  const options = { stdio: "inherit", ...opts };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd)) {
    // cmd /s strips the outer quotes. Keep each batch argument quoted, even
    // through dsh.cmd's %* forwarding. Expand paths once, with delayed expansion off.
    options.env = { ...process.env };
    const parts = [cmd, ...args].map((value, index) => {
      if (/["\r\n\0]/.test(value)) throw new Error("Invalid Windows command argument");
      const key = `AGY_DSH_ARG_${index}`;
      options.env[key] = value;
      return `"%${key}%"`;
    });
    cmd = process.env.ComSpec || "cmd.exe";
    args = ["/d", "/v:off", "/s", "/c", `"${parts.join(" ")}"`];
    options.windowsVerbatimArguments = true;
  }
  const res = spawnSync(cmd, args, options);
  if (res.error) console.error(res.error.message);
  return res.status === 0;
}

function runNpm(targetDir, args) {
  const options = { cwd: targetDir };
  if (process.platform !== "win32") return runCmd("npm", args, options);

  // A quoted bare npm.cmd can resolve %~dp0 to the working directory.
  // Use the npm CLI shipped beside node.exe, or an absolute PATH result.
  const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (fs.existsSync(npmCli)) return runCmd(process.execPath, [npmCli, ...args], options);
  const found = spawnSync("where", ["npm.cmd"], { encoding: "utf8" });
  const batch = found.stdout?.trim().split(/\r?\n/)[0];
  if (!batch) throw new Error("npm is required. Install Node.js with npm and retry.");
  return runCmd(batch, args, options);
}

function runNpmInstall(targetDir, includeDev = false) {
  const args = ["ci", includeDev ? "--include=dev" : "--omit=dev", "--no-audit", "--no-fund"];
  console.log(`\n[2/3] Installing dependencies (npm ${args.join(" ")})...`);
  return runNpm(targetDir, args);
}

function main() {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (major < 18 || (major === 18 && (minor < 14 || (minor === 14 && patch < 1)))) {
    throw new Error("Node.js 18.14.1 or later is required.");
  }
  const flags = parseArgs(process.argv.slice(2));
  const targetDir = path.resolve(flags["plugin-dir"] || defaultPluginDir());
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length) {
    const manifest = path.join(targetDir, "plugin.json");
    if (!fs.existsSync(manifest) || JSON.parse(fs.readFileSync(manifest, "utf8")).name !== "agy-dsh") {
      throw new Error("Target directory is not empty. Use an empty directory or an agy-dsh installation.");
    }
  }
  const previous = installedTargets(targetDir);
  const plan = flags["skip-dsh"] && !flags.uninstall ? [] : planMounts(flags, previous);
  const files = commandFiles(targetDir);
  if (flags.uninstall) {
    const remaining = mountProfiles(plan, targetDir, previous, true, files);
    if (remaining.length) console.log("仍在使用插件的配置：" + remaining.join(", ") + "。请保留插件目录。");
    else console.log("确认所有配置均已移除桥接后，可手动删除插件目录并重启 AGY：" + targetDir);
    return;
  }

  console.log("=== Installing agy-dsh ===");
  console.log(`Source:     ${SOURCE_ROOT}`);
  console.log(`Target dir: ${targetDir}`);

  // Step 1: Copy plugin files into ~/.gemini/config/plugins/agy-dsh
  const sameDir = path.relative(SOURCE_ROOT, targetDir) === "";
  if (sameDir) {
    console.log("\n[1/3] Already running inside target plugin directory; skipping copy.");
  } else {
    console.log("\n[1/3] Copying plugin files into Antigravity plugins directory...");
    fs.mkdirSync(targetDir, { recursive: true });
    for (const item of INSTALL_FILES) {
      const from = path.join(SOURCE_ROOT, item);
      const to = path.join(targetDir, item);
      if (item === "ui/dist/app.html" && !fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
    console.log("      Plugin files copied.");
  }

  // Step 2: Install npm runtime dependencies (and build UI if ui/dist/app.html is missing)
  const hasUiDist = fs.existsSync(path.join(SOURCE_ROOT, "ui", "dist", "app.html"));
  if (flags["skip-npm"]) {
    console.log("\n[2/3] Skipping npm install (--skip-npm).");
  } else if (!hasUiDist) {
    if (!runNpmInstall(targetDir, true)) {
      console.error("ERROR: npm ci failed. Please run `npm ci && npm run build:ui` manually in:", targetDir);
      process.exit(1);
    }
    if (!runNpm(targetDir, ["run", "build:ui"])) {
      console.error("ERROR: UI build failed.");
      process.exit(1);
    }
  } else {
    if (!runNpmInstall(targetDir, false)) {
      console.error("ERROR: npm ci failed. Please run `npm ci --omit=dev` manually in:", targetDir);
      process.exit(1);
    }
  }

  console.log("\n[3/3] Registering DSH profiles...");
  mountProfiles(plan, targetDir, previous, false, files);
  if (flags["skip-dsh"] || flags["skip-npm"]) {
    console.log("Requested steps complete. Skipped steps were not verified.");
    return;
  }
  console.log("\n=== agy-dsh installation complete ===");
  for (const { target } of plan) {
    console.log(target === "web" ? "运行 dsh web 启动或重启网页版。" : "启动或重启 DeepSeek Harness Desktop。");
  }
  console.log("重启 Antigravity，在对话输入 /agy-dsh- 选择对应端，或打开 agy-dsh 侧栏。");
}

try {
  main();
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
