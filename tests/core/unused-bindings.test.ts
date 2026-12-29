import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { relative, resolve } from "pathe";
import { expect, test } from "vite-plus/test";
import { RuleInputs } from "../../src/core/internal/rule-inputs.ts";
import { readUnusedDevDependencies } from "../../src/core/internal/workspace-dependencies.ts";
import { runViteDoctor } from "../../src/doctor.ts";

const EXPORT_RULE = "workspace/dead-code/unused-export-binding";
const DEV_RULE = "workspace/dead-code/unused-dev-dependency";

const pkg = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "app", private: true, type: "module", ...extra });

async function findings(
  files: Record<string, string>,
  rule: string,
  options: { framework?: "nuxt" | "vue" } = {},
) {
  return (await diagnostics(files, rule, options))
    .map((item) => `${item.file}: ${item.message}`)
    .toSorted();
}

async function diagnostics(
  files: Record<string, string>,
  rule: string,
  options: { framework?: "nuxt" | "vue" } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "doctor-unused-bindings-"));
  try {
    for (const [file, text] of Object.entries({ "package.json": pkg(), ...files })) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), text);
    }
    const result = await runViteDoctor({
      root,
      analyses: "dead-code",
      cache: false,
      framework: options.framework ?? "vue",
    });
    return result.diagnostics
      .filter((item) => item.ruleId === rule)
      .map((item) => ({ ...item, file: relative(root, item.file) }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const main = "import { used } from './lib'\nconsole.log(used)\n";
const lib = "export const used = 1\nexport const CACHE_STORE_FILE = 'cache.json'\n";
const installedVitest = {
  "package.json": pkg({ devDependencies: { vitest: "4.0.0" } }),
  "node_modules/vitest/package.json": JSON.stringify({ name: "vitest", main: "index.js" }),
  "node_modules/vitest/index.js": "module.exports = {}",
};

test("reports an export no file imports and keeps its sibling", async () => {
  expect(await findings({ "src/main.ts": main, "src/lib.ts": lib }, EXPORT_RULE)).toEqual([
    'src/lib.ts: Export "CACHE_STORE_FILE" is not imported or called by any file of the run.',
  ]);
});

test("keeps exports forwarded through a retained barrel even without a downstream consumer", async () => {
  const files = {
    "src/main.ts": "import './barrel'\n",
    "src/barrel.ts": "export { value as forwarded } from './lib'\n",
    "src/lib.ts": "export const value = 1\nexport const spare = 2\n",
  };
  expect(await findings(files, EXPORT_RULE)).toEqual([
    'src/lib.ts: Export "spare" is not imported or called by any file of the run.',
  ]);
  expect(
    await findings(
      { ...files, "src/main.ts": "import { forwarded } from './barrel'\nconsole.log(forwarded)\n" },
      EXPORT_RULE,
    ),
  ).toEqual(['src/lib.ts: Export "spare" is not imported or called by any file of the run.']);
});

test.each([
  ["a type import", "import type { Model as Item } from './lib'\nexport type Use = Item\n"],
  ["an inline type import", "import { type Model } from './lib'\nexport type Use = Model\n"],
  ["a type re-export", "export type { Model as Item } from './lib'\n"],
  ["an inline type re-export", "export { type Model } from './lib'\n"],
  ["an import type expression", "export type Use = import('./lib').Model\n"],
])("preserves a value export needed by %s", async (_, consumer) => {
  expect(
    await findings(
      {
        "src/main.ts": `import './lib'\n${consumer}`,
        "src/lib.ts": "export class Model {}\nexport const spare = 2\n",
      },
      EXPORT_RULE,
    ),
  ).toEqual(['src/lib.ts: Export "spare" is not imported or called by any file of the run.']);
});

test.each([
  ["a call", "import { fn } from './lib'\nfn()\n"],
  ["a namespace member", "import * as lib from './lib'\nlib.fn()\n"],
  ["a value", "import { fn } from './lib'\nconsole.log([fn])\n"],
  ["a dynamic import", "void import('./lib')\n"],
  ["a spread call", "import { fn } from './lib'\nfn(...[1])\n"],
])("stays silent when the export is used through %s", async (_, importer) => {
  expect(
    await findings(
      {
        "src/main.ts": importer,
        "src/lib.ts": "export function fn(...a: number[]) { return a }\n",
      },
      EXPORT_RULE,
    ),
  ).toEqual([]);
});

test("stays silent on open reasons the usage index reports", async () => {
  const unused = "export const unusedValue = 1\n";
  // A public subpath export names the file.
  expect(
    await findings(
      {
        "package.json": pkg({ private: false, exports: { "./util": "./src/util.ts" } }),
        "src/main.ts": "import './util'\n",
        "src/util.ts": unused,
      },
      EXPORT_RULE,
    ),
  ).toEqual([]);
  // A Vue template can use an export that no script names.
  expect(
    await findings(
      {
        "src/main.ts": "import './App.vue'\n",
        "src/App.vue":
          "<script setup lang='ts'>\nimport Comp from './comp.ts'\n</script>\n<template><Comp /></template>\n",
        "src/comp.ts": "export const Comp = {}\nexport default Comp\n",
      },
      EXPORT_RULE,
    ),
  ).toEqual([]);
  // A test imports the module by path, which Doctor cannot follow.
  expect(
    await findings(
      {
        "src/main.ts": main,
        "src/lib.ts": lib,
        "tests/lib.test.ts":
          "import { CACHE_STORE_FILE } from '../src/lib'\nconsole.log(CACHE_STORE_FILE)\n",
      },
      EXPORT_RULE,
    ),
  ).toEqual([]);
  // A Nuxt project without a Doctor manifest may inject any export by name.
  expect(
    await findings(
      {
        "package.json": pkg({ dependencies: { nuxt: "4.4.6" } }),
        "nuxt.config.ts": "export default {}\n",
        "app/lib/main.ts": "import { used } from './lib'\nconsole.log(used)\n",
        "app/lib/lib.ts": lib,
      },
      EXPORT_RULE,
      { framework: "nuxt" },
    ),
  ).toEqual([]);
});

test("keeps an export a test imports through an alias or an unresolved path", async () => {
  const files = { "src/main.ts": main, "src/lib.ts": lib };
  const aliased = {
    "package.json": pkg({ dependencies: { nuxt: "4.4.6" } }),
    "nuxt.config.ts": "export default {}\n",
    "app/main.ts": "import { used } from './lib'\nconsole.log(used)\n",
    "app/lib.ts": lib,
  };
  const cases: Array<[Record<string, string>, "nuxt" | "vue"]> = [
    [{ ...files, "tests/a.test.ts": "import { CACHE_STORE_FILE } from '~~/src/lib'\n" }, "vue"],
    [{ ...files, "tests/a.test.ts": "vi.mock('#shared/lib')\n" }, "vue"],
    [{ ...files, "tests/a.test.ts": "const lib = await import('@/missing/lib')\n" }, "vue"],
    [{ ...aliased, "tests/a.test.ts": "import { CACHE_STORE_FILE } from '@@/app/lib'\n" }, "nuxt"],
  ];
  for (const [project, framework] of cases)
    expect(await findings(project, EXPORT_RULE, { framework })).toEqual([]);
  // Test helpers and dependencies are no importers of project files.
  expect(
    await findings(
      {
        ...files,
        "tests/helper.ts": "export const helper = 1\n",
        "tests/a.test.ts": "import { helper } from './helper'\nimport { it } from 'vitest'\n",
        ...installedVitest,
      },
      EXPORT_RULE,
    ),
  ).toEqual([
    'src/lib.ts: Export "CACHE_STORE_FILE" is not imported or called by any file of the run.',
  ]);
});

test.each([
  "import { spare } from /* fixture */ '../src/lib'",
  "export { spare } from /* fixture */ '../src/lib'",
  "const lib = require(/* fixture */ '../src/lib')",
  "vi.mock(/* fixture */ '../src/lib')",
  "vi.mock(import(/* fixture */ '../src/lib'))",
  "jest.requireActual(/* fixture */ '../src/lib')",
  "import type { Model } from /* fixture */ '../src/lib'",
  "export type { Model } from /* fixture */ '../src/lib'",
  "type Model = import(/* fixture */ '../src/lib').Model",
])("keeps exports referenced by test syntax: %s", async (testSource) => {
  expect(
    await findings(
      {
        "src/main.ts": "import './lib'\n",
        "src/lib.ts": "export const spare = 1\nexport class Model {}\n",
        "tests/lib.test.ts": testSource,
      },
      EXPORT_RULE,
    ),
  ).toEqual([]);
});

test.each(["module.require", "module['require']"])(
  "keeps exports loaded through %s in a CommonJS test",
  async (loader) => {
    expect(
      await findings(
        {
          "src/main.ts": "import './lib.mjs'\nimport './unused.mjs'\n",
          "src/lib.mjs": "export const spare = 1\n",
          "src/unused.mjs": "export const orphan = 2\n",
          "tests/lib.test.cjs": `const assert = require('node:assert/strict')\nassert.equal(${loader}('../src/lib.mjs').spare, 1)\n`,
        },
        EXPORT_RULE,
      ),
    ).toEqual([
      'src/unused.mjs: Export "orphan" is not imported or called by any file of the run.',
    ]);
  },
);

test.each([
  "vi.stubGlobal('fetch', vi.fn())",
  "// import 'unknown-alias'",
  "const fixture = \"require('unknown-alias')\"",
])("does not treat unrelated test syntax as a module reference: %s", async (testSource) => {
  expect(
    await findings(
      {
        ...installedVitest,
        "src/main.ts": "import './lib'\n",
        "src/lib.ts": "export const spare = 1\n",
        "tests/lib.test.ts": `import { vi } from 'vitest'\n${testSource}\n`,
      },
      EXPORT_RULE,
    ),
  ).toEqual(['src/lib.ts: Export "spare" is not imported or called by any file of the run.']);
});

test("reads the cached File Facts on a second run", async () => {
  const root = await mkdtemp(join(tmpdir(), "doctor-unused-bindings-cache-"));
  try {
    const files = {
      "package.json": pkg(),
      "src/main.ts":
        "import type { Shape } from './types'\nimport { used } from './lib'\nexport const area = (shape: Shape) => [shape, used]\n",
      "src/types.ts": "export const Shape = 1\n",
      "src/lib.ts": lib,
    };
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), text);
    }
    const options = { root, analyses: "dead-code", cache: true, framework: "vue" as const };
    const messages = async () =>
      (await runViteDoctor(options)).diagnostics
        .filter((item) => item.ruleId === EXPORT_RULE)
        .map((item) => `${relative(root, item.file)}: ${item.message}`)
        .toSorted();
    const first = await messages();
    expect(first).toContain(
      'src/lib.ts: Export "CACHE_STORE_FILE" is not imported or called by any file of the run.',
    );
    expect(first.join()).not.toContain("src/types.ts");
    expect(await messages()).toEqual(first);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const installed = (...names: string[]) =>
  Object.fromEntries(
    names.map((name) => [`node_modules/${name}/package.json`, JSON.stringify({ name })]),
  );

test("reports an installed devDependency that no file of the project uses", async () => {
  expect(
    await findings(
      {
        "package.json": pkg({
          devDependencies: { "left-pad": "1.0.0", "date-fns": "4.0.0" },
        }),
        ...installed("left-pad", "date-fns"),
        "src/main.ts": "import { format } from 'date-fns'\nconsole.log(format)\n",
      },
      DEV_RULE,
    ),
  ).toEqual(['package.json: devDependency "left-pad" is not used by any file of the project.']);
});

test("stops reading project files once every devDependency has a consumer", async () => {
  const root = await mkdtemp(join(tmpdir(), "doctor-unused-bindings-reads-"));
  try {
    const files = {
      "package.json": pkg({ scripts: { lint: "oxlint ." }, devDependencies: { oxlint: "1.0.0" } }),
      "packages/app/package.json": pkg({ devDependencies: { "date-fns": "4.0.0" } }),
      ...installed("oxlint", "date-fns"),
      "docs/data.json": "{}",
      "packages/app/src/a.ts": "export const a = 1\n",
      "packages/app/src/z.ts": "import { format } from 'date-fns'\nconsole.log(format)\n",
    };
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), text);
    }
    const importer = {
      path: resolve(root, "packages/app/src/z.ts"),
      imports: [{ source: "date-fns", specifiers: ["format"], kind: "value" as const }],
      reExports: [],
      dynamicImports: [],
    };
    const read: string[] = [];
    const { fs } = new RuleInputs(root).frame();
    const tracked = {
      ...fs,
      readText(path: string) {
        read.push(relative(root, path));
        return fs.readText(path);
      },
    };
    expect(readUnusedDevDependencies(root, tracked, [importer])).toEqual([]);
    expect(read).toEqual(["packages/app/src/z.ts"]);

    read.length = 0;
    expect(readUnusedDevDependencies(root, tracked, [])).toEqual([]);
    expect(read).toContain("packages/app/src/z.ts");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("judges many devDependencies shared by several manifests", async () => {
  const tools = Array.from({ length: 12 }, (_, index) => `tool-kit-${index}`);
  const names = [...tools, "@scope/tool", "left-pad"];
  const devDependencies = Object.fromEntries(names.map((name) => [name, "1.0.0"]));
  expect(
    await findings(
      {
        "package.json": pkg({ scripts: { lint: "run-tool-0" }, devDependencies }),
        "packages/app/package.json": pkg({ devDependencies }),
        "packages/app/src/index.ts": [...tools.slice(1), "@scope/tool/register"]
          .map((name) => `import "${name}"\n`)
          .join(""),
        ...installed(...names),
        "node_modules/tool-kit-0/package.json": pkg({
          name: "tool-kit-0",
          bin: { "run-tool-0": "bin.js" },
        }),
      },
      DEV_RULE,
    ),
  ).toEqual([
    'package.json: devDependency "left-pad" is not used by any file of the project.',
    'packages/app/package.json: devDependency "left-pad" is not used by any file of the project.',
  ]);
});

test("counts scripts, config, tests, binaries and peer dependencies as consumers", async () => {
  expect(
    await findings(
      {
        "package.json": pkg({
          scripts: { lint: "oxlint .", check: "vp check", release: "foo-cli publish" },
          devDependencies: {
            oxlint: "1.0.0",
            "vite-plus": "1.0.0",
            "foo-tool": "1.0.0",
            "plugin-in-config": "1.0.0",
            "only-in-test": "1.0.0",
            "peer-of-host": "1.0.0",
            "@types/node": "24.0.0",
            "eslint-plugin-vue": "10.0.0",
          },
          dependencies: { host: "1.0.0" },
        }),
        ...installed("oxlint", "plugin-in-config", "only-in-test", "peer-of-host"),
        ...installed("@types/node", "eslint-plugin-vue"),
        "node_modules/vite-plus/package.json": JSON.stringify({
          name: "vite-plus",
          bin: { vp: "bin.js" },
        }),
        "node_modules/foo-tool/package.json": JSON.stringify({
          name: "foo-tool",
          bin: { "foo-cli": "bin.js" },
        }),
        "node_modules/host/package.json": JSON.stringify({
          name: "host",
          peerDependencies: { "peer-of-host": "*" },
        }),
        "vite.config.ts":
          "import plugin from 'plugin-in-config'\nexport default { plugins: [plugin()] }\n",
        "tests/a.test.ts": "import 'only-in-test'\n",
        "src/main.ts": "import 'host'\n",
      },
      DEV_RULE,
    ),
  ).toEqual([]);
});

test.each(["dependencies", "peerDependencies"])(
  "counts a peer reached through an installed package's %s",
  async (edge) => {
    expect(
      await findings(
        {
          "package.json": pkg({
            devDependencies: { "peer-of-inner": "1.0.0", orphan: "1.0.0" },
            dependencies: { host: "1.0.0" },
          }),
          ...installed("peer-of-inner", "orphan"),
          "node_modules/host/package.json": JSON.stringify({
            name: "host",
            [edge]: { inner: "1.0.0" },
          }),
          "node_modules/inner/package.json": JSON.stringify({
            name: "inner",
            peerDependencies: { "peer-of-inner": "*", host: "*", missing: "*" },
            peerDependenciesMeta: { missing: { optional: true } },
          }),
          "src/main.ts": "import 'host'\n",
        },
        DEV_RULE,
      ),
    ).toEqual(['package.json: devDependency "orphan" is not used by any file of the project.']);
  },
);

test("ignores peers declared only by a shadowed root install", async () => {
  expect(
    await findings(
      {
        "packages/a/package.json": pkg({
          dependencies: { host: "2.0.0" },
          devDependencies: { orphan: "1.0.0" },
        }),
        "packages/a/src/main.ts": "import 'host'\n",
        "packages/a/node_modules/host/package.json": JSON.stringify({ name: "host" }),
        "packages/a/node_modules/orphan/package.json": JSON.stringify({ name: "orphan" }),
        "node_modules/host/package.json": JSON.stringify({
          name: "host",
          peerDependencies: { orphan: "*" },
        }),
      },
      DEV_RULE,
    ),
  ).toEqual([
    'packages/a/package.json: devDependency "orphan" is not used by any file of the project.',
  ]);
});

test("counts a mention in another package or at the root, and judges each manifest by its own installs", async () => {
  const files = {
    "package.json": pkg({ devDependencies: { "root-tool": "1.0.0" } }),
    "scripts/check.mjs": "import 'used-elsewhere'\n",
    ...installed("root-tool", "used-elsewhere", "orphan"),
    "packages/a/package.json": pkg({
      name: "a",
      devDependencies: { "used-elsewhere": "1.0.0", orphan: "1.0.0" },
    }),
    "packages/a/src/index.ts": "export {}\n",
    "packages/b/package.json": pkg({ name: "b", devDependencies: { "not-installed": "1.0.0" } }),
    "packages/b/src/index.ts": "export {}\n",
  };
  expect(await findings(files, DEV_RULE)).toEqual([
    'package.json: devDependency "root-tool" is not used by any file of the project.',
    'packages/a/package.json: devDependency "orphan" is not used by any file of the project.',
  ]);
});

test("keeps implicit Nitro and NuxtHub tools while reporting an unrelated unused dependency", async () => {
  expect(
    await findings(
      {
        "package.json": pkg({
          scripts: { dev: "nuxt dev", generate: "nuxt db generate" },
          dependencies: { nuxt: "4.4.6", "@nuxthub/core": "0.10.15" },
          devDependencies: { wrangler: "4.0.0", "drizzle-kit": "0.31.0", orphan: "1.0.0" },
        }),
        ...installed("nuxt", "@nuxthub/core", "wrangler", "drizzle-kit", "orphan"),
        "nuxt.config.ts":
          "export default { modules: ['@nuxthub/core'], nitro: { preset: 'cloudflare-module', compatibilityDate: '2025-07-15' } }\n",
        "wrangler.toml": '[[kv_namespaces]]\nbinding = "CACHE"\nid = "dummy"\n',
      },
      DEV_RULE,
      { framework: "nuxt" },
    ),
  ).toEqual(['package.json: devDependency "orphan" is not used by any file of the project.']);
});

test("counts a binary invoked by a Bash script", async () => {
  expect(
    await findings(
      {
        "package.json": pkg({
          scripts: { build: "bash scripts/build.bash" },
          devDependencies: { "shell-tool": "1.0.0" },
        }),
        "node_modules/shell-tool/package.json": JSON.stringify({ bin: { "my-command": "bin.js" } }),
        "scripts/build.bash": "my-command\n",
      },
      DEV_RULE,
    ),
  ).toEqual([]);
});

test("counts installed optional peers without requiring missing optional packages", async () => {
  expect(
    await findings(
      {
        "package.json": pkg({
          optionalDependencies: { "optional-host": "1.0.0", missing: "1.0.0" },
          devDependencies: { "peer-tool": "1.0.0", orphan: "1.0.0" },
        }),
        ...installed("peer-tool", "orphan"),
        "node_modules/optional-host/package.json": JSON.stringify({
          peerDependencies: { "peer-tool": "*" },
        }),
      },
      DEV_RULE,
    ),
  ).toEqual(['package.json: devDependency "orphan" is not used by any file of the project.']);
});

test("locates an unused dependency in devDependencies rather than an earlier override", async () => {
  const manifest = pkg({ overrides: { tool: "1.0.0" }, devDependencies: { tool: "1.0.0" } });
  const [diagnostic] = await diagnostics(
    { "package.json": manifest, ...installed("tool") },
    DEV_RULE,
  );
  expect(diagnostic?.range).toMatchObject({ start: manifest.lastIndexOf('"tool"') });
});
