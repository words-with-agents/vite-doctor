import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noChainedTypeAssertions } from "../../../src/rule-packs/typescript/index.ts";

async function reportedLines(source: string) {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noChainedTypeAssertions],
    files: { "src/index.ts": source },
  });
  return result.diagnostics.map((item) => item.range?.line);
}

describe("no-chained-type-assertions", () => {
  test("accepts a chain to a type that claims nothing about the value", async () => {
    expect(
      await reportedLines(`const value = (record as unknown as Record<string, unknown>)[field]
render(ctx as unknown as Record<PropertyKey, unknown>)
const bag = input as unknown as { [key: string]: unknown }
const anything = input as any as unknown
const box = input as unknown as object
const empty = input as unknown as {}
`),
    ).toEqual([]);
  });

  test("still reports a chain to a type that names fields or values", async () => {
    expect(
      await reportedLines(`const user = input as unknown as User
const names = input as unknown as Record<string, string>
const ids = input as unknown as unknown[]
const status = error as unknown as { status?: number }
`),
    ).toEqual([1, 2, 3, 4]);
  });
});
