import fs from "node:fs";
import path from "node:path";

export const TARGETS = ["desktop", "web"];
export const TARGET_LABEL = { desktop: "桌面版", web: "网页版" };
export const TARGETS_FILE = ".agy-dsh-targets.json";

export function validateTarget(target) {
  if (!TARGETS.includes(target)) throw new Error("请选择 desktop 或 web。");
  return target;
}

export function commandName(target) {
  return "agy-dsh-" + validateTarget(target);
}

// Only record successful mounts. The file is local to an installation and
// deliberately excluded from both the installer copy list and the release.
export function installedTargets(dir) {
  const file = path.join(dir, TARGETS_FILE);
  if (!fs.existsSync(file)) return null;
  const targets = JSON.parse(fs.readFileSync(file, "utf8")).targets;
  if (!Array.isArray(targets)) throw new Error("Invalid " + TARGETS_FILE);
  return [...new Set(targets.map(validateTarget))];
}
