// Package only source, manifests and the prebuilt UI. Never copy a working
// directory recursively, even when the source is an installed plugin.
export const INSTALL_FILES = [
  "assets/logo.svg",
  "agy-dsh-bridge/cordis.patch.yml",
  "agy-dsh-bridge/lib/index.js",
  "agy-dsh-bridge/package.json",
  "hooks.json",
  "install.ps1",
  "LICENSE",
  "mcp_config.json",
  "package.json",
  "package-lock.json",
  "plugin.json",
  "README.md",
  "README.en.md",
  "scripts/agy-dsh.mjs",
  "scripts/files.mjs",
  "scripts/install.mjs",
  "scripts/limits.mjs",
  "scripts/agy-dsh-hook.mjs",
  "scripts/shared.mjs",
  "scripts/targets.mjs",
  "server/index.mjs",
  "skills/agy-dsh/SKILL.md",
  "ui/build.mjs",
  "ui/dist/app.html",
  "ui/src/app.ts",
];

export const RELEASE_FILES = [
  ...INSTALL_FILES,
  ".gitignore",
  "scripts/package.mjs",
  "test/agy-dsh.test.mjs",
  "test/install.test.mjs",
];
