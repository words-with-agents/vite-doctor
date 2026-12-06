import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noDeadDefineGuard, noDeadResolvedConfigGuard } from "../../src/rules.ts";

const fixtureRoot = /^.*vite-doctor-fixture-[^/]+\//;

const config = (define = `{ __BASE__: '"/app/"' }`, extra = "") =>
  `export default { ${extra}define: ${define} }`;
const guard =
  "export function base() {\n  try {\n    return __BASE__\n  } catch {\n    return '/'\n  }\n}";

async function defineGuards(files: Record<string, string>) {
  const { diagnostics } = await runProjectFixture({
    framework: "vite",
    rules: [noDeadDefineGuard],
    files,
  });
  return diagnostics.map(({ code, file }) => `${code} ${file.replace(fixtureRoot, "")}`);
}

const entry = (src = "/src/base.ts") => `<script type="module" src="${src}"></script>`;

test.each([
  ["an unbundled Node script", "scripts/base.js", {}],
  ["a public asset", "public/base.js", { "index.html": entry("/base.js") }],
  [
    "a script only imported for its types",
    "src/base.ts",
    {
      "index.html": entry("/src/main.ts"),
      "src/main.ts": "import type { base } from './base.ts'; export type Base = typeof base",
    },
  ],
] satisfies [string, string, Record<string, string>][])(
  "VITE0034 skips %s",
  async (_name, file, files) => {
    expect(
      await defineGuards({
        "vite.config.ts": config("{ __BASE__: '1' }"),
        [file]: guard,
        ...files,
      }),
    ).toEqual([]);
  },
);

test.each([
  [
    "a plugin config override",
    config(
      "{ __BASE__: '1' }",
      "plugins: [{ name: 'override', config: () => ({ define: { __BASE__: 'missing' } }) }], ",
    ),
    guard,
  ],
  ["template interpolation in replacement source", config("{ __BASE__: '`${missing}`' }"), guard],
  [
    "a shadowed stringify",
    "const JSON = { stringify: () => 'missing' }; " +
      config("{ __BASE__: JSON.stringify('/app/') }"),
    guard,
  ],
  [
    "a throwing setter",
    config("{ __BASE__: '1' }"),
    "const obj = { set value(v) { throw v } }; try { obj.value = __BASE__ } catch {}",
  ],
  [
    "a compound assignment",
    config("{ __BASE__: '1' }"),
    "let value = Symbol(); try { value += __BASE__ } catch {}",
  ],
  [
    "a destructuring initializer",
    config("{ __BASE__: null }"),
    "try { const { value } = __BASE__ } catch {}",
  ],
  ["a resource declaration", config("{ __BASE__: 1 }"), "try { using value = __BASE__ } catch {}"],
  [
    "an immutable binding",
    config("{ __BASE__: 1 }"),
    "const value = 0; try { value = __BASE__ } catch {}",
  ],
  [
    "an uninitialized binding",
    config("{ __BASE__: 1 }"),
    "try { value = __BASE__ } catch {}; let value",
  ],
])("VITE0034 skips %s even in the app entry graph", async (_name, viteConfig, source) => {
  expect(
    await defineGuards({
      "index.html": entry(),
      "vite.config.ts": viteConfig,
      "src/base.ts": source,
    }),
  ).toEqual([]);
});

test("VITE0034 reports a try/catch around a define constant of the app config", async () => {
  expect(
    await defineGuards({
      "index.html": entry("/src/main.ts"),
      "vite.config.ts": config(undefined, "plugins: [], "),
      "src/main.ts": "import './assign.ts'; import './base.ts'",
      "src/base.ts": guard,
      "src/assign.ts": "let v = ''\ntry {\n  v = __BASE__\n} catch {\n  v = '/'\n}\nexport { v }",
    }),
  ).toEqual(["VITE0034 src/assign.ts", "VITE0034 src/base.ts"]);
});

test.each([
  ["a try with other work", "try { log(); return __BASE__ } catch { return '/' }"],
  ["a try without a catch", "try { return __BASE__ } finally { log() }"],
  ["a shadowing binding", "const __BASE__ = '/x'\ntry { return __BASE__ } catch { return '/' }"],
  ["a different constant", "try { return __OTHER__ } catch { return '/' }"],
  ["a typeof read", "try { return typeof __BASE__ } catch { return '/' }"],
])("VITE0034 passes %s", async (_name, body) => {
  expect(
    await defineGuards({
      "index.html": entry(),
      "vite.config.ts": config(),
      "src/base.ts": `export function base() {\n  ${body}\n}`,
    }),
  ).toEqual([]);
});

test.each([
  ["a bare expression, which may throw when read", "{ __BASE__: 'process.env.BASE' }"],
  ["a computed value", "{ __BASE__: process.env.BASE }"],
  ["a spread that can override the key", "{ __BASE__: '1', ...extra }"],
  ["a conditional define", "command === 'build' ? { __BASE__: '1' } : {}"],
])("VITE0034 passes a define set from %s", async (_name, define) => {
  expect(
    await defineGuards({
      "index.html": entry(),
      "vite.config.ts": config(define),
      "src/base.ts": guard,
    }),
  ).toEqual([]);
});

test("VITE0034 reports a define of a literal string, number and boolean", async () => {
  const guards = ["'\"/app/\"'", "1", "true"].map((value) =>
    defineGuards({
      "index.html": entry(),
      "vite.config.ts": config(`{ __BASE__: ${value} }`),
      "src/base.ts": guard,
    }),
  );
  for (const result of await Promise.all(guards)) expect(result).toEqual(["VITE0034 src/base.ts"]);
});

test.each([
  [
    "a library source file the config of another package builds",
    {
      "packages/lib/package.json": '{ "name": "lib", "exports": "./src/client.ts" }',
      "packages/lib/index.html": entry("/src/client.ts"),
      "packages/lib/vite.config.ts": config(),
      "packages/lib/src/client.ts": guard,
    },
  ],
  [
    "a file another package imports",
    {
      "packages/app/index.html": entry("/src/main.ts"),
      "packages/app/vite.config.ts": config(),
      "packages/app/src/main.ts": "export { base } from './base.ts'",
      "packages/app/src/base.ts": guard,
      "packages/other/src/main.ts": "import { base } from '../../app/src/main.ts'\nbase()",
    },
  ],
  [
    "a file of a nested package",
    {
      "index.html": entry("/packages/inner/src/base.ts"),
      "vite.config.ts": config(),
      "packages/inner/package.json": '{ "name": "inner" }',
      "packages/inner/src/base.ts": guard,
    },
  ],
  [
    "a file under a nearer Vite config",
    {
      "index.html": entry("/packages/inner/src/base.ts"),
      "vite.config.ts": config(),
      "packages/inner/vite.config.ts": "export default {}",
      "packages/inner/src/base.ts": guard,
    },
  ],
  [
    "a test file",
    {
      "index.html": entry("/src/base.test.ts"),
      "vite.config.ts": config(),
      "src/base.test.ts": guard,
    },
  ],
  [
    "a config with a root option",
    {
      "index.html": entry(),
      "vite.config.ts": config(undefined, "root: 'web', "),
      "src/base.ts": guard,
    },
  ],
  [
    "a config with environments",
    {
      "index.html": entry(),
      "vite.config.ts": config(undefined, "environments: {}, "),
      "src/base.ts": guard,
    },
  ],
])("VITE0034 passes %s", async (_name, files) => {
  expect(await defineGuards(files)).toEqual([]);
});

async function resolvedConfigGuards(files: Record<string, string>) {
  const { diagnostics } = await runProjectFixture({
    framework: "vite",
    rules: [noDeadResolvedConfigGuard],
    files,
  });
  return diagnostics.map(({ code, file }) => `${code} ${file.replace(fixtureRoot, "")}`);
}

const plugin = (hook: string) => `export const plugin = {\n  name: 'p',\n  ${hook}\n}`;

test.each([
  "configResolved(config) { return config.plugins ?? [] }",
  "configResolved: (config) => config.resolve?.alias",
  "configResolved: { handler(config) { return config.root ?? process.cwd() } }",
  "async configResolved(config) { const names = (config.plugins ?? []).map((p) => p.name) }",
])("VITE0035 reports a guard in %s", async (hook) => {
  expect(await resolvedConfigGuards({ "src/p.ts": plugin(hook) })).toEqual(["VITE0035 src/p.ts"]);
});

test.each([
  ["a field Vite may leave unset", "configResolved(config) { return config.define ?? {} }"],
  [
    "a field of a nested object",
    "configResolved(config) { return config.build.target ?? 'es2022' }",
  ],
  [
    "a reassigned parameter",
    "configResolved(config) { config = other; return config.plugins ?? [] }",
  ],
  [
    "a deleted field",
    "configResolved(config) { delete config.plugins; return config.plugins ?? [] }",
  ],
  [
    "a replaced field",
    "configResolved(config) { config.plugins = undefined; return config.plugins ?? [] }",
  ],
  [
    "a config that escapes to a helper",
    "configResolved(config) { mutate(config); return config.plugins ?? [] }",
  ],
  [
    "a shadowing parameter",
    "configResolved(config) { return ((config) => config.plugins ?? [])({}) }",
  ],
  ["a non-plugin object", "configResolved(config) { return config.plugins ?? [] }"],
])("VITE0035 passes %s", async (name, hook) => {
  const source = name === "a non-plugin object" ? `export const x = {\n  ${hook}\n}` : plugin(hook);
  expect(await resolvedConfigGuards({ "src/p.ts": source })).toEqual([]);
});

test.each([
  ["a method call", "export function replay(p) { return p.configResolved({ root: '/' }) }"],
  ["a test", "plugin.configResolved?.({ root: '/' })"],
  ["a string lookup", "Reflect.get(plugin, 'configResolved')"],
  ["a destructure", "const { configResolved } = plugin"],
])("VITE0035 passes when the workspace calls the hook by hand: %s", async (_name, caller) => {
  expect(
    await resolvedConfigGuards({
      "src/p.ts": plugin("configResolved(config) { return config.plugins ?? [] }"),
      "test/p.test.ts": caller,
    }),
  ).toEqual([]);
});

test.each(["script", 'script setup lang="ts"'])(
  "VITE0035 passes when a Vue <%s> replays a hook",
  async (block) => {
    expect(
      await resolvedConfigGuards({
        "src/p.ts": plugin("configResolved(config) { return config.plugins ?? [] }"),
        "src/App.vue": `<${block}>\nimport { plugin } from './p'\nplugin.configResolved({ root: '/' })\n</script>`,
      }),
    ).toEqual([]);
  },
);
