import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { main } from "../../src/cli.ts";
import * as doctor from "../../src/doctor.ts";

const roots: string[] = [];

function fixture(config?: string) {
  const root = mkdtempSync(join(tmpdir(), "doctor-cli-codes-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), "{}");
  if (config) writeFileSync(join(root, "doctor.config.json"), config);
  return root;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function report(root: string, format: string, args: string[] = []) {
  return failedReport(root, [
    ".",
    "--framework",
    "vite",
    "--no-cache",
    "--format",
    format,
    ...args,
  ]);
}

async function failedReport(root: string, args: string[]) {
  let output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  const code = await main(args, root);
  expect(code).toBe(2);
  return JSON.parse(output);
}

test.each(["example/missing-rule", "vite/env/*,example/*"])(
  "rejects an unmatched --rules selector in %s",
  async (selector) => {
    expect(await report(fixture(), "json", ["--rules", selector])).toMatchObject({
      error: { kind: "invocation", message: expect.stringContaining("Unknown Rule selector") },
    });
  },
);

test.each([
  { rules: { "example/missing-rule": "error" } },
  { overrides: [{ files: ["**/*.ts"], rules: { "example/missing-rule": ["warn", {}] } }] },
])("rejects enabled config for an unknown Rule: %j", async (config) => {
  expect(await report(fixture(JSON.stringify(config)), "json")).toMatchObject({
    error: { kind: "config", code: "DOC0020", message: expect.stringContaining("Unknown Rule") },
  });
});

test.each(["json", "agent"])(
  "%s reports a crash inside Doctor as a bug, not as a usage mistake",
  async (format) => {
    vi.spyOn(doctor, "runViteDoctor").mockRejectedValue(
      new RangeError("Maximum call stack size exceeded"),
    );
    const output = await report(fixture(), format);
    expect(output).toMatchObject({
      status: "failed",
      error: { kind: "internal", message: "Maximum call stack size exceeded" },
      next: { action: "report-bug", guide: expect.stringContaining("/issues") },
    });
    expect(JSON.stringify(output)).not.toContain("--help");
  },
);

test("accepts a registered Rule that is inactive for the current framework", async () => {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const rule = "nuxt/config/no-ignored-compatibility-config";
  const root = fixture(
    JSON.stringify({ rules: { [rule]: "error", "example/missing-rule": "off" } }),
  );
  expect(await main([".", "--framework", "vite", "--rules", rule, "--format", "json"], root)).toBe(
    0,
  );
});

for (const format of ["json", "agent", "sarif"]) {
  test(`${format} retains a Diagnostic Code for an invalid invocation`, async () => {
    const output = await report(fixture(), format, ["--extends", "missing/recommended"]);
    if (format === "sarif") {
      expect(output.runs[0].invocations[0].toolExecutionNotifications[0]).toMatchObject({
        properties: { diagnosticCode: "DOC0017" },
      });
    } else {
      expect(output).toMatchObject({
        status: "failed",
        error: { kind: "invocation", code: "DOC0017" },
      });
    }
  });

  test.each([
    ['{"rules":{"vite/test":["invalid-severity",{}]}}', "DOC0019"],
    ['{"rules":{"vite/test":"invalid-severity"}}', "DOC0020"],
  ])(`${format} retains %s through config error wrapping`, async (config, code) => {
    const root = fixture(config);
    const output = await report(root, format);
    if (format === "sarif") {
      expect(output.runs[0].invocations[0].toolExecutionNotifications[0]).toMatchObject({
        properties: { diagnosticCode: code },
      });
    } else {
      expect(output).toMatchObject({
        status: "failed",
        error: { kind: "config", code, file: join(root, "doctor.config.json") },
        next: { action: "fix-config" },
      });
    }
  });

  test(`${format} does not invent a code for an ordinary JSON syntax failure`, async () => {
    const output = await report(fixture("{"), format);
    if (format === "sarif") {
      expect(
        output.runs[0].invocations[0].toolExecutionNotifications[0].properties,
      ).toBeUndefined();
    } else {
      expect(output.error).not.toHaveProperty("code");
      expect(output.error.kind).toBe("config");
    }
  });
}

test("human invocation errors retain their Diagnostic Code", async () => {
  const error = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const code = await main([
    fixture(),
    "--framework",
    "vite",
    "--extends",
    "missing/recommended",
    "--format",
    "text",
  ]);
  expect(code).toBe(2);
  expect(error).toHaveBeenCalledWith(expect.stringContaining("DOC0017"));
});
