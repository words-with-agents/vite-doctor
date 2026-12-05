import { parseSync } from "oxc-parser";
import { describe, expect, test } from "vite-plus/test";
import { functionComplexities } from "../../src/core/internal/function-complexity.ts";
import { runProjectFixture } from "../../src/core/testkit.ts";
import { noClonedFunctions } from "../../src/rule-packs/typescript/index.ts";

const complexityRule = "workspace/health/high-cyclomatic-complexity";
const cloneRule = "workspace/duplication/exact-clone";

const branches = (count: number) =>
  Array.from({ length: count }, (_, index) => `if (flag${index}) run();`).join("\n");

describe("function complexity", () => {
  test("scores each function on its own and names it", () => {
    const { program } = parseSync(
      "a.ts",
      `export function outer(a) {
  if (a) {}
  const inner = () => { if (a) {} if (!a) {} };
  return { method() { return a && a.b; } };
}
class Box { run() { for (;;) {} } }`,
    );
    expect(functionComplexities(program)).toEqual([
      expect.objectContaining({ name: "outer", complexity: 2 }),
      expect.objectContaining({ name: "inner", complexity: 3 }),
      expect.objectContaining({ name: "method", complexity: 2 }),
      expect.objectContaining({ name: "run", complexity: 2 }),
    ]);
  });

  test("reports one function over the threshold, with its line range", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      files: {
        "src/main.ts": `export function many() {\n${branches(14)}\n}\nexport function few() { if (a) {} }`,
      },
      run: { analyses: "health" },
    });
    const found = result.diagnostics.filter((item) => item.ruleId === complexityRule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      code: "DOC0010",
      data: { name: "many", complexity: 15, threshold: 15 },
      range: { line: 1 },
    });
  });

  test("ignores parameter branches but still scores functions declared there", () => {
    const { program } = parseSync(
      "a.ts",
      `function f(x = flag ? 1 : 0, fn = () => flag ? 1 : 0) { return x; }`,
    );
    expect(functionComplexities(program)).toEqual([
      expect.objectContaining({ name: "f", complexity: 1 }),
      expect.objectContaining({ name: "anonymous function", complexity: 2 }),
    ]);
  });

  test("does not add the functions of a file together", async () => {
    const files = Object.fromEntries(
      [1, 2, 3].map((n) => [`src/f${n}.ts`, `export function f${n}() {\n${branches(9)}\n}`]),
    );
    const result = await runProjectFixture({
      framework: "vite",
      files: { "src/main.ts": Object.values(files).join("\n") },
      run: { analyses: "health" },
    });
    expect(result.diagnostics.filter((item) => item.ruleId === complexityRule)).toEqual([]);
  });

  test("takes the threshold from the Rule options", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      files: { "src/main.ts": `export function small() {\n${branches(3)}\n}` },
      config: { rules: { [complexityRule]: ["warn", { threshold: 4 }] } },
      run: { analyses: "health" },
    });
    expect(result.diagnostics.filter((item) => item.ruleId === complexityRule)).toHaveLength(1);
  });

  test.each([
    ["a string", /options must be an object/],
    [{ threshold: "4" }, /`threshold` must be an integer of at least 2/],
    [{ threshold: 1 }, /`threshold` must be an integer of at least 2/],
    [{ limit: 4 }, /unknown option `limit`/],
  ])("rejects invalid options %#", async (options, message) => {
    await expect(
      runProjectFixture({
        framework: "vite",
        files: { "src/main.ts": "export const a = 1;" },
        config: { rules: { [complexityRule]: ["warn", options] } },
        run: { analyses: "health" },
      }),
    ).rejects.toThrow(message);
  });
});

describe("token clones", () => {
  const typedCloneRule = "typescript/strict/no-cloned-functions";
  const block = Array.from(
    { length: 12 },
    (_, index) => `  total += items[${index}].price * rate${index};`,
  ).join("\n");
  const copy = (name: string, body = block) =>
    `export function ${name}(items, rate0) {\n  let total = 0;\n${body}\n  return total;\n}`;

  const cloneFiles = { "src/one.ts": copy("one"), "src/two.ts": copy("two") };
  const typedClones = {
    framework: "vite" as const,
    rules: [noClonedFunctions],
    files: cloneFiles,
    config: { extends: [], rules: { [typedCloneRule]: "warn" as const } },
    run: { analyses: "dupes", rules: `${typedCloneRule},workspace/**` },
  };

  test("reports one range for a clone, however many windows match", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      files: cloneFiles,
      run: { analyses: "dupes" },
    });
    const found = result.diagnostics.filter((item) => item.ruleId === cloneRule);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      code: "DOC0009",
      file: expect.stringContaining("src/one.ts"),
      range: { line: expect.any(Number) },
      related: [
        { file: expect.stringContaining("src/two.ts"), range: { line: expect.any(Number) } },
      ],
    });
    expect(found[0].message).toMatch(/at lines \d+-1\d /);
  });

  test("merges successive matches even when the same window hash recurs", async () => {
    const periodic = Array.from(
      { length: 15 },
      (_, index) => `  total += items[${index}] * -rate0;`,
    ).join("\n");
    const result = await runProjectFixture({
      framework: "vite",
      files: { "src/one.ts": copy("one", periodic), "src/two.ts": copy("two", periodic) },
      run: { analyses: "dupes" },
    });
    const found = result.diagnostics.filter((item) => item.ruleId === cloneRule);
    expect(found).toHaveLength(1);
    expect(found[0].message).toMatch(/at least 1\d\d tokens at lines 2-1[78] /);
    expect(found[0].related?.[0]?.message).toMatch(/lines 2-1[78]$/);
  });

  test("leaves out a function that no-cloned-functions already reports", async () => {
    const reported = await runProjectFixture(typedClones);
    expect(reported.diagnostics.map((item) => item.code)).toContain("TS0023");
    expect(reported.diagnostics.filter((item) => item.ruleId === cloneRule)).toEqual([]);
  });

  test("keeps a token-only copy outside the TS0023 group", async () => {
    const reported = await runProjectFixture({
      ...typedClones,
      files: {
        ...cloneFiles,
        "src/three.ts": copy("three", block.replace("items[0]", "items[99]")),
      },
    });
    expect(reported.diagnostics.filter((item) => item.code === "TS0023")).toHaveLength(1);
    const found = reported.diagnostics.filter((item) => item.code === "DOC0009");
    expect(found).toHaveLength(1);
    expect([found[0].file, ...(found[0].related ?? []).map(({ file }) => file)]).toEqual(
      expect.arrayContaining([expect.stringContaining("src/three.ts")]),
    );
  });

  test("keeps the token clone when only TS0023 is suppressed", async () => {
    const reported = await runProjectFixture({
      ...typedClones,
      config: {
        ...typedClones.config,
        suppressions: [{ ruleId: typedCloneRule, reason: "Only show the token match." }],
      },
    });
    expect(reported.diagnostics.map((item) => item.code)).not.toContain("TS0023");
    expect(reported.diagnostics.filter((item) => item.code === "DOC0009")).toHaveLength(1);
  });

  test("keeps a suppressed copy even when a visible TS0023 lists it among its members", async () => {
    const reported = await runProjectFixture({
      ...typedClones,
      files: { ...cloneFiles, "src/three.ts": copy("three") },
      config: {
        ...typedClones.config,
        suppressions: [
          {
            ruleId: typedCloneRule,
            file: "src/two.ts",
            reason: "Show the token match for this copy.",
          },
        ],
      },
    });
    expect(reported.diagnostics.filter((item) => item.code === "TS0023")).toHaveLength(1);
    expect(reported.diagnostics.filter((item) => item.code === "DOC0009")).toHaveLength(1);
  });
});
