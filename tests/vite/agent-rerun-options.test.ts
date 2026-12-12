import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { main } from "../../src/cli.ts";
import { createAgentReport } from "../../src/core/reports.ts";
import { FINGERPRINT_SCHEME } from "../../src/core/diagnostic-constants.ts";
import { runViteDoctor } from "../../src/doctor.ts";

const roots: string[] = [];
const secretRule = "vite/env/no-client-secret-pattern";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "doctor-agent-replay-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/app.js"), "console.log(import.meta.env.VITE_API_SECRET);");
  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function capture(root: string, args: string[]) {
  let output = "";
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  try {
    return { code: await main(args, root), output };
  } finally {
    stdout.mockRestore();
  }
}

async function run(root: string, args: string[]) {
  const { code, output } = await capture(root, args);
  return { code, report: JSON.parse(output) };
}

/** A caller directory whose `client` package is the project, so commands and `project.cwd` differ. */
async function savedComparison(selection = ["--framework", "vite"]) {
  const caller = fixture();
  const root = join(caller, "client");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    '{"type":"module","devDependencies":{"vite":"^8.0.0"}}',
  );
  writeFileSync(join(root, "src/app.js"), "console.log(import.meta.env.VITE_API_SECRET);");
  writeFileSync(join(root, "src/other.js"), "console.log(import.meta.env.VITE_API_SECRET);");
  const args = ["client", ...selection, "--extends", "vite/strict", "--no-cache"];
  const saved = await run(caller, [...args, "--format", "json"]);
  return { caller, root, args, saved: JSON.stringify(saved.report) };
}

test.each([
  ["--rules", secretRule],
  ["--severity", "error"],
  ["--analyses", "graph"],
])("agent rerun preserves %s and reproduces the selected findings", async (flag, value) => {
  const root = fixture();
  const original = await run(root, [
    ".",
    "--framework",
    "vite",
    "--extends",
    "vite/strict",
    "--format",
    "agent",
    flag,
    value,
  ]);
  const replay = await run(original.report.project.cwd, original.report.commandArgs.rerun.slice(1));
  expect(replay.code).toBe(original.code);
  expect(replay.report.groups).toEqual(original.report.groups);
  expect(replay.report.summary).toEqual(original.report.summary);
  expect(original.report.commandArgs.rerun).toEqual(expect.arrayContaining([flag, value]));
});

test.each([
  [[], undefined],
  [["--cache"], "--cache"],
  [["--no-cache"], "--no-cache"],
])("agent rerun repeats only an explicit cache policy for %j", async (flags, expected) => {
  const root = fixture();
  const { report } = await run(root, [".", "--framework", "vite", "--format", "agent", ...flags]);
  const cacheFlags = report.commandArgs.rerun.filter((arg: string) =>
    ["--cache", "--no-cache"].includes(arg),
  );
  expect(cacheFlags).toEqual(expected ? [expected] : []);
  expect(existsSync(join(root, ".vite-doctor/cache"))).toBe(flags[0] !== "--no-cache");
});

test("agent rerun retains baseline suppression and a literal baseline path", async () => {
  const root = fixture();
  const initial = await run(root, [
    ".",
    "--framework",
    "vite",
    "--extends",
    "vite/strict",
    "--format",
    "agent",
    "--full",
  ]);
  const fingerprints = initial.report.groups.flatMap((group: any) =>
    group.diagnostics.map((d: any) => ({ fingerprint: d.fingerprint })),
  );
  expect(fingerprints.length).toBeGreaterThan(0);
  const baseline = "baseline $VALUE's.json";
  writeFileSync(
    join(root, baseline),
    JSON.stringify({
      version: 3,
      fingerprintScheme: FINGERPRINT_SCHEME,
      diagnostics: fingerprints,
    }),
  );
  const original = await run(root, [
    ".",
    "--framework",
    "vite",
    "--extends",
    "vite/strict",
    "--format",
    "agent",
    "--baseline",
    baseline,
    "--new-only",
  ]);
  expect(original.code).toBe(0);
  expect(original.report.groups).toEqual([]);
  const replay = await run(root, original.report.commandArgs.rerun.slice(1));
  expect(replay.code).toBe(0);
  expect(replay.report.groups).toEqual([]);
});

test("agent rerun and focused verification retain explicitly trusted config and failure policy", async () => {
  const root = fixture();
  const config = "policy $VALUE's.mjs";
  writeFileSync(
    join(root, config),
    `export default { rules: { ${JSON.stringify(secretRule)}: "warn" } };`,
  );
  const original = await run(root, [
    ".",
    "--framework",
    "vite",
    "--format",
    "agent",
    "--config",
    config,
    "--rules",
    secretRule,
    "--max-warnings",
    "0",
    "--no-cache",
    "--profile",
  ]);
  expect(original.code).toBe(1);
  expect(original.report.summary.warn).toBe(1);
  for (const command of ["rerun", "verify"]) {
    const args = original.report.commandArgs[command].map((arg: string) =>
      arg === "<rule>" ? secretRule : arg,
    );
    const replay = await run(root, args.slice(1));
    expect(replay.code).toBe(original.code);
    expect(replay.report.groups).toEqual(original.report.groups);
    expect(args).toEqual(
      expect.arrayContaining([
        "--config",
        config,
        "--max-warnings",
        "0",
        "--no-cache",
        "--profile",
      ]),
    );
  }
  expect(existsSync(join(root, ".vite-doctor/cache"))).toBe(false);
});

test("generated verification commands never discover executable configuration", async () => {
  const root = fixture();
  writeFileSync(join(root, "doctor.config.mjs"), 'throw new Error("Untrusted config executed");');
  const original = await run(root, [
    ".",
    "--framework",
    "vite",
    "--extends",
    "vite/strict",
    "--format",
    "agent",
  ]);
  expect(original.code).toBe(1);
  expect(original.report.commandArgs.rerun).not.toContain("--config");
  const replay = await run(root, original.report.commandArgs.rerun.slice(1));
  expect(replay.report.groups).toEqual(original.report.groups);
});

test("report context preserves explicit cache policy while verification omits mutations", async () => {
  const root = fixture();
  const result = await runViteDoctor({ root, framework: "vite", cache: false });
  const report = JSON.parse(
    createAgentReport(result, {
      runOptions: {
        rules: secretRule,
        cache: true,
        fix: true,
        unsafeFix: true,
        updateBaseline: true,
      },
    }),
  );
  expect(report.commandArgs.rerun).toEqual(
    expect.arrayContaining(["--cache", "--rules", secretRule]),
  );
  expect(report.commandArgs.verify).toEqual(
    expect.arrayContaining(["--cache", "--rules", "<rule>"]),
  );
  for (const command of ["rerun", "verify"]) {
    for (const flag of ["--fix", "--unsafe-fix", "--update-baseline"])
      expect(report.commandArgs[command]).not.toContain(flag);
  }
});

test("rerun and full replays keep --compare from project.cwd; focused commands drop it", async () => {
  const { caller, root, args, saved } = await savedComparison();
  const file = "last run's report.json";
  writeFileSync(join(caller, file), saved);
  const original = await run(caller, [...args, "--format", "agent", "--compare", file]);
  expect(original.report.comparison.rows.length).toBeGreaterThan(0);
  const { commandArgs, commands } = original.report;
  for (const command of ["rerun", "full"]) {
    expect(commandArgs[command]).toEqual(expect.arrayContaining(["--compare", `../${file}`]));
    const replay = await run(original.report.project.cwd, commandArgs[command].slice(1));
    expect(replay.report.comparison.rows).toEqual(original.report.comparison.rows);
    expect(replay.report.comparison.warnings).toEqual(original.report.comparison.warnings);
  }
  expect(commands.full).toContain(`--compare '../last run'\\''s report.json'`);
  for (const command of ["more", "verify", "explain"])
    expect(commandArgs[command]).not.toContain("--compare");
  const ordinary = await run(root, [".", "--framework", "vite", "--format", "agent"]);
  expect(ordinary.report.commandArgs.full).not.toContain("--compare");
});

test.each([
  { name: "automatic framework selection", selection: [], file: "before.json" },
  {
    name: "affected file scope",
    selection: ["--framework", "vite", "--files", "src/app.js"],
    file: "before.json",
  },
  { name: "numeric report filename", selection: ["--framework", "vite"], file: "123" },
])("comparison replays preserve $name", async ({ selection, file }) => {
  const { caller, root, args, saved } = await savedComparison(selection);
  writeFileSync(join(root, file), saved);
  const original = await run(caller, [...args, "--format", "agent", "--compare", `client/${file}`]);
  expect(original.report.comparison.rows.length).toBeGreaterThan(0);
  for (const command of ["rerun", "full"]) {
    const replay = await capture(
      original.report.project.cwd,
      original.report.commandArgs[command].slice(1),
    );
    expect(replay.code).toBe(original.code);
    const report = JSON.parse(replay.output);
    expect(report.scope).toEqual(original.report.scope);
    expect(report.comparison?.rows).toEqual(original.report.comparison.rows);
  }
});

test("text Everything command keeps --compare relative to the caller", async () => {
  const { caller, args, saved } = await savedComparison(["--files", "src/app.js"]);
  mkdirSync(join(caller, "saved reports"));
  writeFileSync(join(caller, "saved reports/before.json"), saved);
  const { output } = await capture(caller, [
    ...args,
    "--format",
    "text",
    "--compare",
    "saved reports/before.json",
    "--max-chars",
    "200",
  ]);
  const everything = output.split("\n").find((line) => line.startsWith("Everything: "));
  expect(everything).toContain("--framework auto --files src/app.js");
  expect(everything).toContain("--compare 'saved reports/before.json' --full");
  expect(output).toMatch(/^One group: (?!.*--compare)/m);
});
