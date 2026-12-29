import fs from "node:fs";
import { zipSync } from "fflate";
import { RELEASE_FILES } from "./files.mjs";

const files = {};
for (const name of RELEASE_FILES) {
  if (!fs.lstatSync(name).isFile()) throw new Error(`Expected a regular file: ${name}`);
  files[`agy-dsh/${name}`] = fs.readFileSync(name);
}
const archive = zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) });
fs.writeFileSync("agy-dsh.zip", archive);
console.log(`agy-dsh.zip (${RELEASE_FILES.length} files, ${archive.length} bytes)`);
