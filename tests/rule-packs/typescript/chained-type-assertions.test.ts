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

  test("accepts a chain whose operand is already declared as the final type", async () => {
    expect(
      await reportedLines(`type Slot = "header-start" | "header-end"
function load(name: Slot, user: User, count: 1 | 2) {
  const path = pascalCase(name as unknown as string)
  const same = user as unknown as User
  const total = count as unknown as number
}
const el = useTemplateRef<HTMLElement>("el")
if (el.value) mount(el.value as unknown as HTMLElement)
`),
    ).toEqual([]);
  });

  test("still reports a chain the operand's declared type does not fit", async () => {
    expect(
      await reportedLines(`type Slot = "header-start" | 3
function load(name: Slot, user: User, id: string | null) {
  const path = pascalCase(name as unknown as string)
  const admin = user as unknown as Admin
  const key = id as unknown as string
}
const el = useTemplateRef<HTMLElement>("el")
mount(el.value as unknown as HTMLElement)
`),
    ).toEqual([3, 4, 5, 8]);
  });
});
