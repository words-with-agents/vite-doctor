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
    "a template that opens with a double quote",
    'export const a = (raw: string) => JSON.parse(`"${raw}"`) as string',
  ],
  ["a literal that opens with a double quote", "export const a = JSON.parse('\"abc\"') as string"],
  [
    "a const whose first character is checked",
    `export function a(raw: string) {
  const text = raw.trim()
  if (text[0] === '"') return JSON.parse(text) as string
  return null
}`,
  ],
  [
    "a const compared through an alias of its first character",
    `export function a(raw: string) {
  const text = raw.trim()
  const quote = text[0]
  if (quote === '"') return JSON.parse(text) as string
  return null
}`,
  ],
  [
    "a startsWith check joined by &&",
    `export function a(raw: string) {
  const text = raw.trim()
  return raw.length > 1 && text.startsWith('"') ? (JSON.parse(text) as string) : null
}`,
  ],
])("stays quiet for %s", async (_name, source) => {
  expect(await reportedLines(source)).toEqual([]);
});

test.each([
  [
    "a text checked for another quote",
    `export function a(raw: string) {
  const text = raw.trim()
  if (text[0] === "'") return JSON.parse(text) as string
  return null
}`,
  ],
  [
    "a text the branch does not check",
    `export function a(raw: string) {
  const text = raw.trim()
  if (text[0] === '"') return null
  return JSON.parse(text) as string
}`,
  ],
  [
    "a quoted text claimed as an object",
    `export function a(raw: string) {
  const text = raw.trim()
  if (text[0] === '"') return JSON.parse(text) as { id: string }
  return null
}`,
  ],
  [
    "a text that is written again",
    `export function a(raw: string) {
  let text = raw.trim()
  if (text[0] === '"') { text = raw; return JSON.parse(text) as string }
  return null
}`,
  ],
])("still reports %s", async (_name, source) => {
  expect((await reportedLines(source)).length).toBeGreaterThan(0);
});
