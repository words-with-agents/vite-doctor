import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { expect, test } from "vite-plus/test";
import {
  createRule,
  defineDoctorExtension,
  defineRulePack,
  type ExportUsage,
} from "../../src/core/index.ts";
import { runViteDoctor } from "../../src/doctor.ts";

interface RunOptions {
  framework?: "vue" | "nuxt";
  /** Nuxt manifest `autoImports`, as `[name, file, as?]`. */
  registry?: Array<[name: string, file: string, as?: string]>;
  importsDirs?: string[];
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
      cache: false,
      extensions: [
        defineDoctorExtension({
          name: "capture",
          rulePacks: [
            defineRulePack({
              name: "capture",
              version: "0.0.0",
              rules: [capture],
              presets: { recommended: [capture.meta.id] },
            }),
          ],
        }),
      ],
    });
    if (found.length !== queries.length) throw new Error("The capture Rule did not run.");
    const rel = (file: string) => relative(root, file);
    return found.map((usage) => ({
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
  expect(usage.open).toEqual(kind === "explicit declaration" ? [] : ["unseen-importer"]);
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
    "test path": { "tests/lib.test.ts": "vi.mock('../src/lib')\n" },
  };
  for (const [label, extra] of Object.entries(unreadable)) {
    const [usage] = await usageOf({ "src/lib.ts": target, ...extra }, [["src/lib.ts", "fn"]]);
    expect(usage.open, label).toEqual(["unseen-importer"]);
  }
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
