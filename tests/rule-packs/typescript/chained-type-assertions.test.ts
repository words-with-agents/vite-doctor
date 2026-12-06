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
type User = { name: string }
function load(name: Slot, user: User, count: 1 | 2) {
  const path = pascalCase(name as unknown as string)
  const same = user as unknown as User
  const total = count as unknown as number
}
import { useTemplateRef as templateRef } from "vue"
const el = templateRef<HTMLElement>("el")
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

  test("requires a non-optional annotation and the same type declaration", async () => {
    expect(
      await reportedLines(`interface User { id: string }
function convert(user: User, value?: string) {
  interface User { id: number }
  consume(user as unknown as User)
  consume(value as unknown as string)
}
`),
    ).toEqual([4, 5]);
  });

  test("does not infer .value from arbitrary factory type arguments", async () => {
    expect(
      await reportedLines(`import { ref } from "vue"
{
function ref<T>(n: number) { return { value: n } }
const custom = ref<HTMLElement>(1)
if (custom.value) mount(custom.value as unknown as HTMLElement)
}
function useTemplateRef<T>(n: number) { return { value: n } }
const fake = useTemplateRef<HTMLElement>(1)
const inner = ref(1)
const nested = ref<typeof inner>(inner)
if (fake.value) mount(fake.value as unknown as HTMLElement)
if (nested.value) mount(nested.value as unknown as typeof inner)
`),
    ).toEqual([5, 11, 12]);
  });

  test("requires a guard on the same ref with no intervening effects", async () => {
    expect(
      await reportedLines(`import { ref, useTemplateRef } from "vue"
const mutable = ref<HTMLElement>()
if (mutable.value) {
  mutable.value = undefined
  mount(mutable.value as unknown as HTMLElement)
}
const el = useTemplateRef<HTMLElement>("el")
if (el.value) {
  const el = useTemplateRef<HTMLElement>("other")
  mount(el.value as unknown as HTMLElement)
}
if (el.value) mount(reset(), el.value as unknown as HTMLElement)
if (el.value && reset()) mount(el.value as unknown as HTMLElement)
if (el.value) { reset(); mount(el.value as unknown as HTMLElement) }
if (el.value) { mount(el.value as unknown as HTMLElement) }
`),
    ).toEqual([5, 10, 12, 13, 14]);
  });

  test.each(["vue", "./app/composables/custom-ref"])(
    "uses the resolved Nuxt template-ref origin (%s)",
    async (from) => {
      const autoImports = [{ name: "useTemplateRef", from }];
      const result = await runProjectFixture({
        framework: "nuxt",
        rules: [noChainedTypeAssertions],
        files: {
          ".nuxt/doctor.manifest.json": JSON.stringify({
            generatedAt: new Date().toISOString(),
            autoImportEnabled: true,
            autoImports,
            runtimeAutoImports: autoImports,
          }),
          "app/components/Example.vue": `<script setup lang="ts">
const el = useTemplateRef<HTMLElement>("el")
if (el.value) {
  const image = await render(el.value as unknown as HTMLElement)
  save(image)
}
</script>`,
        },
      });
      expect(result.diagnostics.map((item) => item.range?.line)).toEqual(from === "vue" ? [] : [4]);
    },
  );
});
