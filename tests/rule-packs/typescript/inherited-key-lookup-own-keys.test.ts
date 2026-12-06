import { afterAll, expect, test } from "vite-plus/test";
import { createProjectFixture } from "../../../src/core/testkit.js";
import { noInheritedKeyLookup } from "../../../src/rule-packs/typescript/index.js";

const project = createProjectFixture({ framework: "vite", files: { "tsconfig.json": "{}" } });
afterAll(() => project.dispose());

async function run(source: string) {
  const result = await project.run({
    rule: noInheritedKeyLookup,
    files: { "src/index.ts": source },
  });
  return result.diagnostics;
}

test.each([
  [
    "a for-of over Object.keys of the same object",
    "export function f(o: Record<string, number>) { let n = 0; for (const k of Object.keys(o)) n += o[k]; return n }",
  ],
  [
    "a for-of over Object.entries of the same object",
    "export function f(o: Record<string, number>) { let n = 0; for (const [k] of Object.entries(o)) n += o[k]; return n }",
  ],
  [
    "a for-in guarded by Object.hasOwn on the same object",
    "export function f(o: Record<string, number>) { let n = 0; for (const k in o) { if (!Object.hasOwn(o, k)) continue; n += o[k] } return n }",
  ],
  [
    "keys of one literal table, extended with a literal, that index a derived table (vitehub packages/ui/src/workspace/file-icons.ts:64)",
    `const glyphs: Record<string, string> = { ts: 'TS', js: 'JS' }
const symbolIds = { vue: 'vue', ...Object.fromEntries(Object.keys(glyphs).map(type => [type, type])) }
export const byExtension = Object.fromEntries(Object.keys(glyphs).concat('vue').map(type => [type, symbolIds[type as keyof typeof symbolIds]]))`,
  ],
])("accepts a key taken from %s", async (_name, source) => {
  expect(await run(source)).toEqual([]);
});

test.each([
  [
    "a key written to a runtime-keyed record (vitehub grouped[key] ??= [])",
    "export function group(items: { key: string }[]) { const grouped: Record<string, string[]> = {}; for (const { key } of items) (grouped[key] ??= []).push(key); return grouped }",
  ],
  [
    "a key from Object.keys of another caller-supplied object",
    "export function f(a: Record<string, number>, b: Record<string, number>) { let n = 0; for (const k of Object.keys(a)) n += b[k]; return n }",
  ],
  [
    "a for-of key whose binding is reassigned before the lookup",
    "export function f(o: Record<string, number>, other: string) { let n = 0; for (let k of Object.keys(o)) { k = other; n += o[k] } return n }",
  ],
  [
    "a for-in without an own-key guard",
    "export function f(a: Record<string, number>, b: Record<string, number>) { let n = 0; for (const k in a) n += b[k]; return n }",
  ],
  [
    "a key list extended with a runtime key",
    "const glyphs = { ts: 'TS' }\nexport function f(table: Record<string, number>, extra: string) { return Object.keys(glyphs).concat(extra).map(k => table[k]) }",
  ],
])("still reports %s", async (_name, source) => {
  expect(await run(source)).toHaveLength(1);
});
