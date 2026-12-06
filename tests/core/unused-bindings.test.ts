import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { relative } from "pathe";
import { expect, test } from "vite-plus/test";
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
      .map((item) => `${relative(root, item.file)}: ${item.message}`)
      .toSorted();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const main = "import { used } from './lib'\nconsole.log(used)\n";
const lib = "export const used = 1\nexport const CACHE_STORE_FILE = 'cache.json'\n";

test("reports an export no file imports and keeps its sibling", async () => {
  expect(await findings({ "src/main.ts": main, "src/lib.ts": lib }, EXPORT_RULE)).toEqual([
    'src/lib.ts: Export "CACHE_STORE_FILE" is not imported or called by any file of the run.',
  ]);
});

test("reports the origin of an export that a barrel re-exports and nobody imports", async () => {
  const files = {
    "src/main.ts": "import './barrel'\n",
    "src/barrel.ts": "export { value } from './lib'\n",
    "src/lib.ts": "export const value = 1\n",
  };
  expect(await findings(files, EXPORT_RULE)).toEqual([
    'src/lib.ts: Export "value" is not imported or called by any file of the run.',
  ]);
  expect(
    await findings(
      { ...files, "src/main.ts": "import { value } from './barrel'\nconsole.log(value)\n" },
      EXPORT_RULE,
    ),
  ).toEqual([]);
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
