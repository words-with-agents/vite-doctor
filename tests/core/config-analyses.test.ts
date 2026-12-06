import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../src/doctor.ts";
import { main } from "../../src/cli.ts";

const roots: string[] = [];
const secretDefine = "vite/define/no-secret-define";
const files = {
  "package.json": JSON.stringify({ dependencies: { vite: "^7.0.0" } }),
  "vite.config.ts": `import { defineConfig } from "vite";\nexport default defineConfig({ define: { SECRET_KEY: JSON.stringify("secret") } });\n`,
  "src/main.ts": 'export {}; console.log("main")',
  "src/unused.ts": 'console.log("unused")',
};

function fixture(extra: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "doctor-config-analyses-"));
  roots.push(root);
  for (const [file, contents] of Object.entries({ ...files, ...extra })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), contents);
  }
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ruleIds = (result: { diagnostics: Array<{ ruleId: string }> }) =>
  result.diagnostics.map((item) => item.ruleId);

test("config analyses add the analysis and keep the file Rules", async () => {
  const root = fixture();
  const config = { rules: { [secretDefine]: "error" as const } };

  const without = ruleIds(await runViteDoctor({ root, cache: false, config }));
  expect(without).toContain(secretDefine);
  expect(without).not.toContain("workspace/dead-code/unused-file");

  const configured = ruleIds(
    await runViteDoctor({ root, cache: false, config: { ...config, analyses: ["dead-code"] } }),
  );
  expect(configured).toContain(secretDefine);
  expect(configured).toContain("workspace/dead-code/unused-file");
});

test("the --analyses flag keeps its meaning and replaces the config analyses", async () => {
  const root = fixture();
  const config = { rules: { [secretDefine]: "error" as const }, analyses: ["dead-code" as const] };

  const flagged = ruleIds(await runViteDoctor({ root, cache: false, config, analyses: "health" }));
  expect(flagged).not.toContain(secretDefine);
  expect(flagged).not.toContain("workspace/dead-code/unused-file");
});

test("doctor.config.json selects analyses for the CLI", async () => {
  const root = fixture({ "doctor.config.json": JSON.stringify({ analyses: ["dead-code"] }) });
  let output = "";
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => ((output += chunk), true)) as typeof write;
  try {
    await main([root, "--no-cache", "--format", "json"]);
  } finally {
    process.stdout.write = write;
  }
  const report = JSON.parse(output) as { diagnostics: Array<{ code: string }> };
  expect(report.diagnostics.map((item) => item.code)).toContain("DOC0007");
});

test.each([["dead-code"], ["unknown"], [["dead-code", "nope"]]])(
  "rejects the config analyses %j",
  async (analyses) => {
    const root = fixture();
    await expect(
      runViteDoctor({ root, cache: false, config: { analyses: analyses as never } }),
    ).rejects.toThrow(/Invalid Doctor config at analyses/);
  },
);
