import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterEach, expect, expectTypeOf, test, vi } from "vite-plus/test";
import { applyDiagnosticPolicy } from "../../src/core/internal/diagnostic-policy.ts";
import { FINGERPRINT_SCHEME } from "../../src/core/diagnostic-constants.ts";
import {
  createResult,
  normalizeDiagnosticFromRuleCode,
} from "../../src/core/internal/diagnostics.ts";
import { createJsonReport } from "../../src/core/reports.ts";
import { main } from "../../src/cli.ts";
import type { DoctorRunOptions } from "../../src/core/config.ts";
import { runDoctor } from "../../src/core/index.ts";
import { viteDoctorVersion } from "../../src/version.ts";

const roots: string[] = [];

function fixture(contents?: string) {
  const root = mkdtempSync(join(tmpdir(), "doctor-baseline-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  const baseline = join(root, "baseline.json");
  if (contents !== undefined) writeFileSync(baseline, contents);
  const diagnostic = normalizeDiagnosticFromRuleCode({
    code: "DOC9999",
    ruleId: "test/baseline",
    severity: "warn",
    category: "correctness",
    why: "A known finding.",
    suggestion: "Correct the fixture.",
    file: join(root, "app.ts"),
  });
  diagnostic.fingerprint = "known-fingerprint";
  return {
    root,
    baseline,
    diagnostic,
    input: { root, config: {}, options: { baseline, newOnly: true }, diagnostics: [diagnostic] },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const unsupported = [
  ["unsupported version", '{"version":4,"diagnostics":[]}'],
  ["non-numeric fingerprint scheme", '{"version":3,"fingerprintScheme":"2","diagnostics":[]}'],
  ["string version", '{"version":"2","diagnostics":[]}'],
  ["unsupported report version", '{"version":"0.0.12","reportVersion":5,"diagnostics":[]}'],
  ["string report version", '{"version":"0.0.12","reportVersion":"4","diagnostics":[]}'],
  ["version 3 without a fingerprint scheme", '{"version":3,"diagnostics":[]}'],
  ["version 2 without a fingerprint scheme", '{"version":2,"diagnostics":[{"fingerprint":"x"}]}'],
  ["no version and other keys", '{"tool":"other","diagnostics":[{"fingerprint":"x"}]}'],
];

test.each(unsupported)(
  "rejects a baseline with %s, also when updating, without overwriting it",
  (_name, contents) => {
    const { baseline, input } = fixture(contents);
    expect(() => applyDiagnosticPolicy(input)).toThrow(
      expect.objectContaining({ code: "DOC0025" }),
    );
    expect(() =>
      applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } }),
    ).toThrow(expect.objectContaining({ code: "DOC0025" }));
    expect(readFileSync(baseline, "utf8")).toBe(contents);
  },
);

const entries = (entry: string) =>
  `{"version":3,"fingerprintScheme":${FINGERPRINT_SCHEME},"diagnostics":[${entry}]}`;

test.each([
  ["truncated JSON", '{"diagnostics":['],
  ["null document", "null"],
  ["scalar document", "42"],
  ["missing diagnostics", "{}"],
  ["non-array diagnostics", '{"diagnostics":{}}'],
  [
    "malformed report entry",
    `{"reportVersion":4,"fingerprintScheme":${FINGERPRINT_SCHEME},"diagnostics":[null]}`,
  ],
  ["null entry", entries("null")],
  ["numeric entry", entries("42")],
  ["boolean entry", entries("true")],
  ["array entry", entries("[]")],
  ["empty fingerprint", entries('{"fingerprint":""}')],
  ["missing fingerprint", entries('{"ruleId":"test/baseline"}')],
  ["non-string fingerprint", entries('{"fingerprint":42}')],
  ["fingerprint array with a null after a fingerprint", '["fp",null]'],
  ["fingerprint array with a null before a fingerprint", '[null,"fp"]'],
  ["fingerprint array with an empty fingerprint", '[""]'],
  ["version 1 baseline with a null entry", '{"version":1,"diagnostics":[null]}'],
  [
    "version 1 baseline with a non-array suppressedDiagnostics",
    '{"version":1,"diagnostics":[],"suppressedDiagnostics":{}}',
  ],
  [
    "version 1 baseline with a damaged suppressed entry",
    '{"version":1,"diagnostics":["fp"],"suppressedDiagnostics":[42]}',
  ],
  ["current baseline with a bare fingerprint and a null", entries('"fp",null')],
])("rejects an existing baseline with %s without overwriting it", (_name, contents) => {
  const { baseline, input } = fixture(contents);
  expect(() => applyDiagnosticPolicy(input)).toThrow(expect.objectContaining({ code: "DOC0025" }));
  expect(() =>
    applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } }),
  ).toThrow(expect.objectContaining({ code: "DOC0025" }));
  expect(readFileSync(baseline, "utf8")).toBe(contents);
});

test("a malformed entry cannot silently discard valid fingerprints", () => {
  const { baseline, diagnostic, input } = fixture();
  writeFileSync(
    baseline,
    entries(`{"fingerprint":${JSON.stringify(diagnostic.fingerprint)}},null`),
  );
  expect(() => applyDiagnosticPolicy(input)).toThrow(expect.objectContaining({ code: "DOC0025" }));
});

test("Doctor JSON reports remain usable as baselines and can be updated", () => {
  const { root, baseline, diagnostic, input } = fixture();
  const project = {
    root,
    framework: "vite" as const,
    ssr: false,
    isMonorepo: false,
    vueVersion: ">=3.5",
  };
  const report = createJsonReport(createResult(project, root, [diagnostic], [], {}));
  writeFileSync(baseline, report);
  const result = applyDiagnosticPolicy(input);
  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { fingerprint: diagnostic.fingerprint, suppressionReason: "baseline" },
  ]);
  expect(readFileSync(baseline, "utf8")).toBe(report);
  applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } });
  expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({
    version: 3,
    fingerprintScheme: FINGERPRINT_SCHEME,
  });
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([]);
});

test("Doctor JSON reports retain suppressed findings as baselines", () => {
  const { root, baseline, diagnostic, input } = fixture();
  const project = {
    root,
    framework: "vite" as const,
    ssr: false,
    isMonorepo: false,
    vueVersion: ">=3.5",
  };
  const report = createJsonReport(createResult(project, root, [], [diagnostic], {}));
  writeFileSync(baseline, report);

  const result = applyDiagnosticPolicy(input);

  expect(result.diagnostics).toEqual([]);
  expect(result.suppressedDiagnostics).toMatchObject([
    { fingerprint: diagnostic.fingerprint, suppressionReason: "baseline" },
  ]);
});

test("a missing baseline can still be initialized and used on the next run", () => {
  const { baseline, diagnostic, input } = fixture();
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([diagnostic]);
  applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } });
  expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({
    version: 3,
    fingerprintScheme: FINGERPRINT_SCHEME,
  });
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([]);
});

test("an empty current baseline keeps current findings", () => {
  const { input, diagnostic } = fixture(
    JSON.stringify({ version: 3, fingerprintScheme: FINGERPRINT_SCHEME, diagnostics: [] }),
  );
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([diagnostic]);
});

test("an unreadable baseline path reports its location", () => {
  const { baseline, input } = fixture();
  mkdirSync(baseline);
  expect(() => applyDiagnosticPolicy(input)).toThrow(expect.objectContaining({ code: "DOC0025" }));
  expect(() => applyDiagnosticPolicy(input)).toThrow(baseline);
});

test.each(["json", "agent", "sarif"])(
  "the %s CLI stops with an invocation failure for invalid baseline JSON",
  async (format) => {
    const { root, baseline } = fixture("{");
    let output = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
    const code = await main([
      root,
      "--framework",
      "vite",
      "--baseline",
      baseline,
      "--new-only",
      "--no-cache",
      "--format",
      format,
    ]);
    expect(code).toBe(2);
    const report = JSON.parse(output);
    if (format === "sarif") {
      expect(report.runs[0].invocations[0].executionSuccessful).toBe(false);
    } else {
      expect(report).toMatchObject({ status: "failed", error: { kind: "invocation" } });
    }
    expect(output).toContain("Invalid Doctor baseline");
    expect(output).toContain(baseline);
  },
);

const removedShapes: Array<[string, (fingerprint: string) => unknown]> = [
  ["a version 1 baseline", (fingerprint) => ({ version: 1, diagnostics: [{ fingerprint }] })],
  ["an unversioned baseline", (fingerprint) => ({ diagnostics: [{ fingerprint }] })],
  ["a fingerprint array", (fingerprint) => [fingerprint]],
  ["an array of fingerprint objects", (fingerprint) => [{ fingerprint }]],
  [
    "a baseline from another fingerprint scheme",
    (fingerprint) => ({
      version: 3,
      fingerprintScheme: FINGERPRINT_SCHEME - 1,
      doctorVersion: "0.0.12",
      diagnostics: [{ fingerprint }],
    }),
  ],
  [
    "a version 3 JSON report",
    (fingerprint) => ({
      version: "0.0.12",
      reportVersion: 3,
      fingerprintScheme: FINGERPRINT_SCHEME,
      diagnostics: [{ fingerprint }],
    }),
  ],
  [
    "a JSON report without a fingerprint scheme",
    (fingerprint) => ({ version: "0.0.12", reportVersion: 4, diagnostics: [{ fingerprint }] }),
  ],
];

test.each(removedShapes)("%s fails with DOC0025 and asks to regenerate", (_name, contents) => {
  const { baseline, diagnostic, input } = fixture();
  writeFileSync(baseline, JSON.stringify(contents(diagnostic.fingerprint!)));
  expect(() => applyDiagnosticPolicy(input)).toThrow(expect.objectContaining({ code: "DOC0025" }));
  expect(() => applyDiagnosticPolicy(input)).toThrow("--update-baseline");
});

test("baselines record the fingerprint scheme and Doctor version that wrote them", () => {
  const { baseline, input } = fixture();
  applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } });
  expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({
    version: 3,
    fingerprintScheme: FINGERPRINT_SCHEME,
    doctorVersion: viteDoctorVersion,
  });
});

test("updating a current baseline with bare fingerprint strings rewrites it", () => {
  const { baseline, diagnostic, input } = fixture();
  writeFileSync(baseline, entries(JSON.stringify(diagnostic.fingerprint)));
  expect(() => applyDiagnosticPolicy(input)).toThrow(expect.objectContaining({ code: "DOC0025" }));
  applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } });
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([]);
});

test.each(removedShapes)("updating %s rewrites it as the current one", (_name, contents) => {
  const { baseline, diagnostic, input } = fixture();
  writeFileSync(baseline, JSON.stringify(contents(diagnostic.fingerprint!)));
  applyDiagnosticPolicy({ ...input, options: { ...input.options, updateBaseline: true } });
  expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({
    version: 3,
    fingerprintScheme: FINGERPRINT_SCHEME,
  });
  expect(applyDiagnosticPolicy(input).diagnostics).toEqual([]);
});

test("--fix --update-baseline rewrites a version 1 baseline", async () => {
  const { root, baseline } = fixture(
    JSON.stringify({ version: 1, diagnostics: [{ fingerprint: "old-fingerprint" }] }),
  );
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const code = await main([
    root,
    "--framework",
    "vite",
    "--baseline",
    baseline,
    "--update-baseline",
    "--fix",
    "--no-cache",
    "--format",
    "json",
  ]);
  expect(code).not.toBe(2);
  expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({
    version: 3,
    fingerprintScheme: FINGERPRINT_SCHEME,
  });
});

test("callers cannot skip the baseline write of an update run", async () => {
  expectTypeOf<DoctorRunOptions>().not.toHaveProperty("deferBaselineWrite");
  const { root, baseline } = fixture();
  // A variable, not a literal, so the extra key passes the type check the way a JS caller's would.
  const outside = { root, cache: false, baseline, updateBaseline: true, deferBaselineWrite: true };
  await runDoctor(outside);
  expect(JSON.parse(readFileSync(baseline, "utf8"))).toMatchObject({ version: 3 });
});
