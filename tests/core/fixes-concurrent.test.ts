import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { allDiagnostics, runDoctor } from "../../src/core/index.ts";
import { createRule } from "../../src/extension.ts";
import { fixtureExtension } from "./fixture-extension.ts";

const hooks = vi.hoisted(() => ({
  target: undefined as string | undefined,
  afterAnalysis: undefined as ((file: string) => void) | undefined,
  beforeReplace: undefined as ((file: string) => void) | undefined,
}));

vi.mock(import("../../src/core/internal/atomic-write.ts"), async (importOriginal) => {
  const atomic = await importOriginal();
  return {
    ...atomic,
    writeFileAtomicAsync: (file, data, options) =>
      atomic.writeFileAtomicAsync(file, data, {
        ...options,
        shouldReplace() {
          hooks.beforeReplace?.(file);
          return options?.shouldReplace?.() ?? true;
        },
      }),
  };
});

const badRule = createRule({
  meta: {
    id: "test/fix-bad",
    reportScope: "project",
    title: "Fix bad",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    return {
      Program(node) {
        const file = hooks.target ?? ctx.file.path;
        const text = hooks.target ? ctx.fs.readText(file) : ctx.file.text;
        const start = text?.indexOf("bad") ?? -1;
        if (start < 0) return;
        hooks.afterAnalysis?.(file);
        ctx.report(
          allDiagnostics.DOC9999({ why: "The fixture contains bad.", fix: "Write good." }),
          {
            ruleId: "test/fix-bad",
            severity: "error",
            category: "correctness",
            file,
            range: ctx.range(node),
            fix: { kind: "safe", edits: [{ range: { start, end: start + 3 }, text: "good" }] },
          },
        );
      },
    };
  },
});

const names = Array.from({ length: 10 }, (_, index) => `file${index}.ts`);
const roots: string[] = [];

afterEach(() => {
  hooks.afterAnalysis = undefined;
  hooks.target = undefined;
  hooks.beforeReplace = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createProject(files: string[]): { root: string; src: string } {
  const root = mkdtempSync(join(tmpdir(), "doctor-fix-concurrent-"));
  roots.push(root);
  const src = join(root, "src");
  mkdirSync(src);
  writeFileSync(join(root, "package.json"), "{}");
  for (const name of files) writeFileSync(join(src, name), "export const value = bad;\n");
  return { root, src };
}

function runFix(root: string) {
  return runDoctor({
    root,
    framework: "vite",
    fix: true,
    cache: false,
    extensions: [fixtureExtension("test-fix-bad", badRule)],
  });
}

test("a file edited while several are written keeps the edit and the others are fixed", async () => {
  const { root, src } = createProject(names);
  hooks.beforeReplace = (file) => {
    if (basename(file) === "file5.ts") writeFileSync(file, "export const value = edited;\n");
  };

  const result = await runFix(root);

  expect(result.fixes).toEqual({ files: 9, edits: 9, skipped: 1 });
  for (const name of names)
    expect(readFileSync(join(src, name), "utf8")).toBe(
      `export const value = ${name === "file5.ts" ? "edited" : "good"};\n`,
    );
  expect(readdirSync(src).sort()).toEqual(names);
});

test("hard links to one file are all fixed", async () => {
  const { root, src } = createProject(["file0.ts"]);
  for (const name of names.slice(1)) linkSync(join(src, "file0.ts"), join(src, name));

  const result = await runFix(root);

  expect(result.fixes).toEqual({ files: 10, edits: 10, skipped: 0 });
  for (const name of names)
    expect(readFileSync(join(src, name), "utf8")).toBe("export const value = good;\n");
});

test("a failed write rejects the run and leaves no temporary files", async () => {
  const { root, src } = createProject(names);
  hooks.beforeReplace = (file) => {
    if (basename(file) === "file1.ts") throw new Error("injected write failure");
  };

  await expect(runFix(root)).rejects.toThrow("injected write failure");

  expect(readFileSync(join(src, "file1.ts"), "utf8")).toBe("export const value = bad;\n");
  expect(readdirSync(src).sort()).toEqual(names);
});

test("an edit to a file waiting for a later batch survives", async () => {
  const { root, src } = createProject(names);
  const target = join(src, "file9.ts");
  hooks.beforeReplace = () => {
    hooks.beforeReplace = undefined;
    writeFileSync(target, "export const value = edited;\n");
  };

  const result = await runFix(root);

  expect(readFileSync(target, "utf8")).toBe("export const value = edited;\n");
  expect(result.fixes).toEqual({ files: 9, edits: 9, skipped: 1 });
});

test("an edit after analysis survives fix planning", async () => {
  const { root, src } = createProject(["file0.ts"]);
  hooks.afterAnalysis = (file) => writeFileSync(file, "export const value = edited;\n");

  const result = await runFix(root);

  expect(readFileSync(join(src, "file0.ts"), "utf8")).toBe("export const value = edited;\n");
  expect(result.fixes).toEqual({ files: 0, edits: 0, skipped: 1 });
});

test("an edit to a rule input outside the source inventory survives fix planning", async () => {
  const { root } = createProject(["file0.ts"]);
  const target = join(root, "notes.txt");
  writeFileSync(target, "bad");
  hooks.target = target;
  hooks.afterAnalysis = (file) => writeFileSync(file, "edited");

  const result = await runFix(root);

  expect(readFileSync(target, "utf8")).toBe("edited");
  expect(result.fixes).toEqual({ files: 0, edits: 0, skipped: 1 });
});
