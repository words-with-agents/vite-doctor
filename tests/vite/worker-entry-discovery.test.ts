import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noNodeApiInWorker } from "../../src/rule-packs/vite/rules/worker.ts";

const nodeImport = "import { createRequire } from 'node:module'; console.log(createRequire)";

async function run(files: Record<string, string>, vite = "^8.0.0") {
  return runProjectFixture({
    framework: "vite",
    dependencies: { vite },
    rules: [noNodeApiInWorker],
    files,
  });
}

describe("worker entry discovery", () => {
  test("reports a file reached by a real worker construction", async () => {
    const result = await run({
      "src/main.ts": "new Worker(new URL('./task.ts', import.meta.url,))",
      "src/task.ts": nodeImport,
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0020"]);
  });

  test("does not treat a Node worker thread as a browser worker", async () => {
    const result = await run({
      "electron/main.ts":
        "import { Worker } from 'node:worker_threads'; new Worker(new URL('./task.ts', import.meta.url,))",
      "electron/task.ts": "import { parentPort } from 'node:worker_threads'; parentPort?.close()",
    });
    expect(result.diagnostics).toEqual([]);
  });

  test.each([
    "function start(SharedWorker: typeof Worker) { new SharedWorker(new URL('./task.ts', import.meta.url)) }",
    "function start(URL: typeof globalThis.URL) { new Worker(new URL('./task.ts', import.meta.url)) }",
  ])("ignores a locally bound constructor: %s", async (source) => {
    const result = await run({ "src/main.ts": source, "src/task.ts": nodeImport });
    expect(result.diagnostics).toEqual([]);
  });

  test("reports a file reached by a worker construction in a Vue script", async () => {
    const result = await run({
      "src/App.vue":
        "<script setup lang='ts'>new SharedWorker(new URL('./task.ts', import.meta.url))</script>",
      "src/task.ts": nodeImport,
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0020"]);
  });

  test.each([
    ["a string literal", "const fix = \"new Worker(new URL('./task.ts', import.meta.url))\""],
    ["a template literal", "const fix = `new Worker(new URL('./task.ts', import.meta.url))`"],
    ["a line comment", "// new Worker(new URL('./task.ts', import.meta.url))"],
    ["a block comment", "/* new Worker(new URL('./task.ts', import.meta.url)) */"],
    ["a worker import in a string", "const note = \"import task from './task.ts?worker'\""],
  ])("ignores a worker construction inside %s", async (_name, source) => {
    const result = await run({ "src/main.ts": source, "src/task.ts": nodeImport });
    expect(result.diagnostics).toEqual([]);
  });

  test.each([
    "import './task.ts?worker'",
    "import Task, { type Options } from './task.ts?worker'",
    "export { default, type Options } from './task.ts?worker'",
    "export * from './task.ts?sharedworker'",
  ])("follows a runtime worker import or re-export: %s", async (source) => {
    const result = await run({ "src/main.ts": source, "src/task.ts": nodeImport });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0020"]);
  });

  test.each([
    "import type Task from './task.ts?worker'",
    "import { type Task } from './task.ts?worker'",
    "export type { default as Task } from './task.ts?worker'",
    "export { type Task } from './task.ts?worker'",
    "export type * from './task.ts?sharedworker'",
  ])("ignores a type-only worker import or re-export: %s", async (source) => {
    const result = await run({ "src/main.ts": source, "src/task.ts": nodeImport });
    expect(result.diagnostics).toEqual([]);
  });

  test.each([
    ["import { type Task } from './task.ts?worker'", ["VITE0020"]],
    ["export { type Task } from './task.ts?sharedworker'", ["VITE0020"]],
    ["import type Task from './task.ts?worker'", []],
    ["export type { Task } from './task.ts?worker'", []],
  ])(
    "follows only the edges that Vite 7 preserves with verbatim syntax: %s",
    async (source, codes) => {
      const result = await run(
        {
          "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}',
          "src/main.ts": source,
          "src/task.ts": nodeImport,
        },
        "^7.0.0",
      );
      expect(result.diagnostics.map(({ code }) => code)).toEqual(codes);
    },
  );

  test.each([
    ["^7.0.0", false],
    ["^8.0.0", true],
  ])(
    "ignores erased inline types on Vite %s (verbatim: %s)",
    async (vite, verbatimModuleSyntax) => {
      const result = await run(
        {
          "tsconfig.json": JSON.stringify({ compilerOptions: { verbatimModuleSyntax } }),
          "src/main.ts": "import { type Task } from './task.ts?worker'",
          "src/task.ts": nodeImport,
        },
        vite,
      );
      expect(result.diagnostics).toEqual([]);
    },
  );

  test("uses the referenced tsconfig that includes the importer", async () => {
    const result = await run(
      {
        "tsconfig.json": '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
        "tsconfig.app.json": '{"extends":"./tsconfig.base.json","include":["src"]}',
        "tsconfig.base.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}',
        "src/main.ts": "import { type Task } from './task.ts?worker'",
        "src/task.ts": nodeImport,
        "other/main.ts": "import { type Task } from './task.ts?worker'",
        "other/task.ts": nodeImport,
      },
      "^7.0.0",
    );
    expect(result.diagnostics.map(({ code, file }) => [code, file])).toEqual([
      ["VITE0020", expect.stringMatching(/[/\\]src[/\\]task\.ts$/)],
    ]);
  });
});
