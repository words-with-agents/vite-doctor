import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { expect, test, vi } from "vite-plus/test";
import { createRule, type ExportUsage } from "../../src/core/index.ts";
import { analyzeScript } from "../../src/core/internal/script-scope.ts";
import { runViteDoctor } from "../../src/doctor.ts";
import { fixtureExtension } from "./fixture-extension.ts";

vi.mock("../../src/core/internal/script-scope.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/core/internal/script-scope.ts")>();
  return { ...original, analyzeScript: vi.fn(original.analyzeScript) };
});

interface RunOptions {
  framework?: "vue" | "nuxt";
  /** Nuxt manifest `autoImports`, as `[name, file, alias?]`. */
  registry?: Array<[string, string, string?]>;
  importsDirs?: string[];
  exclude?: string[];
}

const pkg = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    name: "app",
    private: true,
    type: "module",
    dependencies: { vue: "3.5.0" },
    ...extra,
  });

async function usageOf(
  files: Record<string, string>,
  queries: Array<[file: string, name: string]>,
  options: RunOptions = {},
) {
  const root = mkdtempSync(join(tmpdir(), "doctor-export-usage-"));
  const found: ExportUsage[] = [];
  const capture = createRule({
    meta: {
      id: "test/export-usage",
      title: "Capture export usage",
      category: "architecture",
      severity: "info",
      execution: "workspace",
      cacheScope: "none",
    },
    create(ctx) {
      return {
        async onWorkspaceEnd() {
          const index = await ctx.inventory.exportUsage();
          for (const [file, name] of queries) found.push(index.of(join(root, file), name));
        },
      };
    },
  });
  try {
    const fixture: Record<string, string> = { "package.json": pkg(), ...files };
    if (options.framework === "nuxt") {
      fixture["package.json"] = pkg({ dependencies: { nuxt: "4.4.6" } });
      if (options.registry) {
        const entries = options.registry.map(([name, file, as]) => ({
          name,
          as,
          from: join(root, file),
          kind: "app",
        }));
        fixture[".nuxt/doctor.manifest.json"] = JSON.stringify({
          nuxtVersion: "4.4.6",
          vueVersion: "3.5",
          rootDir: root,
          srcDir: join(root, "app"),
          appDir: join(root, "app"),
          buildDir: join(root, ".nuxt"),
          generatedAt: new Date(Date.now() + 1000).toISOString(),
          autoImportEnabled: true,
          autoImports: entries,
          runtimeAutoImports: entries,
          importsDirs: options.importsDirs ?? [],
          components: [],
          layers: [{ root, priority: 0 }],
          routeRules: {},
          serverHandlers: [],
          modules: [],
          moduleSources: [],
        });
      }
    }
    for (const [file, text] of Object.entries(fixture)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    await runViteDoctor({
      root,
      framework: options.framework ?? "vue",
      analyses: "graph",
      rules: "test/export-usage",
      config: { exclude: options.exclude },
      cache: false,
      extensions: [fixtureExtension("capture", capture)],
    });
    if (found.length !== queries.length) throw new Error("The capture Rule did not run.");
    const rel = (file: string) => relative(root, file);
    return found.map((usage) => ({
      program: usage.calls[0]?.program,
      importers: usage.importers.map((item) => `${rel(item.file)} ${item.kind}`),
      calls: usage.calls.map((item) => `${rel(item.file)}:${item.call.arguments.length}`),
      reExports: usage.reExports.map((item) => `${rel(item.file)}#${item.name}`),
      entry: usage.entry,
      open: [...usage.open].sort(),
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const target = "export function fn(a?: string) { return a }\nexport function other() {}\n";

test("different exports share one importer program across a large graph", async () => {
  const files: Record<string, string> = {};
  const queries: [string, string][] = [];
  for (let i = 0; i < 70; i++) {
    files[`lib${i}.ts`] = target;
    files[`app${i}.ts`] = `import { fn, other } from './lib${i}'; fn('ok'); other()`;
    queries.push([`lib${i}.ts`, "fn"]);
  }
  const results = await usageOf(files, [...queries, ["lib0.ts", "other"]]);
  expect(results[0].calls).toEqual(["app0.ts:1"]);
  expect(results.at(-1)?.program).toBe(results[0].program);
});

test.each([
  { main: "./dist/index.js", files: ["dist"] },
  { exports: [{ require: "./compat.cjs" }, "./dist/lib.js"] },
])("keeps externally importable modules open (%j)", async (fields) => {
  const [usage] = await usageOf(
    {
      "package.json": pkg({ ...fields, private: false }),
      "src/lib.ts": target,
      "src/a.ts": "import { fn } from './lib'; fn('x')",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.calls).toEqual(["src/a.ts:1"]);
  expect(usage.open).toContain(fields.exports ? "public-entry" : "unknown-package");
});

test.each([
  [
    "a nested type manifest",
    "src/lib.ts",
    "./src/lib.ts",
    { "src/package.json": '{"type":"module"}' },
  ],
  ["an output retaining the src directory", "src/lib.ts", "./dist/src/lib.js", {}],
  ["an unmapped output", "src/lib.ts", "./bundled.js", {}],
  [
    "an existing output in a custom directory",
    "src/lib.ts",
    "./custom/bundle.js",
    {
      "custom/bundle.js": "export function fn() {}",
    },
  ],
  [
    "a partially shadowed wildcard",
    "src/lib.js",
    { "./*.js": "./src/*.js", "./lib*.js": null },
    {},
  ],
  ["a wildcard with a fixed target", "src/lib.ts", { "./*": "./src/lib.ts", "./": null }, {}],
  ["a URL-escaped target", "src/my lib.ts", "./src/my%20lib.ts", {}],
] satisfies Array<[string, string, unknown, Record<string, string>]>)(
  "keeps exports open for %s",
  async (_label, file, exports, extra) => {
    const [usage] = await usageOf(
      {
        "package.json": pkg({ private: false, exports }),
        [file]: target,
        ...extra,
      },
      [[file, "fn"]],
    );
    expect(usage.open).toContain(usage.entry === "entry" ? "public-entry" : "unknown-package");
  },
);

test.each([
  ["explicit declaration", "export function fn() {}"],
  ["named re-export", "export { fn } from './other'"],
  ["ambiguous stars", "export * from './other'"],
])("does not attribute a barrel's call to a hidden star export (%s)", async (kind, statement) => {
  const [usage] = await usageOf(
    {
      "src/lib.ts": target,
      "src/other.ts": target,
      "src/barrel.ts": `export * from './lib'; ${statement}`,
      "src/a.ts": "import { fn } from './barrel'; fn()",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.calls).toEqual([]);
  expect(usage.reExports).toEqual([]);
  expect(usage.open).toEqual(kind === "ambiguous stars" ? ["unseen-importer"] : []);
});

test("lists the importers and calls of one binding, not of its siblings", async () => {
  const [fn, other] = await usageOf(
    {
      "src/lib.ts": target,
      "src/a.ts": "import { fn } from './lib'\nfn('x')\nfn()\n",
      "src/b.ts": "import { other } from './lib'\nother()\n",
      "src/c.ts": "import * as lib from './lib'\nlib.fn(1)\nlib.other()\n",
      "src/d.ts": "import { fn as renamed } from './lib'\nrenamed(2)\n",
    },
    [
      ["src/lib.ts", "fn"],
      ["src/lib.ts", "other"],
    ],
  );
  expect(fn).toMatchObject({
    importers: ["src/a.ts import", "src/c.ts import", "src/d.ts import"],
    calls: ["src/a.ts:1", "src/a.ts:0", "src/c.ts:1", "src/d.ts:1"],
    entry: "internal",
    open: [],
  });
  expect(other.importers).toEqual(["src/b.ts import", "src/c.ts import"]);
  expect(other.calls).toEqual(["src/b.ts:0", "src/c.ts:0"]);
});

test("follows the re-export chain through barrels and renames", async () => {
  const [usage] = await usageOf(
    {
      "src/lib.ts": target,
      "src/mid.ts": "export { fn as renamed } from './lib'\nexport * from './lib'\n",
      "src/index.ts": "export * from './mid'\n",
      "src/a.ts": "import { renamed } from './mid'\nrenamed('x')\n",
      "src/b.ts": "import { fn } from './index'\nfn('y', 'z')\n",
      "src/mid2.ts": "import { fn } from './lib'\nexport { fn as viaImport }\n",
      "src/c.ts": "import { viaImport } from './mid2'\nviaImport()\n",
    },
    [["src/lib.ts", "fn"]],
    // `src/index.ts` is not a package entry here: the manifest has no `main` or `exports`.
  );
  expect(usage.reExports.toSorted()).toEqual([
    "src/index.ts#fn",
    "src/index.ts#renamed",
    "src/mid.ts#fn",
    "src/mid.ts#renamed",
    "src/mid2.ts#viaImport",
  ]);
  expect(usage.calls.toSorted()).toEqual(["src/a.ts:1", "src/b.ts:2", "src/c.ts:0"]);
  expect(usage.open).toEqual([]);
});

test("reports the package entry status of the export's file", async () => {
  const [published, internal] = await usageOf(
    {
      "package.json": pkg({ exports: { ".": "./src/index.ts" } }),
      "src/index.ts": "export { fn } from './lib'\nexport function top() {}\n",
      "src/lib.ts": target,
      "src/hidden.ts": "export function hidden() {}\n",
      "src/use.ts": "import { hidden } from './hidden'\nhidden()\n",
    },
    [
      ["src/lib.ts", "fn"],
      ["src/hidden.ts", "hidden"],
    ],
  );
  expect(published).toMatchObject({ entry: "internal", open: ["public-entry"] });
  expect(internal).toMatchObject({ entry: "internal", open: [] });

  const [top] = await usageOf(
    {
      "package.json": pkg({ main: "./src/index.ts" }),
      "src/index.ts": "export function top() {}\n",
    },
    [["src/index.ts", "top"]],
  );
  expect(top).toMatchObject({ entry: "entry", open: ["public-entry"] });
});

test("does not trace a star export shadowed by an explicit value", async () => {
  const [original, shadow] = await usageOf(
    {
      "src/lib.ts": target,
      "src/barrel.ts": "export * from './lib'\nexport function fn() {}\n",
      "src/use.ts": "import { fn } from './barrel'\nfn()\n",
    },
    [
      ["src/lib.ts", "fn"],
      ["src/barrel.ts", "fn"],
    ],
  );
  expect(original).toMatchObject({ calls: [], reExports: [], open: [] });
  expect(shadow.calls).toEqual(["src/use.ts:0"]);
});

test("keeps competing star exports open without attributing calls", async () => {
  const usages = await usageOf(
    {
      "src/lib.ts": target,
      "src/other.ts": target,
      "src/barrel.ts": "export * from './lib'\nexport * from './other'\n",
      "src/use.ts": "import { fn } from './barrel'\nfn()\n",
    },
    [
      ["src/lib.ts", "fn"],
      ["src/other.ts", "fn"],
    ],
  );
  for (const usage of usages)
    expect(usage).toMatchObject({ calls: [], reExports: [], open: ["unseen-importer"] });
});

test("traces a diamond of stars reaching the same binding once", async () => {
  const [usage] = await usageOf(
    {
      "src/lib.ts": target,
      "src/left.ts": "export * from './lib'\n",
      "src/right.ts": "import { fn as alias } from './lib'\nexport { alias as fn }\n",
      "src/barrel.ts": "export * from './left'\nexport * from './right'\n",
      "src/use.ts": "import { fn } from './barrel'\nfn()\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.calls).toEqual(["src/use.ts:0"]);
  expect(usage.open).toEqual([]);
});

test("traces nested star diamonds without expanding every path", async () => {
  const files: Record<string, string> = { "src/lib.ts": target };
  let source = "lib";
  for (let level = 0; level < 21; level++) {
    const left = `left-${level}`;
    const right = `right-${level}`;
    const barrel = `barrel-${level}`;
    files[`src/${left}.ts`] = files[`src/${right}.ts`] = `export * from './${source}'\n`;
    files[`src/${barrel}.ts`] = `export * from './${left}'\nexport * from './${right}'\n`;
    source = barrel;
  }
  files["src/use.ts"] = `import { fn } from './${source}'\nfn()\n`;

  const [usage] = await usageOf(files, [["src/lib.ts", "fn"]]);
  expect(usage.calls).toEqual(["src/use.ts:0"]);
  expect(usage.reExports).toHaveLength(63);
  expect(usage.open).toEqual([]);
});

test("does not reuse a cycle cutoff as a missing star export", async () => {
  const [usage] = await usageOf(
    {
      "src/lib.ts": target,
      "src/a.ts": "export * from './b'\nexport * from './lib'\n",
      "src/b.ts": "export * from './a'\n",
      "src/use.ts": "import { fn } from './b'\nfn()\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.calls).toEqual(["src/use.ts:0"]);
  expect(usage.reExports).toEqual(["src/a.ts#fn", "src/b.ts#fn"]);
  expect(usage.open).toEqual([]);
});

test("keeps published deep imports open without changing declared entry status", async () => {
  const [usage] = await usageOf(
    {
      "package.json": pkg({ private: false, main: "./src/index.js", files: ["src"] }),
      "src/index.js": "export const entry = true\n",
      "src/lib.js": "export function fn() {}\n",
    },
    [["src/lib.js", "fn"]],
  );
  expect(usage).toMatchObject({ entry: "internal", open: ["public-subpath"] });
});

test("keeps the set open when source selection excludes a caller", async () => {
  const [usage] = await usageOf(
    { "src/lib.ts": target, "src/use.ts": "import { fn } from './lib'\nfn()\n" },
    [["src/lib.ts", "fn"]],
    { exclude: ["src/use.ts"] },
  );
  expect(usage).toMatchObject({ calls: [], open: ["unseen-importer"] });
});

test("keeps the set open for a dynamic import", async () => {
  const [usage] = await usageOf(
    {
      "src/lib.ts": target,
      "src/a.ts": "import { fn } from './lib'\nfn()\n",
      "src/lazy.ts": "export const load = () => import('./lib')\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.open).toEqual(["dynamic-import"]);
  expect(usage.importers.toSorted()).toEqual(["src/a.ts import", "src/lazy.ts dynamic-import"]);
});

test("keeps the set open for an importer that Doctor cannot read", async () => {
  const unreadable = {
    "vue file": { "src/ui.vue": "<script setup>\nimport { fn } from './lib'\nfn()\n</script>\n" },
    "computed loader": {
      "src/loader.ts": "export const load = (name: string) => import(`./${name}`)\n",
    },
    "computed loader starting with a string": {
      "src/loader.ts": "export const load = (name: string) => import('./' + name)\n",
    },
    "test path": { "tests/lib.test.ts": "vi.mock('../src/lib')\n" },
  };
  for (const [label, extra] of Object.entries(unreadable)) {
    const [usage] = await usageOf({ "src/lib.ts": target, ...extra }, [["src/lib.ts", "fn"]]);
    expect(usage.open, label).toEqual(["unseen-importer"]);
  }
});

test("does not parse test files once an unseen importer leaves every export open", async () => {
  const testSource = "import { fn } from '../src/lib'\nfn()\n";
  const files = { "src/lib.ts": target, "tests/lib.test.ts": testSource };
  const parsedTest = () =>
    vi.mocked(analyzeScript).mock.calls.some(([source]) => source === testSource);

  vi.mocked(analyzeScript).mockClear();
  await usageOf(files, [["src/lib.ts", "fn"]]);
  expect(parsedTest()).toBe(true);

  vi.mocked(analyzeScript).mockClear();
  const [usage] = await usageOf(
    { ...files, "src/loader.ts": "export const load = (name: string) => import(name)\n" },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.open).toEqual(["unseen-importer"]);
  expect(parsedTest()).toBe(false);
});

test("keeps the set open for a use that is not a call", async () => {
  const uses = {
    "passed as a value": "import { fn } from './lib'\n[1].map(fn)\n",
    reassigned: "import { fn } from './lib'\nfn = null as never\n",
    "namespace escapes": "import * as lib from './lib'\nconsole.log(lib)\n",
    "computed member": "import * as lib from './lib'\nlib['fn']()\n",
  };
  for (const [label, source] of Object.entries(uses)) {
    const [usage] = await usageOf({ "src/lib.ts": target, "src/a.ts": source }, [
      ["src/lib.ts", "fn"],
    ]);
    expect(usage.open, label).toContain("used-as-value");
  }
});

test("keeps the set open for a spread call", async () => {
  const [usage] = await usageOf(
    { "src/lib.ts": target, "src/a.ts": "import { fn } from './lib'\nfn(...['x'])\n" },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.open).toEqual(["spread-call"]);
  expect(usage.calls).toEqual([]);
});

test("ignores type-only imports and a sibling binding's escape", async () => {
  const [usage] = await usageOf(
    {
      "src/lib.ts": target,
      "src/a.ts":
        "import type { fn } from './lib'\nimport { other } from './lib'\n[1].map(other)\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage).toMatchObject({ importers: [], calls: [], open: [] });
});

const composable = "export function useThing(a?: string) { return a }\n";
const nuxtPackage = { framework: "nuxt" } as const;

test("matches an aliased auto-import edge and keeps template-only registrations open", async () => {
  const [script, template, sibling] = await usageOf(
    {
      "app/lib/thing.ts": composable,
      "app/lib/other.ts": "export function useOther() {}\nexport function sibling() {}\n",
      "app/pages/index.ts": "export default () => useAlias()\n",
      "app/pages/other.vue": "<template>{{ useTemplate() }}</template>\n",
    },
    [
      ["app/lib/thing.ts", "useThing"],
      ["app/lib/other.ts", "useOther"],
      ["app/lib/other.ts", "sibling"],
    ],
    {
      ...nuxtPackage,
      registry: [
        ["useThing", "app/lib/thing.ts", "useAlias"],
        ["useOther", "app/lib/other.ts", "useTemplate"],
      ],
    },
  );
  expect(script).toMatchObject({
    importers: ["app/pages/index.ts auto-import"],
    open: ["auto-import-path"],
  });
  expect(template).toMatchObject({ importers: [], open: ["auto-import-path"] });
  expect(sibling.open).toEqual([]);
});

test("keeps every export of a Nuxt project open without an auto-import registry", async () => {
  const [usage] = await usageOf(
    {
      "app/composables/useThing.ts": composable,
      "app/lib/plain.ts": "export function plain() {}\n",
    },
    [["app/lib/plain.ts", "plain"]],
    nuxtPackage,
  );
  expect(usage.open).toContain("auto-import-registry-missing");
});

test("keeps the exports of an auto-import directory open and lists their reads", async () => {
  const options = {
    ...nuxtPackage,
    registry: [["useThing", "app/composables/useThing.ts"]] as Array<[string, string]>,
    importsDirs: ["app/composables"],
  };
  const [thing, plain] = await usageOf(
    {
      "app/composables/useThing.ts": composable,
      "app/lib/plain.ts": "export function plain() {}\n",
      "app/pages/index.ts": "export default function page() { return useThing('x') }\n",
    },
    [
      ["app/composables/useThing.ts", "useThing"],
      ["app/lib/plain.ts", "plain"],
    ],
    options,
  );
  expect(thing.open).toEqual(["auto-import-directory", "auto-import-path"]);
  expect(thing.importers).toEqual(["app/pages/index.ts auto-import"]);
  expect(plain.open).toEqual([]);
});

test("keeps an export open when a module registers its file by path string", async () => {
  const options = {
    ...nuxtPackage,
    registry: [] as Array<[string, string]>,
  };
  const [registered, other] = await usageOf(
    {
      "modules/feature/index.ts":
        "import { addImports, createResolver } from '@nuxt/kit'\n" +
        "const resolver = createResolver(import.meta.url)\n" +
        "export default () => addImports({ name: 'useFeature', from: resolver.resolve('./runtime/feature') })\n",
      "modules/feature/runtime/feature.ts": "export function useFeature() {}\n",
      "modules/feature/runtime/other.ts": "export function useOther() {}\n",
    },
    [
      ["modules/feature/runtime/feature.ts", "useFeature"],
      ["modules/feature/runtime/other.ts", "useOther"],
    ],
    options,
  );
  expect(registered.open).toContain("auto-import-path");
  expect(other.open).not.toContain("auto-import-path");
});

test("keeps an export open when the Nuxt registry exposes it under another name", async () => {
  const [usage] = await usageOf(
    {
      "app/lib/plain.ts": "export function fn() {}",
      "app/pages/index.ts": "import { renamed } from '#imports'; renamed()",
    },
    [["app/lib/plain.ts", "fn"]],
    {
      ...nuxtPackage,
      registry: [["fn", "app/lib/plain.ts", "renamed"]],
    },
  );
  expect(usage.open).toContain("auto-import-path");
});

test("treats ESM-only node_modules packages and subpaths as external without marking exports open", async () => {
  // Control: package with default export condition resolves via createRequire.
  const [control] = await usageOf(
    {
      "node_modules/cjs-or-default/package.json": JSON.stringify({
        name: "cjs-or-default",
        type: "module",
        exports: { ".": { default: "./index.mjs" } },
      }),
      "node_modules/cjs-or-default/index.mjs": "export const ok = 1;\n",
      "src/lib.ts": target,
      "src/a.ts":
        "import { ok } from 'cjs-or-default'\nimport { fn } from './lib'\nfn(String(ok))\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(control.open).toEqual([]);

  // ESM-only root export, subpath export, and wildcard subpath export.
  const [esm] = await usageOf(
    {
      "node_modules/esm-only/package.json": JSON.stringify({
        name: "esm-only",
        type: "module",
        exports: {
          ".": { import: "./index.mjs" },
          "./sub": { node: { import: "./sub.mjs" } },
          "./utils/*": { import: "./dist/*.mjs" },
          "./private/*": null,
        },
      }),
      "node_modules/esm-only/index.mjs": "export const a = 1;\n",
      "node_modules/esm-only/sub.mjs": "export const b = 2;\n",
      "node_modules/esm-only/dist/fmt.mjs": "export const c = 3;\n",
      "src/lib.ts": target,
      "src/a.ts":
        "import { a } from 'esm-only'\n" +
        "import { b } from 'esm-only/sub'\n" +
        "import { c } from 'esm-only/utils/fmt'\n" +
        "import { fn } from './lib'\n" +
        "fn(String(a + b + c))\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(esm.open).toEqual([]);
  expect(esm.calls).toEqual(["src/a.ts:1"]);

  // Restricted (null) subpath in exports must not be treated as external.
  const [restricted] = await usageOf(
    {
      "node_modules/esm-only/package.json": JSON.stringify({
        name: "esm-only",
        type: "module",
        exports: {
          ".": { import: "./index.mjs" },
          "./private/*": null,
        },
      }),
      "node_modules/esm-only/index.mjs": "export const a = 1;\n",
      "node_modules/esm-only/private/secret.mjs": "export const s = 1;\n",
      "src/lib.ts": target,
      "src/a.ts":
        "import { s } from 'esm-only/private/secret'\nimport { fn } from './lib'\nfn(String(s))\n",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(restricted.open).toEqual(["unseen-importer"]);
});

test.each([
  { import: null, node: null, default: "./index.mjs" },
  { node: { import: null, require: null }, default: "./index.mjs" },
])("keeps matched export denials open for %j", async (conditions) => {
  const [usage] = await usageOf(
    {
      "node_modules/blocked/package.json": JSON.stringify({ exports: { ".": conditions } }),
      "node_modules/blocked/index.mjs": "export const ok = 1;",
      "src/lib.ts": target,
      "src/a.ts": "import 'blocked'",
    },
    [["src/lib.ts", "fn"]],
  );
  expect(usage.open).toContain("unseen-importer");
});

test.each([null, { import: "./missing.mjs" }])(
  "keeps a shadowed subpath open when the nearest package exports %j",
  async (entry) => {
    const [usage] = await usageOf(
      {
        "node_modules/pkg/package.json": JSON.stringify({
          exports: { "./private": { import: "./index.mjs" } },
        }),
        "node_modules/pkg/index.mjs": "export const ok = 1;",
        "src/node_modules/pkg/package.json": JSON.stringify({ exports: { "./private": entry } }),
        "src/lib.ts": target,
        "src/a.ts": "import 'pkg/private'",
      },
      [["src/lib.ts", "fn"]],
    );
    expect(usage.open).toContain("unseen-importer");
  },
);
