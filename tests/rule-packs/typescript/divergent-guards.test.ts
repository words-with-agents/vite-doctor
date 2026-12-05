import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.js";
import { noDivergentGuards, typescriptRulePack } from "../../../src/rule-packs/typescript/index.js";

const ruleId = "typescript/strict/no-divergent-guards";

async function run(files: Record<string, string>) {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noDivergentGuards],
    files,
    config: { extends: [], rules: { [ruleId]: "warn" } },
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

  test.each([1, 2])("passes when two contracts tie with %s source guards each", async (count) => {
    const found = await run({
      "src/a.ts": shared,
      "src/b.ts": looseRecord,
      ...(count === 2 ? { "src/c.ts": shared, "src/d.ts": looseRecord } : {}),
      "test/replies.test.ts": looseRecord,
    });
    expect(found).toEqual([]);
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
