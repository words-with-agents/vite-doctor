import { resolve } from "pathe";
import { expect, test } from "vite-plus/test";
import type { Diagnostic } from "../../src/core/primitives.js";
import { BudgetLedger, measuredBudget } from "../../src/core/internal/size-budget.js";
import { diagnostics as typescriptDiagnostics } from "../../src/rule-packs/typescript/diagnostics.js";

const projectRoot = resolve(import.meta.dirname, "missing-project");
const ruleId = "typescript/strict/max-lines";

function moved(before: readonly string[], after: readonly string[] = before) {
  let reads = 0;
  const entries = before.map((text, index) => {
    const { measured, ...evidence } = measuredBudget(20, "file", text);
    return {
      get fingerprint() {
        reads++;
        return `old${index}`;
      },
      ruleId,
      file: `old/${index}.ts`,
      get budget() {
        reads++;
        return {
          ceiling: measured,
          ...evidence,
          get group() {
            reads++;
            return evidence.group;
          },
        };
      },
    };
  });
  const diagnostics = after.map((text, index): Diagnostic => ({
    diagnostic: typescriptDiagnostics.TS0035({ why: "Too long.", fix: "Split it." }),
    code: "TS0035",
    why: "Too long.",
    ruleId,
    severity: "warn",
    category: "strict",
    message: "Too long.",
    file: resolve(projectRoot, `new/${index}.ts`),
    fingerprint: `new${index}`,
    data: { budget: measuredBudget(20, "file", text) },
  }));
  const ledger = new BudgetLedger(
    [{ projectRoot, entries }],
    diagnostics,
    ({ fingerprint }) => fingerprint,
  );
  return {
    allowed: diagnostics.map((diagnostic) => ledger.allows(diagnostic)),
    claimed: [...ledger.claimed()],
    reads,
  };
}

const text = (lines: readonly string[]) => lines.join("\n");
const own = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${name}${index}`);

test("a moved directory compares each file only with recorded files like it", () => {
  const files = Array.from({ length: 200 }, (_, index) => text(own(`file${index}_`, 20)));
  const result = moved(files);
  expect(result.allowed).toEqual(files.map(() => true));
  expect(result.claimed).toHaveLength(files.length);
  expect(result.reads).toBeLessThan(files.length * 10);
});

test("a moved file keeps its ceiling when half its lines are shared by every file", () => {
  const files = ["a", "b", "c"].map((name) => text([...own("shared", 5), ...own(name, 5)]));
  const edited = files.map((file, index) => `${file}\nadded${index}`);
  expect(moved(files, edited).allowed).toEqual([true, true, true]);
});

test("half the lines are enough to recognize a moved file, and fewer are not", () => {
  const recorded = [text(own("kept", 4))];
  expect(moved(recorded, [text([...own("kept", 4), ...own("added", 4)])]).allowed).toEqual([true]);
  expect(moved(recorded, [text([...own("kept", 4), ...own("added", 5)])]).allowed).toEqual([false]);
});

test("a moved file of blank lines matches only an identical one", () => {
  expect(moved(["\n\n"]).allowed).toEqual([true]);
  expect(moved(["\n\n"], ["\n\n\n"]).allowed).toEqual([false]);
});

test("identical moved files stay recorded without taking a ceiling", () => {
  const copy = text(own("copy", 20));
  expect(moved([copy, copy])).toMatchObject({
    allowed: [false, false],
    claimed: ["old0", "old1"],
  });
});
