import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noUnvalidatedDeserialization } from "../../../src/rule-packs/typescript/index.ts";

async function reportedLines(source: string) {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [noUnvalidatedDeserialization],
    files: { "src/index.ts": source },
  });
  return result.diagnostics.map((item) => item.range?.line);
}

test.each([
  [
    "a const holding the stringified value",
    `const key = JSON.stringify([1, 2])
export const back = JSON.parse(key) as [number, number]`,
  ],
  [
    "a local function that returns the stringified value",
    `function cacheKey(id: number) {
  return JSON.stringify([id, "x"])
}
const key = cacheKey(1)
export const back = JSON.parse(key) as [number, string]`,
  ],
  [
    "the keys of a map that only receives stringified keys",
    `const cache = new Map<string, number>()
const keyOf = (id: number) => JSON.stringify([id, "x"])
export function put(id: number) {
  cache.set(keyOf(id), 1)
}
export function drop(id: number) {
  for (const key of cache.keys()) {
    const [, other] = JSON.parse(key) as [number, string]
    if (other === String(id)) cache.delete(key)
  }
}`,
  ],
  [
    "the keys of a map seeded from stringified keys",
    `export function keys(rows: { k: number[]; h: string }[]) {
  const hashes = new Map(rows.map((row) => [JSON.stringify(row.k), row.h]))
  const out: number[][] = []
  for (const key of hashes.keys()) out.push(JSON.parse(key) as number[])
  return out
}`,
  ],
  [
    "the members of a set that only receives stringified values",
    `const seen = new Set<string>()
export function add(value: object) {
  seen.add(JSON.stringify(value))
}
export function all() {
  const out: object[] = []
  for (const item of seen) out.push(JSON.parse(item) as object)
  return out
}`,
  ],
])("stays quiet for %s", async (_name, source) => {
  expect(await reportedLines(source)).toEqual([]);
});

test.each([
  [
    "a function that sometimes returns its argument",
    `function cacheKey(raw: string | undefined) {
  if (raw) return raw
  return JSON.stringify([1])
}
export const back = JSON.parse(cacheKey(localStorageText())) as number[]
declare function localStorageText(): string`,
  ],
  [
    "a map that also receives a key from outside",
    `const cache = new Map<string, number>()
export function put(key: string) {
  cache.set(key, 1)
  cache.set(JSON.stringify([1]), 2)
}
export function read() {
  for (const key of cache.keys()) JSON.parse(key) as number[]
}`,
  ],
  [
    "a map that escapes the module",
    `export const cache = new Map<string, number>()
cache.set(JSON.stringify([1]), 1)
for (const key of cache.keys()) JSON.parse(key) as number[]`,
  ],
  [
    "a let that is written again",
    `let key = JSON.stringify([1])
key = location.hash
export const back = JSON.parse(key) as number[]`,
  ],
])("still reports %s", async (_name, source) => {
  expect((await reportedLines(source)).length).toBeGreaterThan(0);
});
