import { afterAll, expect, test } from "vite-plus/test";
import { createProjectFixture } from "../../../src/core/testkit.js";
import {
  noCallerProvenGuard,
  noProbeOnOwnedValue,
  traceExportedCallers,
} from "../../../src/rule-packs/typescript/index.js";

const project = createProjectFixture({
  framework: "vite",
  files: { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }) },
});
const published = createProjectFixture({
  framework: "vite",
  files: {
    "package.json": JSON.stringify({ name: "lib", exports: "./src/lib.ts" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
  },
});
afterAll(() => Promise.all([project.dispose(), published.dispose()]));

type Rule = typeof noProbeOnOwnedValue;

async function lines(rule: Rule, source: string) {
  const result = await project.run({ rule, files: { "src/index.ts": source } });
  return result.diagnostics.map((item) => item.range?.line);
}

async function reports(rule: Rule, files: Record<string, string>) {
  const result = await project.run({ rules: [traceExportedCallers, rule], files });
  return result.diagnostics
    .filter((item) => item.ruleId === rule.meta.id)
    .map((item) => `${item.file.replace(/^.*\/src\//, "")}:${item.range?.line}`);
}

const nameOf = (...calls: string[]) => `function nameOf(plugin: unknown) {
  return Reflect.get(Object(plugin), "name")
}
export const run = () => [${calls.join(", ")}]
`;

test.each([
  ["object literals", nameOf(`nameOf({ name: "a" })`, `nameOf({})`)],
  ["an array literal", nameOf(`nameOf([])`)],
  ["a new expression", nameOf(`nameOf(new Map())`)],
  ["a function expression", nameOf(`nameOf(() => 1)`)],
  [
    "a const bound to a literal",
    `const own = { name: "a" }
function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = () => nameOf(own)
`,
  ],
  [
    "the result of a local function that always returns a literal",
    `const make = () => ({ name: "a" })
function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = () => nameOf(make())
`,
  ],
])("reports a probe when every caller passes %s", async (_name, source) => {
  expect(await lines(noProbeOnOwnedValue, source)).toEqual([2]);
});

test("counts a literal default for a call that omits the argument", async () => {
  const source = `function nameOf(plugin: unknown = {}) {
  return Reflect.get(Object(plugin), "name")
}
export const run = () => [nameOf(), nameOf({ name: "a" })]
`;
  expect(await lines(noProbeOnOwnedValue, source)).toEqual([2]);
});

test("reports Reflect.has and a probe without the Object wrapper", async () => {
  const source = `function has(plugin: unknown, other: unknown) {
  return [Reflect.has(Object(plugin), "name"), Reflect.get(other as object, "name")]
}
export const run = () => has({}, new Map())
`;
  expect(await lines(noProbeOnOwnedValue, source)).toEqual([2, 2]);
});

test("suggests only a presence check for Reflect.has", async () => {
  const result = await project.run({
    rule: noProbeOnOwnedValue,
    files: {
      "src/index.ts": `function has(value: unknown) { return Reflect.has(value, 'flag') }
export const run = () => [has({ flag: undefined }), has({ flag: false })]
`,
    },
  });
  expect(result.diagnostics.map((item) => item.diagnostic.fix)).toEqual([
    expect.stringContaining("`key in value`"),
  ]);
  expect(result.diagnostics[0]?.diagnostic.fix).not.toContain("read the property");
});

test("suggests reading the probe alias, not a shadowed parameter name", async () => {
  const result = await project.run({
    rule: noProbeOnOwnedValue,
    files: {
      "src/index.ts": `function read(value: unknown) {
  const plugin = value
  return [null].map(value => Reflect.get(Object(plugin), 'name'))
}
export const run = () => read({ name: 'plugin' })
`,
    },
  });
  expect(result.diagnostics.map((item) => item.diagnostic.fix)).toEqual([
    expect.stringContaining("`plugin[key]`"),
  ]);
  expect(result.diagnostics[0]?.diagnostic.fix).toContain("parameter `value`");
});

test("keeps a probe after a nested function writes the parameter", async () => {
  const source = `function read(value: unknown) {
  const clear = () => { value = null }
  clear()
  return Reflect.get(Object(value), 'name')
}
export const run = () => read({})
`;
  expect(await lines(noProbeOnOwnedValue, source)).toEqual([]);
});

test.each([noProbeOnOwnedValue, noCallerProvenGuard])(
  "$meta.id does not trust a factory reassigned by another function",
  async (rule) => {
    const result = await project.run({
      rule,
      files: {
        "src/index.ts": `function make(): object | undefined { return {} }
function reset() { make = () => undefined }
function read(value: object | undefined) {
  return Reflect.get(Object(value), 'name')
}
function guard(value: object | undefined) {
  if (value === undefined) return 'missing'
  return value
}
export const run = () => { reset(); return [read(make()), guard(make())] }
`,
      },
    });
    expect(result.diagnostics).toEqual([]);
  },
);

test.each([
  [
    "an unknown parameter with an open caller",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = (input: unknown) => [nameOf({}), nameOf(input)]
`,
  ],
  [
    "an argument that only has an object type",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = (input: object) => nameOf(input)
`,
  ],
  [
    "the result of an async function, as with Vite plugins from a user config",
    `async function others(plugins: readonly unknown[] | undefined): Promise<object[]> { return (plugins ?? []).filter((plugin): plugin is object => true) }
function nameOf(plugins: readonly unknown[]) { return plugins.find((plugin) => Reflect.get(Object(plugin), "name") === "a") }
function root(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = async (context: { plugins?: unknown[] }) => root(await others(context.plugins))
`,
  ],
  [
    "a JSON.parse result, which may be null",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = (text: string) => nameOf(JSON.parse(text))
`,
  ],
  [
    "a function that can return undefined",
    `const make = (on: boolean) => { if (on) return {}; return undefined }
function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = () => nameOf(make(true))
`,
  ],
  [
    "a conditional with a branch that is not built here",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = (input: unknown) => nameOf(input ? {} : input)
`,
  ],
  [
    "a binding that is reassigned",
    `let value: unknown = {}
export const set = (next: unknown) => { value = next }
function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = () => nameOf(value)
`,
  ],
  [
    "an exported function that importers may call",
    `export function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
nameOf({})
`,
  ],
  [
    "a function read as a value",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = (items: unknown[]) => [nameOf({}), items.map(nameOf)]
`,
  ],
  [
    "a call with a spread",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name") }
export const run = (args: [unknown]) => [nameOf({}), nameOf(...args)]
`,
  ],
  [
    "a parameter the function writes",
    `function nameOf(plugin: unknown) { plugin = globalThis; return Reflect.get(Object(plugin), "name") }
export const run = () => nameOf({})
`,
  ],
  [
    "an element of a parameter",
    `function names(plugins: unknown[]) { return plugins.map((plugin) => Reflect.get(Object(plugin), "name")) }
export const run = () => names([{}])
`,
  ],
  [
    "a field of a parameter",
    `function nameOf(options: { plugin: unknown }) { return Reflect.get(Object(options.plugin), "name") }
export const run = () => nameOf({ plugin: {} })
`,
  ],
  [
    "a get with a receiver",
    `function nameOf(plugin: unknown) { return Reflect.get(Object(plugin), "name", globalThis) }
export const run = () => nameOf({})
`,
  ],
  [
    "a shadowed Reflect",
    `function nameOf(plugin: unknown, Reflect: { get(a: unknown, b: string): unknown }) { return Reflect.get(Object(plugin), "name") }
export const run = () => nameOf({}, { get: () => 1 })
`,
  ],
])("keeps the probe for %s", async (_name, source) => {
  expect(await lines(noProbeOnOwnedValue, source)).toEqual([]);
});

const lib = `export function nameOf(plugin: unknown) {
  return Reflect.get(Object(plugin), "name")
}
`;
const call = (name: string, argument: string) => `import { nameOf } from "./lib"
export const ${name} = () => nameOf(${argument})
`;

test("follows an export to every importer and reports when each passes a built object", async () => {
  expect(
    await reports(noProbeOnOwnedValue, {
      "src/lib.ts": lib,
      "src/a.ts": call("a", "{}"),
      "src/b.ts": call("b", "new Map()"),
    }),
  ).toEqual(["lib.ts:2"]);
});

test("keeps the probe when one importer passes a value it does not build", async () => {
  expect(
    await reports(noProbeOnOwnedValue, {
      "src/lib.ts": lib,
      "src/a.ts": call("a", "{}"),
      "src/b.ts": `import { nameOf } from "./lib"\nexport const b = (input: unknown) => nameOf(input)\n`,
    }),
  ).toEqual([]);
});

test("keeps the probe on an export that a package entry publishes", async () => {
  const result = await published.run({
    rules: [traceExportedCallers, noProbeOnOwnedValue],
    files: {
      "src/lib.ts": lib,
      "src/a.ts": call("a", "{}"),
    },
  });
  expect(result.diagnostics.filter((item) => item.ruleId === noProbeOnOwnedValue.meta.id)).toEqual(
    [],
  );
});

test.each([noProbeOnOwnedValue])(
  "the documented examples trigger only on the invalid sample ($meta.id)",
  async (rule) => {
    const example = rule.meta.examples?.[0];
    expect(await lines(rule, example?.invalid ?? "")).toHaveLength(1);
    expect(await lines(rule, example?.valid ?? "")).toEqual([]);
  },
);
