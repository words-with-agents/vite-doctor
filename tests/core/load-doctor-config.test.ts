import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import { loadCliConfig } from "../../src/cli-config.ts";
import { loadDoctorConfig } from "../../src/core/config.ts";

const roots: string[] = [];

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "doctor-load-config-"));
  roots.push(root);
  for (const [file, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), contents);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.each([
  ["doctor.config.json", '{"extends":["test/strict"]}'],
  ["doctor.config.ts", 'export default { extends: ["test/strict"] as string[] };'],
  ["doctor.config.mjs", 'export default { extends: ["test/strict"] };'],
  ["doctor.config.cjs", 'module.exports = { extends: ["test/strict"] };'],
  ["doctor.config.mts", 'export default { extends: ["test/strict"] };'],
  ["doctor.config.cts", 'module.exports = { extends: ["test/strict"] };'],
  [
    "doctor.config.ts",
    'export default (): { extends: string[] } => ({ extends: ["test/strict"] });',
  ],
  [".config/doctor.config.mjs", 'export default { extends: ["test/strict"] };'],
])("discovers %s by default", async (file, source) => {
  const root = fixture({ [file]: source });
  expect((await loadDoctorConfig({ cwd: root })).extends).toEqual(["test/strict"]);
});

test.each([
  ["yaml", "extends: auto"],
  ["yml", "extends: auto"],
  ["jsonc", '{ /* comment */ "extends": "auto" }'],
  ["json5", "{ extends: 'auto' }"],
  ["toml", 'extends = "auto"'],
])("loads .%s with and without its extension", async (ext, source) => {
  const cwd = fixture({ [`custom.${ext}`]: source });
  for (const configFile of [`custom.${ext}`, "custom"]) {
    expect(await loadDoctorConfig({ cwd, configFile })).toEqual({ extends: "auto" });
  }
});

test.each(["null", "[]", '"x"'])(
  "rejects %s with or without --config and reloads a corrected file",
  async (source) => {
    const name = "doctor.config.json";
    const root = fixture({
      [name]: source,
      "doctor.config.mjs": 'throw new Error("unexpected executable config");',
    });
    const file = join(root, name);
    for (const config of [undefined, name]) {
      await expect(loadCliConfig(root, config)).rejects.toMatchObject({
        file,
        message: expect.stringContaining("must contain a JSON object"),
      });
    }
    writeFileSync(file, "{}");
    for (const config of [undefined, name]) {
      expect(await loadCliConfig(root, config)).toEqual({});
    }
  },
);

test.each(["jsonc", "json5", "yaml", "yml"])("rejects a list in a .%s config", async (ext) => {
  const configFile = `custom.${ext}`;
  const cwd = fixture({ [configFile]: "[]" });
  await expect(loadDoctorConfig({ cwd, configFile })).rejects.toThrow("must contain an object");
});

test("plain Node CLI strips TypeScript types in explicit configs", () => {
  const cwd = fixture({
    "package.json": '{"type":"module"}',
    "doctor.config.ts":
      'const extend: string = "auto"; export default { extends: extend as "auto" }',
  });
  const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));
  const output = execFileSync(
    process.execPath,
    [cli, ".", "--no-cache", "--config", "doctor.config.ts", "--format", "json"],
    { cwd, encoding: "utf8" },
  );
  expect(JSON.parse(output).status).toBe("clean");
});

test("prefers .ts over .json when both exist", async () => {
  const root = fixture({
    "doctor.config.ts": 'export default { extends: "auto" };',
    "doctor.config.json": '{"extends":[]}',
  });
  expect((await loadDoctorConfig({ cwd: root })).extends).toBe("auto");
});

test("returns the defaults when no default config exists", async () => {
  const root = fixture({});
  expect(await loadDoctorConfig({ cwd: root, defaults: { extends: "auto" } })).toEqual({
    extends: "auto",
  });
  expect(await loadDoctorConfig({ cwd: root })).toEqual({});
});

test("loads an explicit config with or without its extension, relative or absolute", async () => {
  const root = fixture({ "custom/my.config.mjs": "export default { extends: [] };" });
  const expected = { extends: [] };
  expect(await loadDoctorConfig({ cwd: root, configFile: "custom/my.config.mjs" })).toEqual(
    expected,
  );
  expect(await loadDoctorConfig({ cwd: root, configFile: "custom/my.config" })).toEqual(expected);
  expect(await loadDoctorConfig({ cwd: root, configFile: join(root, "custom/my.config") })).toEqual(
    expected,
  );
});

test("throws when an explicit config file does not exist", async () => {
  const root = fixture({ "doctor.config.json": "{}" });
  await expect(loadDoctorConfig({ cwd: root, configFile: "missing.config.ts" })).rejects.toThrow(
    /Required config .*missing\.config\.ts.* cannot be resolved/,
  );
});

test("merges defaults under the loaded config and keeps loaded analyses whole", async () => {
  const root = fixture({
    "doctor.config.mjs": 'export default { cache: { dir: "loaded" }, analyses: ["a"] };',
  });
  const config = await loadDoctorConfig({
    cwd: root,
    defaults: { cache: { dir: "default", enabled: true }, analyses: ["b", "c"] } as never,
  });
  expect(config).toEqual({ cache: { dir: "loaded", enabled: true }, analyses: ["a"] });
});

test("reloads a config file changed between calls", async () => {
  const root = fixture({ "doctor.config.mjs": "export default { extends: [] };" });
  expect((await loadDoctorConfig({ cwd: root })).extends).toEqual([]);
  writeFileSync(join(root, "doctor.config.mjs"), 'export default { extends: "auto" };');
  expect((await loadDoctorConfig({ cwd: root })).extends).toBe("auto");
});

test.each(["cts", "ts"])("plain Node reloads CommonJS .%s configs", (ext) => {
  const file = `doctor.config.${ext}`;
  const cwd = fixture({
    "package.json": '{"type":"commonjs"}',
    [file]: "module.exports = { extends: [] };",
  });
  const loader = new URL("../../dist/config.mjs", import.meta.url);
  const script = `
    import { writeFileSync } from "node:fs";
    import { loadDoctorConfig } from "${loader.href}";
    const load = async () => (await loadDoctorConfig({ cwd: process.cwd() })).extends;
    const before = await load();
    writeFileSync("${file}", 'module.exports = { extends: "auto" };');
    console.log(JSON.stringify([before, await load()]));
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd,
    encoding: "utf8",
  });
  expect(JSON.parse(output)).toEqual([[], "auto"]);
});

test("calls a config function", async () => {
  const root = fixture({ "doctor.config.mjs": 'export default () => ({ extends: "auto" });' });
  expect((await loadDoctorConfig({ cwd: root })).extends).toBe("auto");
});
