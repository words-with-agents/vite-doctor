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
      await reportedLines(`function widen(input: object, text: string | number) {
  const record = { field: 1 }
  const value = (record as unknown as Record<string, unknown>).field
  render(input as unknown as Record<PropertyKey, unknown>)
  const bag = input as unknown as { [key: string]: unknown }
  const anything = unproven as any as unknown
  const box = input as unknown as object
  const empty = text as unknown as {}
}
`),
    ).toEqual([]);
  });

  test("accepts parenthesized targets and index types", async () => {
    expect(
      await reportedLines(`const anything = input as any as ((unknown))
const box = ({}) as unknown as (object)
const bag = ({}) as unknown as ({ [key: (string)]: (unknown) })
const stringKeys = ({}) as unknown as (Record<(string), (unknown)>)
const allKeys = ({}) as unknown as Record<(PropertyKey), (unknown)>
`),
    ).toEqual([]);
  });

  test("reports when a broad target adds unchecked object or non-nullish evidence", async () => {
    expect(
      await reportedLines(`function examine(input: object | null, text: string, value: unknown) {
  Object.keys(input as unknown as object)
  Object.keys(input as unknown as {})
  Object.keys(input as unknown as Record<string, unknown>)
  Object.keys(input as unknown as Record<PropertyKey, unknown>)
  Object.keys(input as unknown as { [key: string]: unknown })
  Object.keys(text as unknown as object)
  Object.keys(value as any as {})
  Object.keys(input! as any as object)
}
function examineMutation(input: object) {
  input = null as any
  Object.keys(input as unknown as object)
  const castOnly = null as any as object
  Object.keys(castOnly as unknown as object)
}
function examineOptional(input?: object) {
  Object.keys(input as unknown as object)
}
`),
    ).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 13, 14, 15, 18]);
  });

  test("reports when a utility type name is shadowed", async () => {
    expect(
      await reportedLines(`export {}
function shadowRecord() {
  type Record<K, V> = { id: string }
  ({} as unknown as Record<string, unknown>).id.toUpperCase()
}
function shadowPropertyKey() {
  type PropertyKey = 'id'
  ({} as unknown as Record<PropertyKey, unknown>).id
}
const unshadowed = {} as unknown as Record<PropertyKey, unknown>
`),
    ).toEqual([4, 8]);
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
