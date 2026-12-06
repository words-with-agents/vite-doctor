import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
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
  vi.restoreAllMocks();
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
  const { reports, run } = captureReports(root);
  await run();
  expect(reports).toEqual([deadCodeReport]);
});

test.each([["dead-code"], ["unknown"], [["dead-code", "nope"]], [Array(1)]])(
  "rejects the config analyses %j",
  async (analyses) => {
    const root = fixture();
    await expect(
      runViteDoctor({ root, cache: false, config: { analyses: analyses as never } }),
    ).rejects.toThrow(/Invalid Doctor config at analyses/);
  },
);

test.each([[], ["--config", "doctor.config.json"]])(
  "rejects null analyses in JSON config with args %j",
  async (...args) => {
    const root = fixture({ "doctor.config.json": '{"analyses":null}' });
    const { reports, run } = captureReports(root);
    expect(await run(...args)).toBe(2);
    expect(reports).toEqual([
      expect.objectContaining({
        error: expect.objectContaining({ code: "DOC0035" }),
        next: { action: "fix-config", file: join(root, "doctor.config.json") },
      }),
    ]);
  },
);

test("attributes invalid inherited analyses to the Nuxt module settings", async () => {
  const root = fixture({
    "package.json": JSON.stringify({ dependencies: { nuxt: "^4.0.0" } }),
    "nuxt.config.ts": "export default {}",
    ".nuxt/doctor.manifest.json": JSON.stringify({ doctorConfig: { analyses: ["typo"] } }),
    "doctor.config.json": "{}",
  });
  const { reports, run } = captureReports(root);
  expect(await run()).toBe(2);
  expect(reports).toEqual([
    expect.objectContaining({
      error: expect.objectContaining({
        code: "DOC0035",
        message: expect.stringMatching(
          /doctor\.manifest\.json.*Nuxt module settings.*nuxt prepare/s,
        ),
      }),
      next: { action: "fix-config", file: join(root, "nuxt.config.ts") },
    }),
  ]);
});

test.each([[], ["--config", "doctor.config.json"]])(
  "watch recovers from invalid analyses with args %j",
  async (...args) => {
    const root = fixture({ "doctor.config.json": '{"analyses":["typo"]}' });
    const configFile = join(root, "doctor.config.json");
    let edit: NodeJS.Immediate | undefined;
    const { reports, run } = captureReports(root, (reportCount) => {
      if (reportCount === 1)
        edit = setImmediate(() => writeFileSync(configFile, '{"analyses":["dead-code"]}'));
      else process.emit("SIGINT");
    });
    const timeout = setTimeout(() => process.emit("SIGINT"), 10_000);
    try {
      await run("--watch", ...args);
      expect(reports).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({ code: "DOC0035" }),
          next: { action: "fix-config", file: configFile },
        }),
        deadCodeReport,
      ]);
    } finally {
      clearTimeout(timeout);
      clearImmediate(edit);
    }
  },
);

const deadCodeReport = expect.objectContaining({
  diagnostics: expect.arrayContaining([expect.objectContaining({ code: "DOC0007" })]),
});

function captureReports(root: string, onReport?: (reportCount: number) => void) {
  const reports: unknown[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    reports.push(JSON.parse(String(chunk)));
    onReport?.(reports.length);
    return true;
  });
  return {
    reports,
    run: (...args: string[]) => main([".", "--no-cache", "--format", "json", ...args], root),
  };
}
