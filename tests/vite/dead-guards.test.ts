import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../src/doctor.ts";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noDeadResolvedConfigGuard } from "../../src/rules.ts";

const fixtureRoot = /^.*vite-doctor-fixture-[^/]+\//;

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

test("VITE0035 follows hand-written hook calls through cached runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "vite-doctor-dead-guards-"));
  const write = (file: string, text: string) => writeFileSync(join(root, file), text);
  const scan = async () => {
    const { diagnostics } = await runViteDoctor({
      root,
      framework: "vite",
      extends: ["strict"],
      rules: noDeadResolvedConfigGuard.meta.id,
      cache: true,
    });
    return diagnostics.map(({ code, file }) => `${code} ${relative(root, file)}`);
  };
  const call = "plugin.configResolved({ root: '/' })\n";
  const reported = ["VITE0035 src/m.ts"];
  try {
    mkdirSync(join(root, "src"));
    write("package.json", JSON.stringify({ type: "module", dependencies: { vite: "^8.0.0" } }));
    write("src/a.ts", call);
    write("src/m.ts", plugin("configResolved(config) { return config.plugins ?? [] }"));
    write("src/z.ts", call);
    expect(await scan()).toEqual([]);
    expect(await scan()).toEqual([]);
    write("src/a.ts", "export {}\n");
    expect(await scan()).toEqual([]);
    write("src/z.ts", "export {}\n");
    expect(await scan()).toEqual(reported);
    expect(await scan()).toEqual(reported);
    write("src/z.ts", call);
    expect(await scan()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
