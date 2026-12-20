import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { doctor } from "../../src/plugin.ts";
import { noNodeApiInWorker } from "../../src/rule-packs/vite/rules/worker.ts";
import { installProjectTypeScript } from "../project-typescript.ts";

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
  ])("does not infer a runtime edge from a type-only statement: %s", async (source) => {
    const result = await run({ "src/main.ts": source, "src/task.ts": nodeImport });
    expect(result.diagnostics).toEqual([]);
  });

  test.each(["^7.0.0", "^8.0.0"])(
    "does not infer transformed worker edges from Vite %s and tsconfig alone",
    async (vite) => {
      const result = await run(
        {
          "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}',
          "src/main.ts": "import { type Task } from './task.ts?worker'",
          "src/task.ts": nodeImport,
        },
        vite,
      );
      expect(result.diagnostics).toEqual([]);
    },
  );

  test.each([
    ["import { type Task } from './task.ts?worker'", true, true],
    ["import { type Task } from './task.ts?worker'", false, false],
    ["import type Task from './task.ts?worker'", true, false],
  ])("follows Vite's transformed edge for %s (verbatim: %s)", async (source, verbatim, hit) => {
    const root = await mkdtemp(join(tmpdir(), "doctor-worker-edges-"));
    try {
      const files = {
        "package.json": '{"type":"module","devDependencies":{"vite":"^8.0.0"}}',
        "index.html": '<script type="module" src="/main.ts"></script>',
        "tsconfig.json": JSON.stringify({ compilerOptions: { verbatimModuleSyntax: verbatim } }),
        "main.ts": source,
        "task.ts": nodeImport,
      };
      installProjectTypeScript(root);
      await Promise.all(
        Object.entries(files).map(([file, text]) => writeFile(join(root, file), text)),
      );
      const output = build({
        root,
        configFile: false,
        logLevel: "silent",
        build: { write: false },
        plugins: [
          doctor({ rules: noNodeApiInWorker.meta.id, extends: ["vite/strict"], format: "text" }),
        ],
      });
      if (hit) {
        await expect(output).rejects.toThrow(/VITE0020.*task\.ts/);
      } else {
        await output;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test.each([true, false])(
    "checks an SSR worker query only when Vite loads it (stub: %s)",
    async (stub) => {
      const root = await mkdtemp(join(tmpdir(), "doctor-worker-ssr-"));
      try {
        const files = {
          "package.json": '{"type":"module","devDependencies":{"vite":"^8.0.0"}}',
          "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}',
          "main.ts": "import { type Task } from './task.ts?worker'",
          "task.ts": nodeImport,
        };
        await Promise.all(
          Object.entries(files).map(([file, text]) => writeFile(join(root, file), text)),
        );
        let loadedStub = false;
        const output = build({
          root,
          configFile: false,
          logLevel: "silent",
          build: { ssr: "main.ts", write: false },
          plugins: [
            stub && {
              name: "ssr-worker-stub",
              enforce: "pre",
              load(id) {
                if (!id.endsWith("/task.ts?worker")) return;
                loadedStub = true;
                return "export default undefined";
              },
            },
            doctor({ rules: noNodeApiInWorker.meta.id, extends: ["vite/strict"], format: "text" }),
          ],
        });
        if (stub) {
          await output;
          expect(loadedStub).toBe(true);
        } else {
          await expect(output).rejects.toThrow(/VITE0020.*task\.ts/);
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});
