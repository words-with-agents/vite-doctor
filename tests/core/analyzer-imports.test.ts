import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "pathe";
import { expect, test } from "vite-plus/test";

// Doctor runs every Rule without ESLint. The stack stays in devDependencies for parity tests only.
const ESLINT_STACK_IMPORT =
  /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\(\s*|\boptionalImport\b[^(]*\(\s*)["'](eslint|eslint-plugin-vue|vue-eslint-parser|@typescript-eslint\/parser)["']/g;

test("detects side-effect imports of the ESLint stack", () => {
  expect(
    [...`import "eslint"; import 'vue-eslint-parser';`.matchAll(ESLINT_STACK_IMPORT)].map(
      (match) => match[1],
    ),
  ).toEqual(["eslint", "vue-eslint-parser"]);
});

test("no file in src loads the ESLint stack", () => {
  const root = join(import.meta.dirname, "../..");
  const importers: string[] = [];
  for (const entry of readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[cm]?tsx?$/.test(entry.name)) continue;
    const file = relative(root, join(entry.parentPath, entry.name));
    if (ESLINT_STACK_IMPORT.test(readFileSync(join(root, file), "utf8"))) importers.push(file);
    ESLINT_STACK_IMPORT.lastIndex = 0;
  }
  expect(importers).toEqual([]);
});
