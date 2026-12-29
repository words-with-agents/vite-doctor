import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { allDiagnostics, runDoctor } from "../../src/core/index.ts";
import type { DoctorRunOptions } from "../../src/core/config.ts";
import { createRule } from "../../src/extension.ts";
import { fixtureExtension } from "./fixture-extension.ts";

const roots: string[] = [];

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});
vi.mock("pathe", async (importOriginal) => {
  const pathe = await importOriginal<typeof import("pathe")>();
  return { ...pathe, relative: vi.fn(pathe.relative) };
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const rule = createRule({
  meta: {
    id: "test/bad-file",
    title: "Bad file",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create: (ctx) => ({
    Program() {
      if (!ctx.file.path.includes("bad")) return;
      ctx.report(allDiagnostics.DOC9999({ why: "Bad file.", fix: "Remove it." }), {
        ruleId: "test/bad-file",
        severity: "warn",
        category: "correctness",
        file: ctx.file.path,
      });
    },
  }),
});

async function runWithResolvedEntries(packages: number) {
  const root = mkdtempSync(join(tmpdir(), "doctor-baseline-scaling-"));
  roots.push(root);
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  put("package.json", JSON.stringify({ type: "module", workspaces: ["packages/*"] }));
  const names = Array.from({ length: packages }, (_, index) => `packages/p${index}`);
  for (const name of names) {
    put(`${name}/package.json`, JSON.stringify({ name: name.replace("/", "-"), type: "module" }));
    put(`${name}/src/bad.ts`, "export const value = true;\n");
    put(`${name}/src/bad-gone.ts`, "export const value = true;\n");
  }
  const run = (options: Partial<DoctorRunOptions>) =>
    runDoctor({
      root,
      framework: "vite",
      cache: false,
      extensions: [fixtureExtension("test/bad", rule)],
      baseline: "baseline.json",
      baselinePerPackage: true,
      ...options,
    });
  await run({ updateBaseline: true });
  for (const name of names) rmSync(join(root, name, "src/bad-gone.ts"));

  vi.mocked(readFileSync).mockClear();
  vi.mocked(relative).mockClear();
  const result = await run({ newOnly: true });
  const baseline = join(root, "packages/p0/baseline.json");
  const source = join(root, "packages/p0/src/bad.ts");
  return {
    result,
    baselineReads: vi.mocked(readFileSync).mock.calls.filter(([file]) => file === baseline).length,
    sourcePathLookups: vi.mocked(relative).mock.calls.filter(([, file]) => file === source).length,
  };
}

test("more package baselines do not repeat the work for each package", async () => {
  const few = await runWithResolvedEntries(2);
  const many = await runWithResolvedEntries(8);

  expect(many.result.diagnostics.map(({ code, file }) => [code, relative(roots[1], file)])).toEqual(
    Array.from({ length: 8 }, (_, index) => ["DOC0039", `packages/p${index}/baseline.json`]),
  );
  expect(many.result.summary.baseline).toEqual({ recorded: 16, resolved: 8, added: 0 });
  expect(few.baselineReads).toBeGreaterThan(0);
  expect(few.sourcePathLookups).toBeGreaterThan(0);
  expect(many.baselineReads).toBe(few.baselineReads);
  expect(many.sourcePathLookups).toBe(few.sourcePathLookups);
});
