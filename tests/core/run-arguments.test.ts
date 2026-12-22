import { expect, test } from "vite-plus/test";
import { createResult } from "../../src/core/internal/diagnostics.ts";
import type { DoctorRunOptions } from "../../src/core/config.ts";
import { agentFramework, runArguments } from "../../src/core/reports/commands.ts";

function result() {
  const project = {
    root: "/project",
    framework: "nuxt" as const,
    ssr: true,
    vueVersion: ">=3.5",
    isMonorepo: false,
  };
  return createResult(project, project.root, [], [], {});
}

const args = (runOptions: DoctorRunOptions, run = result()) =>
  runArguments(run, { runOptions }, {});

test("a rerun asks for inferred presets again instead of pinning the resolved ones", () => {
  const run = result();
  run.extends = ["nuxt/recommended"];
  expect(args({}, run)).toEqual([
    "vite-doctor",
    ".",
    "--framework",
    "nuxt",
    "--extends",
    "nuxt/recommended",
  ]);
  expect(args({ extends: "auto" }, run)).toEqual([
    "vite-doctor",
    ".",
    "--framework",
    "nuxt",
    "--extends",
    "auto",
  ]);
  run.extends = "strict";
  expect(args({ extends: "auto" }, run).slice(4)).toEqual(["--strict"]);
});

test("a rerun repeats host extensions and the cache choice", () => {
  expect(args({}).slice(4)).toEqual([]);
  expect(args({ hostExtensions: true, cache: true }).slice(4)).toEqual([
    "--host-extensions",
    "--cache",
  ]);
  expect(args({ hostExtensions: false, cache: false }).slice(4)).toEqual(["--no-cache"]);
});

test("a rerun repeats a per-package baseline only together with its baseline", () => {
  expect(args({ baseline: "doctor-baseline.json", baselinePerPackage: true }).slice(4)).toEqual([
    "--baseline",
    "doctor-baseline.json",
    "--baseline-per-package",
  ]);
  expect(args({ baseline: "doctor-baseline.json" }).slice(4)).toEqual([
    "--baseline",
    "doctor-baseline.json",
  ]);
  expect(args({ baselinePerPackage: true }).slice(4)).toEqual([]);
});

test("a changed run without a base reruns with --changed", () => {
  const run = result();
  run.scope = { mode: "changed", files: 2 };
  expect(args({}, run).slice(4)).toEqual(["--changed"]);
  run.scope = { mode: "changed", files: 2, base: "main" };
  expect(args({}, run).slice(4)).toEqual(["--since", "main"]);
});

test("a workspace run keeps framework auto unless the caller named one", () => {
  const run = result();
  const context = (framework?: DoctorRunOptions["framework"]) => ({ runOptions: { framework } });
  expect(agentFramework(run, context())).toBe("nuxt");
  expect(agentFramework(run, context("auto"))).toBe("nuxt");
  run.workspacePackages = [{ name: "a" }, { name: "b" }] as typeof run.workspacePackages;
  expect(agentFramework(run, context("auto"))).toBe("auto");
  expect(agentFramework(run, context("vue"))).toBe("vue");
  expect(runArguments(run, context(), {}).slice(0, 4)).toEqual([
    "vite-doctor",
    ".",
    "--framework",
    "auto",
  ]);
  run.workspacePackages = [{ name: "a" }] as typeof run.workspacePackages;
  expect(agentFramework(run, context())).toBe("nuxt");
});

function compared(against: string) {
  const run = result();
  run.comparison = {
    against,
    rows: [],
    warnings: { value: 0, previous: null, threshold: null },
  };
  return run;
}

test("a compared rerun repeats its file list, and keeps an empty one empty", () => {
  const run = compared("before.json");
  expect(args({ affectedFiles: ["src/a.ts", "src/b.ts"] }, run).slice(4)).toEqual([
    "--files",
    "src/a.ts,src/b.ts",
    "--compare",
    "before.json",
  ]);
  expect(args({ affectedFiles: [] }, run).slice(4)).toEqual([
    "--files",
    ",",
    "--compare",
    "before.json",
  ]);
  expect(args({ affectedFiles: ["src/a.ts"] }).slice(4)).toEqual([]);
});

test("a compared rerun repeats the framework the caller asked for, not the resolved one", () => {
  const run = compared("before.json");
  expect(args({}, run).slice(0, 4)).toEqual(["vite-doctor", ".", "--framework", "auto"]);
  expect(args({ framework: "vue" }, run).slice(0, 4)).toEqual([
    "vite-doctor",
    ".",
    "--framework",
    "vue",
  ]);
  expect(args({}).slice(0, 4)).toEqual(["vite-doctor", ".", "--framework", "nuxt"]);
});

test("a path that reads as a flag or a number is passed as a relative path", () => {
  expect(args({}, compared("-old.json")).slice(4)).toEqual(["--compare", "./-old.json"]);
  expect(args({}, compared("2026")).slice(4)).toEqual(["--compare", "./2026"]);
  expect(args({ affectedFiles: ["-a.ts"] }, compared("old.json")).slice(4)).toEqual([
    "--files",
    "./-a.ts",
    "--compare",
    "old.json",
  ]);
});

test("the saved report is named from the project root, where the command runs", () => {
  const run = compared("../reports/before.json");
  const context = { runOptions: {}, cwd: "/project/packages/app" };
  expect(runArguments(run, context, {}).slice(4)).toEqual([
    "--compare",
    "packages/reports/before.json",
  ]);
  expect(runArguments(run, context, { root: "packages/app" }).slice(4)).toEqual([
    "--compare",
    "../reports/before.json",
  ]);
});

test("a command focused on other rules drops the comparison and its file list", () => {
  const run = compared("before.json");
  const runOptions = { affectedFiles: ["src/a.ts"], rules: "vue/*", framework: "vue" as const };
  expect(runArguments(run, { runOptions }, { rules: "<rule>", format: "agent" })).toEqual([
    "vite-doctor",
    ".",
    "--framework",
    "vue",
    "--rules",
    "<rule>",
    "--format",
    "agent",
  ]);
  expect(runArguments(run, { runOptions }, { rules: null, full: true }).slice(4)).toEqual([
    "--full",
  ]);
  expect(runArguments(run, { runOptions }, {}).slice(4)).toEqual([
    "--files",
    "src/a.ts",
    "--rules",
    "vue/*",
    "--compare",
    "before.json",
  ]);
});
