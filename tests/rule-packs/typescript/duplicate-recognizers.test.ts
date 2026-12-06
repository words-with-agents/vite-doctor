import { afterAll, expect, test } from "vite-plus/test";
import { createProjectFixture } from "../../../src/core/testkit.js";
import { noDuplicateRecognizers } from "../../../src/rule-packs/typescript/index.js";

const project = createProjectFixture({
  framework: "vite",
  files: { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }) },
});
afterAll(() => project.dispose());

async function reports(files: Record<string, string>, disabled?: string) {
  const result = await project.run({
    rule: noDuplicateRecognizers,
    files,
    config: disabled
      ? { overrides: [{ files: [disabled], rules: { [noDuplicateRecognizers.meta.id]: "off" } }] }
      : undefined,
  });
  return result.diagnostics.map((item) => ({
    at: `${item.file.replace(/^.*\/src\//, "")}:${item.range?.line}`,
    message: item.message,
    suggestion: item.suggestion,
  }));
}

const tag = (name: string) => `Object.prototype.toString.call(value) === '[object ${name}]'`;

test("reports both recognizers of a class when no file imports either more", async () => {
  const found = await reports({
    "src/a.ts": `export const isResponse = (value: unknown) => value instanceof Response\n`,
    "src/b.ts": `export function isWebResponse(value: unknown) { return ${tag("Response")} }\n`,
  });
  expect(found.map((item) => item.at).sort()).toEqual(["a.ts:1", "b.ts:1"]);
  expect(found[0].suggestion).toContain("Agree on the intended acceptance behavior");
});

test("points the extras at the recognizer most files import", async () => {
  const found = await reports({
    "src/shared.ts": `export const isResponse = (value: unknown) => value instanceof Response\n`,
    "src/one.ts": `import { isResponse } from "./shared"\nexport const a = isResponse\n`,
    "src/two.ts": `import { isResponse } from "./shared"\nexport const b = isResponse\n`,
    "src/local.ts": `const isRes = (value: unknown) => ${tag("Response")}\nexport const c = isRes\n`,
  });
  expect(found.map((item) => item.at)).toEqual(["local.ts:1"]);
  expect(found[0].suggestion).toContain("src/shared.ts");
});

test("recognizes the Symbol.toStringTag form and joined tests of one class", async () => {
  const found = await reports({
    "src/a.ts": `export const isBlob = (value: unknown) => typeof value === "object" && value !== null && value[Symbol.toStringTag] === "Blob"\n`,
    "src/b.ts": `export const isBlobLike = (value: unknown) => value instanceof Blob || ${tag("Blob")}\n`,
  });
  expect(found).toHaveLength(2);
});

test("keeps recognizers in evidence when an override disables only reporting", async () => {
  const found = await reports(
    {
      "src/a.ts": "export const a = (value: unknown) => value instanceof Response",
      "src/b.ts": "export const b = (value: unknown) => value instanceof Response",
    },
    "src/b.ts",
  );
  expect(found.map((item) => item.at)).toEqual(["a.ts:1"]);
  expect(found[0].message).toContain("src/b.ts");
});

test("importer count does not make a boxed-string test interchangeable with a tag test", async () => {
  const found = await reports({
    "src/shared.ts": "export const boxed = (value: unknown) => value instanceof String",
    "src/use.ts": "import { boxed } from './shared'; export const check = boxed",
    "src/local.ts": `export const local = (value: unknown) => ${tag("String")}`,
  });
  expect(found.map((item) => item.at)).toEqual(["local.ts:1"]);
  expect(found[0].suggestion).toContain("keep them separate if their contracts differ");
  expect(found[0].suggestion).not.toContain("delete");
});

test.each([
  [
    "export default function retained(value: unknown) { return value instanceof Response }",
    'import chosen from "./shared"',
    "default export",
  ],
  [
    "function retained(value: unknown) { return value instanceof Response }; export { retained as chosen }",
    'import { chosen } from "./shared"',
    "`chosen`",
  ],
])("ranks the actual export in %s", async (declaration, imported, expected) => {
  const found = await reports({
    "src/shared.ts": declaration,
    "src/use.ts": `${imported}\nexport const used = chosen`,
    "src/local.ts": `export const local = (value: unknown) => ${tag("Response")}`,
  });
  expect(found.map((item) => item.at)).toEqual(["local.ts:1"]);
  expect(found[0].suggestion).toContain(expected);
});

test.each([
  [
    "distinct bound constructors sharing a name",
    {
      "src/a.ts": `class Result {}; export const a = (value: unknown) => value instanceof Result`,
      "src/b.ts": `class Result {}; export const b = (value: unknown) => value instanceof Result`,
    },
  ],
  [
    "an environment condition on only one recognizer",
    {
      "src/a.ts": `export const a = (value: unknown) => typeof window === 'object' && value instanceof Response`,
      "src/b.ts": `export const b = (value: unknown) => value instanceof Response`,
    },
  ],
  [
    "a single recognizer",
    { "src/a.ts": `export const isResponse = (value: unknown) => value instanceof Response\n` },
  ],
  [
    "plain-object and array guards",
    {
      "src/a.ts": `export const a = (value: unknown) => ${tag("Object")}\n`,
      "src/b.ts": `export const b = (value: unknown) => value instanceof Object\n`,
      "src/c.ts": `export const c = (value: unknown) => value instanceof Array\n`,
      "src/d.ts": `export const d = (value: unknown) => ${tag("Array")}\n`,
    },
  ],
  [
    "recognizers of different classes",
    {
      "src/a.ts": `export const isDate = (value: unknown) => value instanceof Date\n`,
      "src/b.ts": `export const isRegExp = (value: unknown) => value instanceof RegExp\n`,
    },
  ],
  [
    "a function that does more than recognize",
    {
      "src/a.ts": `export const a = (value: unknown) => value instanceof Response && value.ok\n`,
      "src/b.ts": `export const b = (value: unknown) => value instanceof Response\n`,
    },
  ],
  [
    "a function with a second parameter",
    {
      "src/a.ts": `export const a = (value: unknown, other: unknown) => value instanceof Response\n`,
      "src/b.ts": `export const b = (value: unknown) => value instanceof Response\n`,
    },
  ],
  [
    "a shadowed Symbol",
    {
      "src/a.ts": `const Symbol = { toStringTag: "x" }\nexport const a = (value: any) => value[Symbol.toStringTag] === "Response"\n`,
      "src/b.ts": `export const b = (value: unknown) => value instanceof Response\n`,
    },
  ],
  [
    "a recognizer in a test file",
    {
      "src/a.test.ts": `export const a = (value: unknown) => value instanceof Response\n`,
      "src/b.ts": `export const b = (value: unknown) => value instanceof Response\n`,
    },
  ],
])("reports nothing for %s", async (_name, files) => {
  expect(await reports(files)).toEqual([]);
});
