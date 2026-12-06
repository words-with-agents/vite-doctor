import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noDeadDefineGuard, noDeadResolvedConfigGuard } from "../../src/rules.ts";

const fixtureRoot = /^.*vite-doctor-fixture-[^/]+\//;

const config = (define = "{ __BASE__: JSON.stringify('/app/') }", extra = "") =>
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

test("VITE0034 reports a try/catch around a define constant of the app config", async () => {
  expect(
    await defineGuards({
      "vite.config.ts": config(),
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
  expect(await defineGuards({ "vite.config.ts": config(define), "src/base.ts": guard })).toEqual(
    [],
  );
});

test("VITE0034 passes a define of a literal string, number and boolean", async () => {
  const guards = ["'\"/app/\"'", "1", "true"].map((value) =>
    defineGuards({ "vite.config.ts": config(`{ __BASE__: ${value} }`), "src/base.ts": guard }),
  );
  for (const result of await Promise.all(guards)) expect(result).toEqual(["VITE0034 src/base.ts"]);
});

test.each([
  [
    "a library source file the config of another package builds",
    {
      "packages/lib/package.json": '{ "name": "lib", "exports": "./src/client.ts" }',
      "packages/lib/vite.config.ts": config(),
      "packages/lib/src/client.ts": guard,
    },
  ],
  [
    "a file another package imports",
    {
      "packages/app/vite.config.ts": config(),
      "packages/app/src/base.ts": guard,
      "packages/other/src/main.ts": "import { base } from '../../app/src/base.ts'\nbase()",
    },
  ],
  [
    "a file of a nested package",
    {
      "vite.config.ts": config(),
      "packages/inner/package.json": '{ "name": "inner" }',
      "packages/inner/src/base.ts": guard,
    },
  ],
  [
    "a file under a nearer Vite config",
    {
      "vite.config.ts": config(),
      "packages/inner/vite.config.ts": "export default {}",
      "packages/inner/src/base.ts": guard,
    },
  ],
  ["a test file", { "vite.config.ts": config(), "src/base.test.ts": guard }],
  [
    "a config with a root option",
    { "vite.config.ts": config(undefined, "root: 'web', "), "src/base.ts": guard },
  ],
  [
    "a config with environments",
    { "vite.config.ts": config(undefined, "environments: {}, "), "src/base.ts": guard },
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
