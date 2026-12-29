import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  packageEntryCoverage,
  packageEntryStatus,
  type EntrySourceCandidates,
} from "../../src/core/internal/package-entries.js";
import { RuleInputs } from "../../src/core/internal/rule-inputs.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "doctor-package-entries-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

function read(files: string[], candidatesOf: () => EntrySourceCandidates) {
  const frame = new RuleInputs(root).frame();
  const results = files.map((file) => {
    const candidates = candidatesOf();
    return [
      packageEntryCoverage(frame.fs, root, join(root, file), candidates).entry,
      packageEntryStatus(frame.fs, root, join(root, file), candidates),
    ];
  });
  return { results, inputs: frame.readInputs() };
}

test("shared entry candidates keep each package's own answer and inputs", () => {
  const manifests = {
    "package.json": { main: "./dist/index.js" },
    "packages/a/package.json": { exports: { ".": "./dist/index.js", "./*": "./dist/pub/*.mjs" } },
    "packages/a/nested/package.json": { publishConfig: { exports: "./dist/index.js" } },
    "packages/bad-uri/package.json": { exports: { ".": "./dist/%zz.js", "./b": "./src/b.ts" } },
  };
  for (const [file, manifest] of Object.entries(manifests)) write(file, JSON.stringify(manifest));
  write("packages/malformed/package.json", "{");
  const files = [
    "src/index.ts",
    "packages/a/src/index.ts",
    "packages/a/src/pub/deep/x.ts",
    "packages/a/src/other.ts",
    "packages/a/nested/src/index.ts",
    "packages/bad-uri/src/b.ts",
    "packages/bad-uri/src/c.ts",
    "packages/malformed/src/index.ts",
  ];
  for (const file of files) write(file, "export {}\n");

  const shared: EntrySourceCandidates = new Map();
  const first = read(files, () => shared);
  expect(first).toEqual(read(files, () => new Map()));
  expect(first.results).toEqual([
    ["entry", "entry"],
    ["entry", "entry"],
    ["entry", "entry"],
    ["internal", "unknown"],
    ["internal", "entry"],
    ["entry", "entry"],
    ["internal", "unknown"],
    ["unknown", "unknown"],
  ]);

  write("packages/a/package.json", JSON.stringify({ exports: "./dist/other.js" }));
  write("packages/malformed/package.json", JSON.stringify({ main: "./dist/index.js" }));
  const edited = read(files, () => shared);
  expect(edited).toEqual(read(files, () => new Map()));
  expect(edited.results[1]).toEqual(["internal", "unknown"]);
  expect(edited.results[3]).toEqual(["entry", "entry"]);
  expect(edited.results[7]).toEqual(["entry", "entry"]);
});
