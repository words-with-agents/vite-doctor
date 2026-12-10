import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));

test.skipIf(!existsSync(cli))(
  "hairline-widths: reports the off-scale border, not the hairlines",
  () => {
    const root = fileURLToPath(new URL("../../fixtures/apps/hairline-widths", import.meta.url));
    const run = spawnSync(process.execPath, [cli, root, "--format", "json", "--no-cache"], {
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0" },
    });
    if (run.error) throw run.error;
    const { diagnostics } = JSON.parse(run.stdout) as {
      diagnostics: Array<{ code: string; message: string }>;
    };
    expect(diagnostics.map(({ code, message }) => `${code} ${message.split(". ")[0]}`)).toEqual([
      'DS0003 "border-[3px]" hardcodes an off-token value',
    ]);
  },
  60_000,
);
