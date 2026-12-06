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

  test("accepts declared type evidence before a later straight-line write", async () => {
    expect(
      await reportedLines(`type Slot = "header" | "footer"
function show(name: Slot) {
  render(name as unknown as string)
  name = "footer"
  render(name)
}
function local() {
  let name: Slot = "header"
  const label = name as unknown as string
  if (label) name = "footer"
  render(name)
}
`),
    ).toEqual([]);
  });

  test("retains diagnostics when a write may precede the assertion", async () => {
    expect(
      await reportedLines(`function before(value: string) {
  value = 0 as any
  render(value as unknown as string)
}
function deferredRead(value: string) {
  const read = () => render(value as unknown as string)
  value = 0 as any
  read()
}
function deferredWrite(value: string) {
  setValue()
  render(value as unknown as string)
  function setValue() { value = 0 as any }
}
function repeated(value: string) {
  for (let i = 0; i < 2; i++) {
    render(value as unknown as string)
    value = 0 as any
  }
}
function sameStatement(value: string) {
  render(value = 0 as any, value as unknown as string)
}
`),
    ).toEqual([3, 6, 12, 17, 22]);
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
if (el.value) getRenderer().mount(el.value as unknown as HTMLElement)
if (el.value) renderer[selectMethod()](el.value as unknown as HTMLElement)
if (el.value) renderer.mount(reset(), el.value as unknown as HTMLElement)
`),
    ).toEqual([5, 10, 12, 13, 14, 16, 17, 18]);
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
declare const qrCode: { append(element: HTMLElement): void }
const qrCodeEl = useTemplateRef<HTMLElement>("qrCode")
if (qrCodeEl.value) {
  qrCode.append(qrCodeEl.value as unknown as HTMLElement)
}
</script>`,
        },
      });
      expect(result.diagnostics.map((item) => item.range?.line)).toEqual(from === "vue" ? [] : [5]);
    },
  );
});
