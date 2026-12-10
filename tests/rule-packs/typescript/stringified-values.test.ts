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
    "multiple return paths that reuse one serializer",
    `const encode = (id: number) => JSON.stringify([id])
function keyOf(id: number) {
  if (id > 0) return encode(id)
  return encode(0)
}
export const back = JSON.parse(keyOf(1)) as number[]`,
  ],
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
  cache.set(keyOf(id + 1), 2)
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
    "a map that escapes through set",
    `const cache = new Map<string, number>()
const alias = cache.set(JSON.stringify([1]), 1)
export function read(raw: string) {
  alias.set(raw, 2)
  for (const key of cache.keys()) JSON.parse(key) as number[]
}`,
  ],
  [
    "a set that escapes through add",
    `const cache = new Set<string>()
export const alias = cache.add(JSON.stringify([1]))
export function read() {
  for (const key of cache) JSON.parse(key) as number[]
}`,
  ],
  [
    "a caller-supplied callback with a stringifying default",
    `export function read(encode = () => JSON.stringify([1])) {
  return JSON.parse(encode()) as number[]
}`,
  ],
  [
    "a serializer replaced from another function",
    `let encode = () => JSON.stringify([1])
export function install(next: () => string) { encode = next }
export const read = () => JSON.parse(encode()) as number[]`,
  ],
  [
    "a recursive return path",
    `function encode(id: number): string {
  if (id > 0) return JSON.stringify([id])
  return encode(id + 1)
}
export const back = JSON.parse(encode(0)) as number[]`,
  ],
  [
    "a map seeded by a non-array map method",
    `export function read(raw: string) {
  const source = { map(_mapper: (id: number) => [string, number]): [string, number][] {
    return [[raw, 1]]
  } }
  const cache = new Map(source.map(id => [JSON.stringify([id]), id]))
  for (const key of cache.keys()) JSON.parse(key) as number[]
}`,
  ],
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

test("reuses proofs across a chain of shared return paths", async () => {
  const helpers = Array.from({ length: 20 }, (_, index) => {
    const name = `encode${index + 1}`;
    const previous = `encode${index}`;
    return `function ${name}(id: number) {
      if (id > 0) return ${previous}(id)
      return ${previous}(0)
    }`;
  });
  const source = `const encode0 = (id: number) => JSON.stringify([id])
${helpers.join("\n")}
export const back = JSON.parse(encode20(1)) as number[]`;
  expect(await reportedLines(source)).toEqual([]);
});
