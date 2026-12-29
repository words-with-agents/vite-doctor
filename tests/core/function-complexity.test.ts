import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { parseSync } from "oxc-parser";
import { join } from "pathe";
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

  test.each(["arrow", "function expression"])(
    "leaves out a const %s that no-cloned-functions already reports",
    async (kind) => {
      const declaration = (name: string) => {
        const head = kind === "arrow" ? "(items, rate0) =>" : "function (items, rate0)";
        return `export const ${name} = ${head} {\n  let total = 0;\n${block}\n  return total;\n};`;
      };
      const reported = await runProjectFixture({
        ...typedClones,
        files: { "src/one.ts": declaration("one"), "src/two.ts": declaration("two") },
      });
      expect(reported.diagnostics.filter((item) => item.code === "TS0023")).toHaveLength(1);
      expect(reported.diagnostics.filter((item) => item.ruleId === cloneRule)).toEqual([]);
    },
  );

  test("keeps an unchanged clone baselined but reports a new token-only copy", async () => {
    const directory = await mkdtemp(join(tmpdir(), "doctor-clone-baseline-"));
    const baseline = join(directory, "baseline.json");
    try {
      const written = await runProjectFixture({
        ...typedClones,
        run: { ...typedClones.run, baseline, updateBaseline: true },
      });
      expect(written.diagnostics.map(({ code }) => code)).toContain("TS0023");
      expect(written.diagnostics.map(({ code }) => code)).not.toContain("DOC0009");

      const run = { ...typedClones.run, baseline, newOnly: true };
      const unchanged = await runProjectFixture({ ...typedClones, run });
      expect(unchanged.diagnostics.map(({ code }) => code)).not.toContain("TS0023");
      expect(unchanged.diagnostics.map(({ code }) => code)).not.toContain("DOC0009");

      const changed = await runProjectFixture({
        ...typedClones,
        run,
        files: {
          ...cloneFiles,
          "src/three.ts": copy("three", block.replace("items[0]", "items[99]")),
        },
      });
      expect(changed.diagnostics.filter(({ code }) => code === "DOC0009")).toMatchObject([
        {
          related: expect.arrayContaining([
            {
              file: expect.stringContaining("src/three.ts"),
              range: expect.any(Object),
              message: expect.any(String),
            },
          ]),
        },
      ]);

      const replaced = await runProjectFixture({
        ...typedClones,
        run,
        files: {
          "src/one.ts": cloneFiles["src/one.ts"],
          "src/three.ts": copy("three", block.replace("items[0]", "items[99]")),
        },
      });
      expect(replaced.diagnostics.filter(({ code }) => code === "DOC0009")).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("baselines shifted clone ranges but not replacement sites in the same files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "doctor-clone-baseline-"));
    const baseline = join(directory, "baseline.json");
    const project = { framework: "vite" as const, files: cloneFiles };
    const run = { analyses: "dupes", baseline };
    try {
      const written = await runProjectFixture({
        ...project,
        run: { ...run, updateBaseline: true },
      });
      expect(written.diagnostics.filter(({ code }) => code === "DOC0009")).toHaveLength(1);

      const shifted = await runProjectFixture({
        ...project,
        files: {
          "src/one.ts": `\n\n${cloneFiles["src/one.ts"]}`,
          "src/two.ts": `\n${cloneFiles["src/two.ts"]}`,
        },
        run: { ...run, newOnly: true },
      });
      expect(shifted.diagnostics.filter(({ code }) => code === "DOC0009")).toHaveLength(0);

      const withNeighbor = {
        ...project,
        files: {
          ...cloneFiles,
          "src/two.ts": `${cloneFiles["src/two.ts"]}\nexport const unrelated = 1;`,
        },
      };
      const neighborReport = await runProjectFixture({ ...withNeighbor, run });
      const cloneShape = ({ message, range, related }: (typeof written.diagnostics)[number]) => ({
        message,
        range,
        related: related?.map(({ message, range }) => ({ message, range })),
      });
      expect(
        neighborReport.diagnostics.filter(({ code }) => code === "DOC0009").map(cloneShape),
      ).toEqual(written.diagnostics.filter(({ code }) => code === "DOC0009").map(cloneShape));
      const neighborNewOnly = await runProjectFixture({
        ...withNeighbor,
        run: { ...run, newOnly: true },
      });
      expect(neighborNewOnly.diagnostics.filter(({ code }) => code === "DOC0009")).toHaveLength(0);

      for (const replacement of [
        copy("replacement"),
        copy("two", block.replace("items[0]", "items[100]")),
      ]) {
        const replaced = await runProjectFixture({
          ...project,
          files: { ...cloneFiles, "src/two.ts": replacement },
          run: { ...run, newOnly: true },
        });
        expect(replaced.diagnostics.filter(({ code }) => code === "DOC0009")).toHaveLength(1);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("identifies a clone by the declarations around it, not by its neighbors", async () => {
    const fingerprint = async (outer: string, neighbor: string, decorated: string) => {
      const result = await runProjectFixture({
        framework: "vite",
        files: {
          "src/one.ts": cloneFiles["src/one.ts"],
          "src/two.ts": `@register({ ${decorated}: 1 })
export class ${outer} {
  ${neighbor}() { return { closed: 1 }; }
  run(items) { let total = 0; ${block} }
}`,
        },
        run: { analyses: "dupes" },
      });
      const clones = result.diagnostics.filter(({ code }) => code === "DOC0009");
      expect(clones).toHaveLength(1);
      return clones[0].fingerprint;
    };
    const original = await fingerprint("Outer", "before", "name");
    expect(await fingerprint("Outer", "earlier", "name")).toBe(original);
    expect(await fingerprint("Outer", "before", "label")).toBe(original);
    expect(await fingerprint("Renamed", "before", "name")).not.toBe(original);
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
