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
  ["a generic helper", "export const parseJSONAs = <T>(raw: string) => JSON.parse(raw) as T"],
  [
    "a returned parse in a generic function",
    `export function getItem<T>(key: string): T | null {
  return JSON.parse(localStorage.getItem(key) ?? "null") as T
}`,
  ],
  [
    "an async generic request",
    `export async function request<T>(url: string): Promise<T> {
  const response = await fetch(url)
  return response.json()
}`,
  ],
  [
    "a generic class method",
    `export class Store<T> {
  read(raw: string) {
    return JSON.parse(raw) as T
  }
}`,
  ],
])("leaves %s to the call site that picks T", async (_name, source) => {
  expect(await reportedLines(source)).toEqual([]);
});

test.each([
  [
    "a concrete type next to a type parameter",
    "export const parse = <T>(raw: string, fallback: T) => JSON.parse(raw) as { id: string }",
  ],
  [
    "a type with the type parameter as an argument",
    "export const parse = <T>(raw: string) => JSON.parse(raw) as T[]",
  ],
  [
    "a type named like a type parameter outside its scope",
    `type T = { id: string }
export const parse = (raw: string) => JSON.parse(raw) as T`,
  ],
])("still reports %s", async (_name, source) => {
  expect(await reportedLines(source)).toHaveLength(1);
});
