import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const built = existsSync(cli);

function diagnostics(app: string) {
  const root = fileURLToPath(new URL(`../../fixtures/apps/${app}`, import.meta.url));
  const run = spawnSync(
    process.execPath,
    [cli, root, "--format", "json", "--no-cache", "--strict"],
    {
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0" },
    },
  );
  if (run.error) throw run.error;
  const report = JSON.parse(run.stdout) as {
    diagnostics: Array<{ code: string; message: string }>;
  };
  return report.diagnostics.map(({ code, message }) => `${code} ${message.split(". ")[0]}`);
}

test.skipIf(!built)(
  "design-doc-tints: reports only what the design doc does not declare or prescribe",
  () => {
    expect(diagnostics("design-doc-tints")).toEqual([
      'DS0003 "text-[#0D102C]" hardcodes an off-token value',
      'DS0003 "shadow-[0_4px_12px_rgba(0,0,0,0.2)]" hardcodes an off-token value',
      'DS0012 The <style> block hardcodes the color rgba(255, 0, 0, 0.5) in "background"',
    ]);
  },
  60_000,
);
