import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { vitestRules } from "../../../src/rule-packs/vitest/index.ts";

const dependencies = { vitest: "^3.0.0" };

async function run(files: Record<string, string>, max?: number, framework?: "nuxt") {
  const result = await runProjectFixture({
    dependencies,
    framework,
    rules: vitestRules,
    files,
    config:
      max === undefined
        ? undefined
        : { rules: { "vitest/mocks/max-module-mocks": ["warn", { max }] } },
  });
  return result.diagnostics.filter((diagnostic) => diagnostic.code.startsWith("VITEST"));
}

const codes = async (...args: Parameters<typeof run>) =>
  (await run(...args)).map((diagnostic) => diagnostic.code).sort();

const test1 = (body: string) => `import { vi } from 'vitest'\n${body}\n`;

const manifest = (extra: object) =>
  JSON.stringify({
    generatedAt: new Date().toISOString(),
    appDir: "app",
    aliases: { "~": "app" },
    autoImportEnabled: true,
    autoImports: [],
    ...extra,
  });

describe("VITEST0001 own-module mocks", () => {
  test("reports a mock of a relative project module", async () => {
    expect(
      await codes({
        "src/auth.ts": "export const login = () => 1",
        "src/auth.test.ts": test1("vi.mock('./auth')"),
      }),
    ).toEqual(["VITEST0001"]);
  });

  test("resolves extensionless and index specifiers", async () => {
    expect(
      await codes({
        "src/lib/index.ts": "export const x = 1",
        "src/a.test.ts": test1("vi.mock('./lib')"),
      }),
    ).toEqual(["VITEST0001"]);
  });

  test("reports vi.doMock and a vitest import", async () => {
    expect(
      await codes({
        "src/auth.ts": "export const login = () => 1",
        "src/a.test.ts": "import { vi as v } from 'vitest'\nv.doMock('./auth')\n",
      }),
    ).toEqual(["VITEST0001"]);
  });

  test("reads vi through type wrappers and a vitest namespace import", async () => {
    const result = await run({
      "auth.ts": "export const login = () => 1",
      "a.test.ts": `import { vi } from 'vitest'
import * as vt from 'vitest'
import type * as types from 'vitest'
import * as local from './my-vi'
;(vi as typeof vi).doMock('./auth')
vt.vi.doMock('./auth')
vt.vitest.mock('./auth')
;(vt as typeof vt).vi!.mock('./auth')
types.vi.mock('./auth')
local.vi.mock('./auth')
vt.expect.mock('./auth')
function helper(vt) {
  vt.vi.mock('./auth')
}
`,
    });
    expect(result.map(({ code, range }) => `${code}:${range?.line}`)).toEqual([
      "VITEST0001:5",
      "VITEST0001:6",
      "VITEST0001:7",
      "VITEST0001:8",
    ]);
  });

  test("stays silent for packages, node built-ins and unresolved paths", async () => {
    expect(
      await codes({
        "src/a.test.ts": test1("vi.mock('node:fs')\nvi.mock('lodash')\nvi.mock('./missing')"),
      }),
    ).toEqual([]);
  });

  test("reports literal import() targets but not dynamic specifiers", async () => {
    expect(
      await codes({
        "auth.ts": "export const login = () => 1",
        "a.test.ts": test1(`
vi.mock(import('./auth.ts'))
vi.doMock(import('./auth.ts'))
vi.mock(import(target))
vi.mock(import('lodash'))
`),
      }),
    ).toEqual(["VITEST0001", "VITEST0001"]);
  });

  test("does not report or count import() targets that Vitest cannot rewrite", async () => {
    const result = await run(
      {
        "auth.ts": "export const login = () => 1",
        "a.test.ts": `import { vi, vi as alias } from 'vitest'
import * as vt from 'vitest'
vt.vi.doMock(import('./auth.ts'))
vt.vitest.mock(import('./auth.ts'))
alias.doMock(import('./auth.ts'))
vi['doMock'](import('./auth.ts'))
vi.mock(import('./auth.ts'))
vt.vi.mock('./auth.ts')
`,
      },
      1,
    );
    expect(result.map(({ code, range }) => `${code}:${range?.line}`).sort()).toEqual([
      "VITEST0001:7",
      "VITEST0001:8",
      "VITEST0002:8",
    ]);
  });

  test("ignores proven spy-only options without changing the mock ceiling", async () => {
    const result = await run(
      {
        "auth.ts": "export const login = () => 1",
        "a.test.ts": test1(`
vi.mock('./auth', { spy: true })
vi.doMock(import('./auth'), { ['spy']: true })
vi.mock('./auth', { spy: true, ...options })
vi.doMock('./auth', { spy: true, spy: false })
vi.doMock('./auth', { ...options, spy: true })
`),
      },
      1,
    );
    expect(result.map(({ code, range }) => `${code}:${range?.line}`).sort()).toEqual([
      "VITEST0001:5",
      "VITEST0001:6",
      "VITEST0002:5",
    ]);
  });

  test("attributes only unshadowed references to Vitest and Nuxt Test Utils", async () => {
    const result = await run(
      {
        "auth.ts": "export const login = () => 1",
        ".nuxt/doctor.manifest.json": manifest({
          autoImports: [{ name: "login", from: "~~/auth" }],
          aliases: { "~~": "." },
        }),
        "a.test.ts": `import { vi as vitest } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
function helper(vitest, mockNuxtImport) {
  vitest.mock('./auth')
  mockNuxtImport('login', () => () => 1)
}
{
  const vitest = adapter
  vitest.mock('./auth')
}
vitest.mock('./auth')
mockNuxtImport('login', () => () => 1)
`,
      },
      1,
      "nuxt",
    );
    expect(result.map(({ code, range }) => [code, range?.line])).toEqual([
      ["VITEST0001", 11],
      ["VITEST0001", 12],
    ]);
  });

  test("requires runtime files instead of declarations and generated Nuxt artifacts", async () => {
    const result = await run(
      {
        "types.d.ts": "export declare const nonRuntime: number",
        "mixed.d.ts": "export declare const runtime: number",
        "mixed.js": "export const runtime = 1",
        ".generated/fetch.d.ts": "export declare const $fetch: unknown",
        ".generated/runtime.js": "export const frameworkRuntime = 1",
        ".nuxt/doctor.manifest.json": manifest({
          buildDir: ".generated",
          aliases: { "#build": ".generated" },
          autoImports: [{ name: "$fetch", from: "#build/fetch" }],
        }),
        "a.test.ts": test1(`import { mockNuxtImport } from '@nuxt/test-utils/runtime'
mockNuxtImport('$fetch', () => fakeFetch)
vi.mock('#imports', () => ({ $fetch: fakeFetch }))
vi.mock('#build/runtime')
vi.mock('./types')
vi.mock('./types.d.ts')
vi.mock('./mixed')`),
      },
      undefined,
      "nuxt",
    );
    expect(result.map(({ code, range }) => [code, range?.line])).toEqual([["VITEST0001", 8]]);
  });

  test("reports calls whose names are spelled with escapes", async () => {
    const result = await run(
      {
        "auth.ts": "export const login = () => 1",
        ".nuxt/doctor.manifest.json": manifest({
          autoImports: [{ name: "login", from: "~~/auth" }],
          aliases: { "~~": "." },
        }),
        "mock.test.ts": test1(String.raw`vi["m\x6fck"]("./auth")`),
        "do-mock.test.ts": test1(String.raw`vi.do\u004dock("./auth")`),
        "nuxt.test.ts": String.raw`import { m\u006fckNuxtImport as replace } from "@nuxt/test-utils/runtime"
replace("login", () => () => 1)
`,
      },
      0,
      "nuxt",
    );
    expect(result.map(({ code, file }) => `${code}:${file.split("/").pop()}`).sort()).toEqual([
      "VITEST0001:do-mock.test.ts",
      "VITEST0001:mock.test.ts",
      "VITEST0001:nuxt.test.ts",
      "VITEST0002:mock.test.ts",
    ]);
  });

  test("stays silent when vi is not Vitest's", async () => {
    expect(
      await codes({
        "src/auth.ts": "export const login = () => 1",
        "src/a.test.ts": "import { vi } from './my-vi'\nvi.mock('./auth')\n",
      }),
    ).toEqual([]);
  });

  test("reports a mock of a workspace package by name", async () => {
    expect(
      await codes({
        "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
        "packages/core/package.json": JSON.stringify({ name: "@acme/core" }),
        "packages/core/index.ts": "export const x = 1",
        "packages/app/package.json": JSON.stringify({ name: "@acme/app" }),
        "packages/app/a.test.ts": test1("vi.mock('@acme/core/sub')\nvi.mock('@acme/other')"),
      }),
    ).toEqual(["VITEST0001"]);
  });

  test("reports ~/ only with a Nuxt manifest that resolves it", async () => {
    const files = {
      "app/utils/format.ts": "export const format = () => ''",
      "tests/a.test.ts": test1("vi.mock('~/utils/format')"),
    };
    expect(await codes(files, undefined, "nuxt")).toEqual([]);
    expect(
      await codes({ ...files, ".nuxt/doctor.manifest.json": manifest({}) }, undefined, "nuxt"),
    ).toEqual(["VITEST0001"]);
  });

  test("reports mockNuxtImport for an auto-import from a project file", async () => {
    const files = {
      "app/composables/useFoo.ts": "export const useFoo = () => 1",
      "tests/a.test.ts":
        "import { mockNuxtImport } from '@nuxt/test-utils/runtime'\nmockNuxtImport('useFoo', () => () => 1)\nmockNuxtImport('useRoute', () => () => 1)\n",
    };
    const nuxtManifest = manifest({
      autoImports: [
        { name: "useFoo", from: "~/composables/useFoo" },
        { name: "useRoute", from: "#app/composables/router" },
      ],
    });
    expect(await codes(files, undefined, "nuxt")).toEqual([]);
    expect(
      await codes({ ...files, ".nuxt/doctor.manifest.json": nuxtManifest }, undefined, "nuxt"),
    ).toEqual(["VITEST0001"]);
  });

  test("reports #imports factories that replace a project auto-import", async () => {
    const files = {
      "app/composables/useFoo.ts": "export const useFoo = () => 1",
      ".nuxt/doctor.manifest.json": manifest({
        autoImports: [{ name: "useFoo", from: "~/composables/useFoo" }],
      }),
      "tests/own.test.ts": test1("vi.mock('#imports', () => ({ useFoo: () => 1 }))"),
      "tests/framework.test.ts": test1("vi.mock('#imports', () => ({ useRoute: () => 1 }))"),
    };
    const result = await run(files, undefined, "nuxt");
    expect(result.map((diagnostic) => diagnostic.file.split("/").pop())).toEqual(["own.test.ts"]);
  });
});

describe("VITEST0002 mock ceiling", () => {
  const mocks = (count: number, extra = "") =>
    test1(
      Array.from({ length: count }, (_, index) => `vi.mock('pkg-${index}')`).join("\n") + extra,
    );

  test("reports the first mock over the default ceiling of 10", async () => {
    const result = await run({ "a.test.ts": mocks(11) });
    expect(result.map((diagnostic) => diagnostic.code)).toEqual(["VITEST0002"]);
  });

  test("stays silent at the ceiling", async () => {
    expect(await codes({ "a.test.ts": mocks(10) })).toEqual([]);
  });

  test("honours max and counts only vi.mock", async () => {
    expect(await codes({ "a.test.ts": mocks(3, "\nvi.doMock('x')") }, 3)).toEqual([]);
    expect(await codes({ "a.test.ts": mocks(3) }, 2)).toEqual(["VITEST0002"]);
  });

  test("rejects an invalid max", async () => {
    await expect(run({ "a.test.ts": mocks(1) }, -1)).rejects.toThrow(/max/);
    await expect(run({ "a.test.ts": "export {}" }, -1)).rejects.toThrow(/max/);
  });
});
