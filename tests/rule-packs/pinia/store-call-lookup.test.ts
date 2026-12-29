import { analyze } from "@typescript-eslint/scope-manager";
import { expect, test, vi } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import * as pinia from "../../../src/rule-packs/pinia/index.ts";

vi.mock("@typescript-eslint/scope-manager", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@typescript-eslint/scope-manager")>();
  return { ...actual, analyze: vi.fn(actual.analyze) };
});

const store = `import { defineStore } from 'pinia'
export const useCounterStore = defineStore('counter', { state: () => ({ count: 0 }) })`;

function run(files: Record<string, string>) {
  vi.mocked(analyze).mockClear();
  return runProjectFixture({
    dependencies: { pinia: "^3.0.0", vue: "^3.5.0" },
    rules: [pinia.noModuleScopeStore],
    files,
  });
}

test("analyzes the scopes of files that can use a store and no others", async () => {
  const unrelated = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => [
      `lib/unrelated-${index}.ts`,
      `import { ref } from 'vue'
import { helper } from './helper'
import { useCounterStore as unused } from '../stores/counter'
export const value = helper(ref(${index}))`,
    ]),
  );
  const result = await run({
    "stores/counter.ts": store,
    "lib/helper.ts": "export const helper = (value: unknown) => value",
    "lib/use.ts": "import { useCounterStore } from '../stores/counter'\nuseCounterStore()",
    ...unrelated,
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(["PINIA0006"]);
  expect(vi.mocked(analyze)).toHaveBeenCalledTimes(2);
});

test("resolves the same import separately in each directory", async () => {
  const use = "import { useCounterStore } from './counter'\nuseCounterStore()";
  const result = await run({
    "a/counter.ts": store,
    "a/use.ts": use,
    "a/use-too.ts": use,
    "b/counter.ts": "export const useCounterStore = () => ({ count: 0 })",
    "b/use.ts": use,
  });
  expect(result.diagnostics.map((item) => item.file.replace(/^.*\/(?=a\/|b\/)/, ""))).toEqual([
    "a/use-too.ts",
    "a/use.ts",
  ]);
});

test("follows a renamed store through a barrel and an import cycle", async () => {
  const result = await run({
    "stores/counter.ts": `${store}\nexport * from './index'`,
    "stores/index.ts":
      "export * from './counter'\nexport { useCounterStore as tally } from './counter'",
    "use.ts": "import { tally, useCounterStore } from './stores'\ntally()\nuseCounterStore()",
    "by-name.ts": "useCounterStore()",
  });
  expect(result.diagnostics.map((item) => item.code)).toEqual(Array(3).fill("PINIA0006"));
});
