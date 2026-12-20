import { afterAll, expect, test } from "vite-plus/test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type DoctorRunOptions } from "../../../src/index.js";
import { runViteDoctor } from "../../../src/doctor.js";
import { createProjectFixture } from "../../../src/core/testkit.js";
import { installProjectTypeScript } from "../../project-typescript.ts";
import {
  noCallerProvenGuard,
  noDeadParameterDefault,
  noUnpassedParameter,
  traceExportedCallers,
} from "../../../src/rule-packs/typescript/index.js";

const project = createProjectFixture({
  framework: "vite",
  files: { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }) },
});
afterAll(() => project.dispose());

const lib = `export function clone(value: unknown, memo = new Map<unknown, unknown>()) {
  return [value, memo]
}
`;
const caller = (name: string, call = `clone(1, new Map())`, from = "./lib") =>
  `import { clone } from ${JSON.stringify(from)}
export const ${name} = () => ${call}
`;

async function reports(
  rule: typeof noDeadParameterDefault,
  files: Record<string, string>,
): Promise<string[]> {
  const result = await project.run({ rules: [traceExportedCallers, rule], files });
  return result.diagnostics
    .filter((item) => item.ruleId === rule.meta.id)
    .map(
      (item) => `${item.file.replace(/^.*?vite-doctor-fixture-[^/]+\//, "")}:${item.range?.line}`,
    )
    .toSorted();
}

const dead = (files: Record<string, string>) => reports(noDeadParameterDefault, files);

async function builtInReports(files: Record<string, string>, options: DoctorRunOptions) {
  const root = mkdtempSync(join(tmpdir(), "doctor-built-in-callers-"));
  try {
    for (const [file, text] of Object.entries({
      "package.json": JSON.stringify({ name: "app", private: true, dependencies: { vite: "^8" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      ...files,
    })) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    installProjectTypeScript(root);
    return (await runViteDoctor({ root, framework: "vite", cache: false, ...options })).diagnostics;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const deadId = noDeadParameterDefault.meta.id;
const traceId = traceExportedCallers.meta.id;

test("an exact filter preserves an override-only companion's file scope", async () => {
  const diagnostics = await builtInReports(
    {
      "src/lib.ts": lib,
      "src/other.ts": lib,
      "src/a.ts": caller("a"),
      "src/b.ts": caller("b", undefined, "./other"),
    },
    {
      extends: [],
      rules: deadId,
      config: {
        rules: { [deadId]: "warn" },
        overrides: [{ files: ["src/lib.ts"], rules: { [traceId]: "warn" } }],
      },
    },
  );
  expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([
    expect.objectContaining({ file: expect.stringMatching(/[/\\]src[/\\]lib\.ts$/) }),
  ]);
});

test("the companion's severity does not replace the reported Rule's default severity", async () => {
  const diagnostics = await builtInReports(
    { "src/lib.ts": lib, "src/a.ts": caller("a") },
    {
      extends: ["vite-doctor/typescript/strict"],
      rules: deadId,
      config: { rules: { [traceId]: "info" } },
    },
  );
  expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([
    expect.objectContaining({ severity: "warn" }),
  ]);
});

test.each([undefined, deadId])(
  "honors the workspace pass opt-out with filter %s",
  async (rules) => {
    const diagnostics = await builtInReports(
      {
        "src/lib.ts": `${lib}\nfunction local(value = 0) { return value }\nlocal(1)`,
        "src/a.ts": caller("a"),
      },
      {
        extends: ["vite-doctor/typescript/strict"],
        rules,
        config: { rules: { [traceId]: "off" } },
      },
    );
    expect(
      diagnostics.filter((item) => item.ruleId === deadId).map((item) => item.range?.line),
    ).toEqual([5]);
  },
);

test.each([undefined, deadId])(
  "honors a file override re-enabling the workspace pass with filter %s",
  async (rules) => {
    const diagnostics = await builtInReports(
      {
        "src/lib.ts": lib,
        "src/other.ts": lib,
        "src/a.ts": caller("a"),
        "src/b.ts": caller("b", "clone(1, new Map())", "./other"),
      },
      {
        extends: ["vite-doctor/typescript/strict"],
        rules,
        config: {
          rules: { [traceId]: "off" },
          overrides: [{ files: ["src/lib.ts"], rules: { [traceId]: "warn" } }],
        },
      },
    );
    expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([
      expect.objectContaining({
        code: "TS0025",
        file: expect.stringMatching(/[/\\]src[/\\]lib\.ts$/),
      }),
    ]);
  },
);

const installedVitest = {
  "node_modules/vitest/package.json": JSON.stringify({ name: "vitest", main: "index.js" }),
  "node_modules/vitest/index.js": "exports.test = () => {}; exports.expect = () => {}",
};

test("an out-of-graph test importing only Vitest does not open exported callers", async () => {
  const diagnostics = await builtInReports(
    {
      ...installedVitest,
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "tests/smoke.test.ts": `import { test, expect } from 'vitest'; test('smoke', () => expect(1))`,
    },
    { extends: ["vite-doctor/typescript/strict"], rules: deadId },
  );
  expect(diagnostics.filter((item) => item.ruleId === deadId).map((item) => item.code)).toEqual([
    "TS0025",
  ]);
});

const aliasConfigs: Record<string, string>[] = [
  {
    "tsconfig.json": JSON.stringify({ extends: "./config/aliases.json" }),
    "config/aliases.json": JSON.stringify({
      compilerOptions: { paths: { vitest: ["../src/lib.ts"] } },
    }),
  },
  {
    "vitest.config.ts": `export default { resolve: { alias: { vitest: '/src/lib.ts' } } }`,
  },
];

test.each([
  ["import './style.css'", "src/style.css", "p { color: red }"],
  ["import './data.json'", "src/data.json", "{}"],
  ["import './template.txt?raw'", "src/template.txt", "Hello"],
  ["const client = { mock() {} }; client.mock()", "src/unused.ts", "export {}"],
  ["export {}", "vite.config.ts", "export default {}"],
])("does not open every export for unrelated code: %s", async (source, asset, content) => {
  const diagnostics = await builtInReports(
    {
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "src/unrelated.ts": source,
      [asset]: content,
    },
    { extends: ["vite-doctor/typescript/strict"], rules: deadId },
  );
  expect(diagnostics.filter((item) => item.ruleId === deadId)).toHaveLength(1);
});

test("a computed import can reach an export in another workspace package", async () => {
  const diagnostics = await builtInReports(
    {
      "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": JSON.stringify({ name: "a", private: true, type: "module" }),
      "packages/b/package.json": JSON.stringify({
        name: "b",
        private: true,
        type: "module",
        exports: {},
      }),
      "packages/a/src/main.ts":
        "const name = 'run'; console.log((await import(`../../b/src/${name}.ts`)).run());",
      "packages/b/src/run.ts": `export function run(value = 0) { return value }
run(1)
function local(value = 0) { return value }
local(1)`,
    },
    { extends: ["vite-doctor/typescript/strict"], rules: deadId },
  );
  expect(
    diagnostics.filter((item) => item.ruleId === deadId).map((item) => item.range?.line),
  ).toEqual([3]);
});

test.each([
  [
    "publish-time exports",
    {
      "package.json": JSON.stringify({
        name: "lib",
        exports: "./src/dev.ts",
        publishConfig: { exports: "./dist/lib.js" },
      }),
      "src/dev.ts": "export const dev = true",
    },
  ],
  [
    "browser remapping",
    {
      "package.json": JSON.stringify({
        name: "app",
        private: true,
        browser: { vitest: "./src/lib.ts" },
      }),
      ...installedVitest,
      "src/barrel.ts": "export { clone } from 'vitest'",
      "src/hidden.ts": "import { clone } from './barrel'; clone(1)",
    },
  ],
] satisfies Array<[string, Record<string, string>]>)(
  "keeps exported callers open for %s",
  async (_label, files) => {
    const diagnostics = await builtInReports(
      {
        "src/lib.ts": `${lib}\nfunction local(value = 0) { return value }\nlocal(1)`,
        "src/a.ts": caller("a"),
        ...files,
      },
      { extends: ["vite-doctor/typescript/strict"], rules: deadId },
    );
    expect(
      diagnostics.filter((item) => item.ruleId === deadId).map((item) => item.range?.line),
    ).toEqual([5]);
  },
);

test.each(aliasConfigs)(
  "keeps an installed package name open when config may alias it to a local caller",
  async (configFiles) => {
    const diagnostics = await builtInReports(
      {
        ...installedVitest,
        ...configFiles,
        "src/lib.ts": lib,
        "src/a.ts": caller("a"),
        "tests/lib.test.ts": caller("ignored", "clone(1)", "vitest"),
      },
      { extends: ["vite-doctor/typescript/strict"], rules: deadId },
    );
    expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([]);
  },
);

test("honors a file override turning off the workspace pass", async () => {
  const diagnostics = await builtInReports(
    {
      "src/lib.ts": `${lib}\nfunction local(value = 0) { return value }\nlocal(1)`,
      "src/a.ts": caller("a"),
    },
    {
      extends: ["vite-doctor/typescript/strict"],
      rules: deadId,
      config: { overrides: [{ files: ["src/lib.ts"], rules: { [traceId]: "off" } }] },
    },
  );
  expect(
    diagnostics.filter((item) => item.ruleId === deadId).map((item) => item.range?.line),
  ).toEqual([5]);
});

test.each([
  { extends: ["vite-doctor/typescript/strict"], rules: deadId },
  { config: { rules: { [deadId]: "error" as const } } },
] satisfies DoctorRunOptions[])(
  "runs exported caller analysis when selecting only its Diagnostic Rule (%j)",
  async (options) => {
    const diagnostics = await builtInReports(
      { "src/lib.ts": lib, "src/a.ts": caller("a") },
      options,
    );
    expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([
      expect.objectContaining({ code: "TS0025", severity: options.config ? "error" : "warn" }),
    ]);
  },
);

test.each([
  [noUnpassedParameter.meta.id, "TS0026", lib, caller("a", "clone(1)")],
  [
    noCallerProvenGuard.meta.id,
    "TS0027",
    "export function run(options: object | undefined) { if (options === undefined) return; return options }",
    "import { run } from './lib'; run({})",
  ],
])("traces exported callers with the exact filter for %s", async (ruleId, code, target, use) => {
  const diagnostics = await builtInReports(
    { "src/lib.ts": target, "src/a.ts": use },
    { extends: ["vite-doctor/typescript/strict"], rules: ruleId },
  );
  expect(diagnostics.filter((item) => item.ruleId === ruleId).map((item) => item.code)).toEqual([
    code,
  ]);
});

test("honors the selected Rule's inline suppression for an export", async () => {
  const diagnostics = await builtInReports(
    {
      "src/lib.ts": `// doctor-disable-next-line ${deadId} -- keep the fallback\n${lib}`,
      "src/a.ts": caller("a"),
    },
    { extends: ["vite-doctor/typescript/strict"], rules: deadId },
  );
  expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([]);
});

test.each([
  [
    "excluded source",
    { "src/ignored.ts": caller("ignored", "clone(1)") },
    { exclude: ["**/ignored.ts"] },
  ],
  [
    "inline HTML module",
    {
      "index.html": '<script type="module">import { clone } from "/src/lib.ts"; clone(1)</script>',
    },
    {},
  ],
  [
    "alias in a test",
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, paths: { helpers: ["./src/lib.ts"] } },
      }),
      "tests/lib.test.ts": caller("ignored", "clone(1)", "helpers"),
    },
    {},
  ],
  [
    "concatenated dynamic import",
    { "src/lazy.ts": 'export const load = (name: string) => import("./" + name + ".ts")' },
    {},
  ],
  [
    "computed Vue import",
    { "src/lazy.vue": "<script setup>const load = (name) => import(`./${name}.ts`)</script>" },
    {},
  ],
] as const)(
  "keeps defaults open for %s without skipping local functions",
  async (_label, extra, config) => {
    const diagnostics = await builtInReports(
      {
        "src/lib.ts": `${lib}\nfunction local(value = 0) { return value }\nlocal(1)`,
        "src/a.ts": caller("a"),
        ...extra,
      },
      {
        extends: ["vite-doctor/typescript/strict"],
        config: { exclude: "exclude" in config ? [...config.exclude] : undefined },
      },
    );
    expect(
      diagnostics.filter((item) => item.ruleId === deadId).map((item) => item.range?.line),
    ).toEqual([5]);
  },
);

test("an export no package publishes closes when every importer passes the argument", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "src/b.ts": caller("b", `clone("x", new Map())`),
    }),
  ).toEqual(["src/lib.ts:1"]);
});

test("one importer that omits the argument keeps the default", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "src/b.ts": caller("b", `clone("x")`),
    }),
  ).toEqual([]);
});

test("a test file that imports the module keeps the default open", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "src/lib.test.ts": caller("check", `clone("x")`),
    }),
  ).toEqual([]);
});

test.each([
  "import type { Fixture } from './lib'",
  "export type { Fixture } from './lib'",
  "type Fixture = import('./lib').Fixture",
])("a type-only test reference does not open runtime callers: %s", async (testSource) => {
  expect(
    await dead({
      "src/lib.ts": `${lib}\nexport class Fixture {}`,
      "src/a.ts": caller("a"),
      "src/lib.test.ts": testSource,
    }),
  ).toEqual(["src/lib.ts:1"]);
});

test("a call in the defining file counts with the importers' calls", async () => {
  expect(
    await dead({
      "src/lib.ts": `${lib}export const local = () => clone(2)\n`,
      "src/a.ts": caller("a"),
    }),
  ).toEqual([]);
});

test("an importer's arguments are read in the importer's own file", async () => {
  const lax = `let memo: Map<unknown, unknown> | undefined = new Map()
export const reset = () => { memo = undefined }
`;
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": `import { clone } from "./lib"
${lax}export const a = () => clone(1, memo)
`,
    }),
  ).toEqual([]);
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": `import { clone } from "./lib"
const memo = new Map()
export const a = () => clone(1, memo)
`,
    }),
  ).toEqual(["src/lib.ts:1"]);
});

test("follows an alias, a default export and a namespace import", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": `import { clone as copy } from "./lib"\nexport const a = () => copy(1, new Map())\n`,
    }),
  ).toEqual(["src/lib.ts:1"]);
  expect(
    await dead({
      "src/lib.ts": `export default function clone(value: unknown, memo = new Map()) { return [value, memo] }\n`,
      "src/a.ts": `import copy from "./lib"\nexport const a = () => copy(1, new Map())\n`,
    }),
  ).toEqual(["src/lib.ts:1"]);
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": `import * as lib from "./lib"\nexport const a = () => lib.clone(1, new Map())\n`,
    }),
  ).toEqual(["src/lib.ts:1"]);
});

test.each([
  [
    "a namespace passed along",
    `import * as lib from "./lib"\nexport const a = () => [lib, lib.clone(1, new Map())]\n`,
  ],
  [
    "a namespace read by a computed key",
    `import * as lib from "./lib"\nexport const a = (k: "clone") => lib[k](1, new Map())\n`,
  ],
  [
    "a function passed as a value",
    `import { clone } from "./lib"\nexport const a = (xs: unknown[]) => [clone(1, new Map()), xs.map(clone)]\n`,
  ],
  [
    "a spread call",
    `import { clone } from "./lib"\nexport const a = (args: [unknown, Map<unknown, unknown>]) => clone(...args)\n`,
  ],
  [
    "a function bound with call",
    `import { clone } from "./lib"\nexport const a = () => [clone(1, new Map()), clone.call(undefined, 1, new Map())]\n`,
  ],
  [
    "a dynamic import",
    `export const a = () => import("./lib").then((m) => m.clone(1, new Map()))\n`,
  ],
  [
    "an import in a Vue component",
    `<script setup lang="ts">\nimport { clone } from "./lib"\nconst x = clone(1, new Map())\n</script>\n<template>{{ x }}</template>\n`,
  ],
])("keeps the default open behind %s", async (_name, source) => {
  const importer = source.startsWith("<script") ? "src/a.vue" : "src/a.ts";
  expect(await dead({ "src/lib.ts": lib, [importer]: source })).toEqual([]);
});

test("an importer Doctor cannot resolve keeps the default open", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": caller("a", undefined, "@/lib"),
    }),
  ).toEqual([]);
});

test.each([
  [
    "Vite alias",
    "helpers",
    { "vite.config.ts": `export default { resolve: { alias: { helpers: '/src/lib.ts' } } }` },
  ],
  [
    "Vite tsconfig paths",
    "helpers",
    {
      "vite.config.ts": `export default { resolve: { tsconfigPaths: true } }`,
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { helpers: ["./src/lib.ts"] } },
      }),
    },
  ],
  [
    "package imports",
    "#helpers",
    {
      "package.json": JSON.stringify({
        name: "app",
        private: true,
        imports: { "#helpers": "./src/lib.ts" },
      }),
    },
  ],
] satisfies Array<[string, string, Record<string, string>]>)(
  "keeps the default open when a %s caller cannot be resolved",
  async (_label, specifier, extra) => {
    const diagnostics = await builtInReports(
      {
        "src/lib.ts": lib,
        "src/a.ts": caller("a"),
        "src/b.ts": caller("b", "clone(1)", specifier),
        ...extra,
      },
      { extends: ["vite-doctor/typescript/strict"], rules: deadId },
    );
    expect(diagnostics.filter((item) => item.ruleId === deadId)).toEqual([]);
  },
);

test.each([
  [
    "a namespace self-import",
    { "src/lib.ts": `${lib}\nimport * as self from './lib'; self.clone(1)` },
  ],
  [
    "a Vitest mock factory",
    {
      "src/mock.ts": `vi.mock('./lib', async (importOriginal) => { const actual = await importOriginal(); actual.clone(1); return actual })`,
    },
  ],
  [
    "a commented glob call",
    { "src/routes.ts": `const routes = import.meta./* modules */glob('./*.ts')` },
  ],
] satisfies Array<[string, Record<string, string>]>)(
  "keeps the default open with %s",
  async (_label, extra) => {
    expect(await dead({ "src/lib.ts": lib, "src/a.ts": caller("a"), ...extra })).toEqual([]);
  },
);

test("a loader that picks files by pattern keeps the whole package open", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "src/routes.ts": `export const routes = import.meta.glob("./*.ts")\n`,
    }),
  ).toEqual([]);
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": caller("a"),
      "src/load.ts": `export const load = (name: string) => import(\`./\${name}\`)\n`,
    }),
  ).toEqual([]);
});

test("a package entry stays open", async () => {
  const manifest = (fields: object) => JSON.stringify({ name: "pkg", ...fields });
  const files = (fields: object, entry = "src/lib.ts") => ({
    "packages/pkg/package.json": manifest(fields),
    "packages/pkg/src/other.ts": "export {}",
    [`packages/pkg/${entry}`]: lib,
    "packages/pkg/src/use.ts": caller(
      "use",
      undefined,
      `./${entry.replace(/^src\//, "").replace(/\.ts$/, "")}`,
    ),
  });
  expect(await dead(files({ exports: { ".": "./src/lib.ts" } }))).toEqual([]);
  expect(await dead(files({ main: "./dist/lib.js" }))).toEqual([]);
  expect(await dead(files({ bin: { pkg: "./src/lib.ts" } }))).toEqual([]);
  expect(await dead(files({ exports: { "./*": "./dist/*.mjs" } }))).toEqual([]);
  expect(await dead(files({ exports: { ".": "./src/other.ts" } }))).toEqual([
    "packages/pkg/src/lib.ts:1",
  ]);
});

test("a barrel re-export is followed, and a barrel that is an entry keeps it open", async () => {
  const package_ = (entry: string) => ({
    "packages/pkg/package.json": JSON.stringify({ name: "pkg", exports: { ".": entry } }),
    "packages/pkg/src/lib.ts": lib,
    "packages/pkg/src/main.ts": "export {}",
    "packages/pkg/src/use.ts": caller("use", undefined, "./barrel"),
  });
  expect(
    await dead({
      ...package_("./src/main.ts"),
      "packages/pkg/src/barrel.ts": `export { clone } from "./lib"\n`,
    }),
  ).toEqual(["packages/pkg/src/lib.ts:1"]);
  expect(
    await dead({
      ...package_("./src/barrel.ts"),
      "packages/pkg/src/barrel.ts": `export { clone } from "./lib"\n`,
    }),
  ).toEqual([]);
  expect(
    await dead({
      ...package_("./src/main.ts"),
      "packages/pkg/src/barrel.ts": `export * from "./lib"\n`,
      "packages/pkg/src/main.ts": `export * from "./barrel"\n`,
    }),
  ).toEqual([]);
  expect(
    await dead({
      ...package_("./src/main.ts"),
      "packages/pkg/src/barrel.ts": `import { clone as inner } from "./lib"\nexport { inner as clone }\n`,
    }),
  ).toEqual(["packages/pkg/src/lib.ts:1"]);
  expect(
    await dead({
      ...package_("./src/main.ts"),
      "packages/pkg/src/barrel.ts": `export * as lib from "./lib"\n`,
    }),
  ).toEqual([]);
});

test("an export nothing imports and nothing calls stays open", async () => {
  expect(await dead({ "src/lib.ts": lib })).toEqual([]);
});

test("reports an option no importer passes", async () => {
  const files = {
    "src/lib.ts": `export function clone(value: unknown, memo = new Map()) { return [value, memo] }\n`,
    "src/a.ts": caller("a", "clone(1)"),
    "src/b.ts": caller("b", "clone(2)"),
  };
  expect(await reports(noUnpassedParameter, files)).toEqual(["src/lib.ts:1"]);
  expect(
    await reports(noUnpassedParameter, {
      ...files,
      "src/c.ts": caller("c", "clone(3, new Map())"),
    }),
  ).toEqual([]);
});

test("reports a guard every importer proves", async () => {
  const guarded = `export function run(options: object | undefined) {
  if (options === undefined) return
  return options
}
`;
  const call = (name: string, argument: string) =>
    `import { run } from "./lib"\nexport const ${name} = () => run(${argument})\n`;
  expect(
    await reports(noCallerProvenGuard, {
      "src/lib.ts": guarded,
      "src/a.ts": call("a", "{}"),
      "src/b.ts": call("b", "{ x: 1 }"),
    }),
  ).toEqual(["src/lib.ts:2"]);
  expect(
    await reports(noCallerProvenGuard, {
      "src/lib.ts": guarded,
      "src/a.ts": call("a", "{}"),
      "src/b.ts": call("b", "undefined"),
    }),
  ).toEqual([]);
});

test("a declared type in the importer is not proof that the argument is defined", async () => {
  expect(
    await dead({
      "src/lib.ts": lib,
      "src/a.ts": `import { clone } from "./lib"\nexport const a = (memo: Map<unknown, unknown>) => clone(1, memo)\n`,
    }),
  ).toEqual([]);
});

test("a Nuxt project with no proven auto-import registry keeps the default open", async () => {
  const files = { "src/lib.ts": lib, "src/a.ts": caller("a") };
  const nuxt = createProjectFixture({
    framework: "nuxt",
    files: { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }) },
  });
  try {
    expect(await reports(noDeadParameterDefault, files)).toEqual(["src/lib.ts:1"]);
    const result = await nuxt.run({
      rules: [traceExportedCallers, noDeadParameterDefault],
      files: {
        "app/utils/lib.ts": lib,
        "app/plugins/visible.ts": caller("a", undefined, "../utils/lib"),
        "app/plugins/implicit.ts": "export default () => clone(1)",
      },
    });
    expect(
      result.diagnostics.filter((item) => item.ruleId === noDeadParameterDefault.meta.id),
    ).toEqual([]);
  } finally {
    await nuxt.dispose();
  }
});
