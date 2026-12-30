import { deepStrictEqual } from "node:assert";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";

const path = new URL("../package.json", import.meta.url);
const snapshot = new URL("../node_modules/.doctor-prepack.json", import.meta.url);
const original = readFileSync(snapshot);
const manifest = JSON.parse(readFileSync(path, "utf8"));
delete manifest.inlinedDependencies;
deepStrictEqual(manifest, JSON.parse(original.toString()), "package.json changed during packing");
writeFileSync(path, original);
unlinkSync(snapshot);
