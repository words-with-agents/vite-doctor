import { readFileSync, writeFileSync } from "node:fs";

const path = new URL("../package.json", import.meta.url);
const manifest = JSON.parse(readFileSync(path, "utf8"));
if (Object.hasOwn(manifest, "inlinedDependencies")) {
  delete manifest.inlinedDependencies;
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}
