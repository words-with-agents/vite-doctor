import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import { noDivergentGuards, typescriptRulePack } from "../../../src/rule-packs/typescript/index.js";

const ruleId = "typescript/strict/no-divergent-guards";

async function run(files: Record<string, string>, options?: unknown) {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noDivergentGuards],
    files,
    config: { extends: [], rules: { [ruleId]: options ? ["warn", options] : "warn" } },
  });
  return result.diagnostics.filter((item) => item.ruleId === ruleId);
}

const shared = `export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}`;

const looseRecord = `const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;`;

describe("divergent guards", () => {
  test("reports a test guard that accepts arrays where the shared guard rejects them", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/replies.test.ts": `${looseRecord}\nexport const ok = isRecord({});`,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      code: "TS0024",
      file: expect.stringContaining("test/replies.test.ts"),
      related: [{ file: expect.stringContaining("src/object.ts") }],
      data: {
        name: "isRecord",
        reference: { file: "src/object.ts", name: "isRecord" },
        missing: ["!Array.isArray(value)"],
        extra: [],
      },
    });
    expect(found[0].suggestion).toContain("Import `isRecord` from src/object.ts");
  });

  test("reports a source guard that accepts what most guards of its name reject", async () => {
    const found = await run({
      "src/a.ts": shared,
      "src/b.ts": shared.replace("value !== null", "value != null"),
      "src/c.ts": looseRecord,
    });
    expect(found).toHaveLength(1);
    expect(found[0].file).toContain("src/c.ts");
  });

  test("reports a guard that excludes undefined when the reference accepts it", async () => {
    const found = await run({
      "src/object.ts": `const isPresent = (value: unknown) => value !== null;`,
      "test/other.test.ts": `const isPresent = (value: unknown) => value !== null && value !== undefined;`,
    });
    expect(found).toHaveLength(1);
    expect(found[0].data).toMatchObject({ missing: [], extra: ["value !== undefined"] });
  });

  test("passes a redundant undefined check", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/other.test.ts": `export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && value !== undefined;`,
    });
    expect(found).toEqual([]);
  });

  test("reads guards whose checks are written in another order or with `!= null`", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/other.test.ts": `export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && "object" === typeof value && !Array.isArray(value);
}`,
    });
    expect(found).toEqual([]);
  });

  test("passes guards with equal checks in another order", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/replies.test.ts": `export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !Array.isArray(value) && value !== null && typeof value === "object";`,
    });
    expect(found).toEqual([]);
  });

  test("passes a guard with a check Doctor does not read", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/replies.test.ts": `export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;`,
    });
    expect(found).toEqual([]);
  });

  test("passes guards with different signatures", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/replies.test.ts": `export const isRecord = (value: unknown): value is object =>
  typeof value === "object" && value !== null;`,
    });
    expect(found).toEqual([]);
  });

  test.each([
    [
      `export function isPresent(value: string) { return value !== undefined; }`,
      `export function isPresent(value?: string) { return value != null && value; }`,
    ],
    [
      `export function isPresent<T extends object>(value: T) { return value !== null; }`,
      `export function isPresent<T extends string>(value: T) { return value !== undefined && value; }`,
    ],
  ])("does not compare different parameter declarations (%s vs %s)", async (left, right) => {
    expect(await run({ "src/a.ts": left, "test/other.test.ts": right })).toEqual([]);
  });

  test.each([
    [': "a b" | object): value is object', ': "ab" | object): value is object'],
    [': unknown): value is { "a b"?: unknown }', ': unknown): value is { "ab"?: unknown }'],
  ])("does not erase whitespace inside signature literals (%s vs %s)", async (left, right) => {
    const signature = (guard: string, annotation: string) =>
      guard.replace(": unknown): value is Record<string, unknown>", annotation);
    expect(
      await run({
        "src/object.ts": signature(shared, left),
        "test/replies.test.ts": signature(looseRecord, right),
      }),
    ).toEqual([]);
  });

  test("reports both guards of a two-guard tie as having no majority, with no import advice", async () => {
    const found = await run({ "src/a.ts": shared, "src/b.ts": looseRecord });
    expect(found.map((item) => item.file.split("/").slice(-2).join("/")).toSorted()).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    for (const item of found) {
      expect(item.why).toContain("no majority");
      expect(item.suggestion).not.toContain("Import");
      expect(item.related).toHaveLength(1);
      expect(item.data).toMatchObject({ name: "isRecord", contracts: [{}, {}] });
      expect(item.data).not.toHaveProperty("reference");
    }
  });

  test("reports all four guards of a 2-vs-2 split without naming a reference", async () => {
    const found = await run({
      "src/a.ts": shared,
      "src/b.ts": shared,
      "src/c.ts": looseRecord,
      "src/d.ts": looseRecord,
    });
    expect(found).toHaveLength(4);
    for (const item of found) {
      expect(item.why).toContain("no majority");
      expect(item.suggestion).not.toContain("Import");
    }
  });

  test("reports a test guard against a tie of source guards without picking a side", async () => {
    const found = await run({
      "src/a.ts": shared,
      "src/b.ts": looseRecord,
      "test/replies.test.ts": looseRecord,
    });
    expect(found).toHaveLength(3);
    expect(found.every((item) => item.why.includes("no majority"))).toBe(true);
  });

  test("never reports the top group, however many guards it has", async () => {
    const found = await run({
      "src/a.ts": shared,
      "src/b.ts": shared,
      "src/c.ts": shared,
      "src/d.ts": looseRecord,
    });
    expect(found).toHaveLength(1);
    expect(found[0].file).toContain("src/d.ts");
  });

  test("settles a tie with the guard the project names as canonical", async () => {
    const found = await run(
      { "src/a.ts": shared, "src/b.ts": looseRecord },
      { canonical: [{ name: "isRecord", file: "src/a.ts" }] },
    );
    expect(found).toHaveLength(1);
    expect(found[0].file).toContain("src/b.ts");
    expect(found[0].data).toMatchObject({ reference: { file: "src/a.ts", name: "isRecord" } });
    expect(found[0].why).not.toContain("no majority");
    expect(found[0].suggestion).toContain("Import `isRecord` from src/a.ts");
  });

  test("names the configured import specifier for the canonical guard", async () => {
    const found = await run(
      { "src/a.ts": shared, "src/b.ts": looseRecord },
      { canonical: [{ name: "isRecord", file: "./src/a.ts", import: "#shared/object" }] },
    );
    expect(found).toHaveLength(1);
    expect(found[0].suggestion).toContain('Import `isRecord` from "#shared/object"');
  });

  test("lets a canonical guard outvote a larger group", async () => {
    const found = await run(
      {
        "src/a.ts": shared,
        "src/b.ts": looseRecord,
        "src/c.ts": looseRecord,
        "src/d.ts": looseRecord,
      },
      { canonical: [{ name: "isRecord", file: "src/a.ts" }] },
    );
    expect(found.map((item) => item.file.split("/").pop()).toSorted()).toEqual([
      "b.ts",
      "c.ts",
      "d.ts",
    ]);
  });

  test("ignores a canonical entry that names no guard of the group", async () => {
    const found = await run(
      { "src/a.ts": shared, "src/b.ts": looseRecord },
      { canonical: [{ name: "isRecord", file: "src/elsewhere.ts" }] },
    );
    expect(found).toHaveLength(2);
    expect(found.every((item) => item.why.includes("no majority"))).toBe(true);
  });

  test.each([
    [{ canonical: "src/a.ts" }, "`canonical` must be an array"],
    [{ canonical: [{ name: "isRecord", file: "../a.ts" }] }, "relative to the project root"],
    [{ extra: true }, "unknown option `extra`"],
  ])("rejects invalid options %#", (options, message) => {
    expect(() => noDivergentGuards.validateOptions?.(options)).toThrow(message);
  });

  test("matches a renamed predicate parameter without changing its type", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/replies.test.ts": looseRecord.replaceAll("value", "u"),
    });
    expect(found).toHaveLength(1);
  });

  test("prefers a named export over a private reference for import advice", async () => {
    const found = await run({
      "src/a.ts": shared.replace("export ", ""),
      "src/z.ts": shared,
      "test/replies.test.ts": looseRecord,
    });
    expect(found).toHaveLength(1);
    expect(found[0].suggestion).toContain("Import `isRecord` from src/z.ts");
  });

  test("does not suggest importing a private reference", async () => {
    const found = await run({
      "src/a.ts": shared.replace("export ", ""),
      "test/replies.test.ts": looseRecord,
    });
    expect(found).toHaveLength(1);
    expect(found[0].related).toMatchObject([{ file: expect.stringContaining("src/a.ts") }]);
    expect(found[0].suggestion).not.toContain("Import");
  });

  test.each([
    [looseRecord, `const Array = { isArray: () => false };\n${shared}`],
    [
      `const isPresent = (value: unknown) => value !== null;`,
      `const undefined = null;\nexport const isPresent = (value: unknown) => value !== undefined;`,
    ],
  ])("skips a reference that uses a shadowed built-in", async (testGuard, source) => {
    expect(await run({ "src/a.ts": source, "test/replies.test.ts": testGuard })).toEqual([]);
  });

  test("passes guards that have different names", async () => {
    const found = await run({
      "src/object.ts": shared,
      "test/replies.test.ts": looseRecord.replace("isRecord", "isLooseRecord"),
    });
    expect(found).toEqual([]);
  });

  test("is in no preset", () => {
    expect(typescriptRulePack.presets.recommended).not.toContain(ruleId);
    expect(typescriptRulePack.presets.strict).not.toContain(ruleId);
    expect(typescriptRulePack.rules.map((rule) => rule.meta.id)).toContain(ruleId);
  });
});
