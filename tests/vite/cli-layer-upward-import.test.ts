import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "pathe";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(
  new URL("../fixtures/apps/nuxt-layer-upward-import", import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), "vite-doctor-layer-upward-import-"));

beforeAll(() => {
  if (!existsSync(cli)) throw new Error("Build Doctor first: these tests run dist/cli.mjs.");
  cpSync(fixture, root, { recursive: true });
  symlinkSync(
    fileURLToPath(new URL("../../node_modules", import.meta.url)),
    join(root, "node_modules"),
    "junction",
  );
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("reports the base layer's import of app code and not its own or downward imports", () => {
  const run = spawnSync(
    process.execPath,
    [
      cli,
      ".",
      "--format",
      "json",
      "--extends",
      "auto,nuxt/strict",
      "--rules",
      "nuxt/layers/no-upward-import",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0", NO_COLOR: "1" },
    },
  );
  const { diagnostics } = JSON.parse(run.stdout) as {
    diagnostics: Array<{ code: string; location: { path: string; line: number } }>;
  };
  expect(
    diagnostics.map(({ code, location }) => ({ code, file: location.path, line: location.line })),
  ).toEqual([{ code: "NUXT0113", file: "layers/base/app/components/Banner.vue", line: 2 }]);
}, 60_000);
