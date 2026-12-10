import { afterAll, expect, test } from "vite-plus/test";
import { createProjectFixture } from "../../../src/core/testkit.js";
import {
  noCallerProvenGuard,
  noDeadParameterDefault,
  noProbeOnOwnedValue,
  noRealmProbeOnJson,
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

test("an exported namespace binding does not prove a factory result after a qualified write", async () => {
  const source = `export {};
namespace Local {
  export let current: { name: string } | undefined = { name: 'ready' };
  function make() { return current; }
  function read(value: unknown) { return Reflect.get(Object(value), 'name'); }
  function guarded(value: ReturnType<typeof make>) {
    if (value === undefined) return 'missing';
    return value.name;
  }
  function defaulted(value = { name: 'fallback' }) { return value.name; }
  Local.current = undefined;
  console.log(read(make()), guarded(make()), defaulted(make()));
}`;
  for (const rule of [noDeadParameterDefault, noCallerProvenGuard, noProbeOnOwnedValue])
    expect(await lines(rule, source)).toEqual([]);
});

test("qualifies direct indexing when the caller proves the object but not its key", async () => {
  const source = `function read(value: unknown, key: string) {
    return Reflect.get(Object(value), key);
  }
  export const run = (key: string) => read({ name: 'plugin' }, key);`;
  const result = await project.run({
    rule: noProbeOnOwnedValue,
    files: { "src/index.ts": source },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0].suggestion).toContain("only if the key's type can index");
});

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

const parseRow = (...calls: string[]) => `function parseRow(value: unknown) {
  const input = value as Record<string, unknown>
  return Object.prototype.toString.call(input.repository) !== "[object String]"
}
export const run = (text: string, record: { output: object }) => [${calls.join(", ")}]
`;

test("reports a tag probe on a field when every caller passes a JSON.parse result", async () => {
  const source = parseRow(`parseRow(JSON.parse(text))`, `parseRow(JSON.parse("{}"))`);
  expect(await lines(noRealmProbeOnJson, source)).toEqual([3]);
});

test("the implicit arguments object can mutate a decoded field in a strict module", async () => {
  const source = `export {};
function read(row: { name: unknown }) {
  const mutate = () => { arguments[0].name = new String('alice'); };
  mutate();
  return Object.prototype.toString.call(row.name) === '[object String]';
}
read(JSON.parse('{"name":"bob"}'));`;
  expect(await lines(noRealmProbeOnJson, source)).toEqual([]);
});

test("an arguments property is not a read of implicit arguments", async () => {
  const source = parseRow(`parseRow(JSON.parse(text))`).replace(
    "input.repository",
    "input.arguments",
  );
  expect(await lines(noRealmProbeOnJson, source)).toEqual([3]);
});

test.each(["Array", "Object"])(
  "does not introduce a shadowed Array for the %s tag",
  async (tag) => {
    const source = `export {};
function read(row: unknown, Array: { isArray(value: unknown): boolean }) {
  return Object.prototype.toString.call(row) === '[object ${tag}]';
}
read([], { isArray: () => false });`;
    expect(await lines(noRealmProbeOnJson, source)).toEqual([]);
  },
);

test("reports a tag probe on the value itself for a literal or a JSON.parse result", async () => {
  const source = `function isObject(value: unknown) { return Object.prototype.toString.apply(value) === "[object Object]" }
export const run = (text: string) => [isObject({}), isObject([]), isObject(JSON.parse(text))]
`;
  const result = await project.run({ rule: noRealmProbeOnJson, files: { "src/index.ts": source } });
  expect(result.diagnostics.map((item) => item.range?.line)).toEqual([1]);
  expect(result.diagnostics[0].suggestion).toContain(
    "typeof value === 'object' && value !== null && !Array.isArray(value)",
  );
});

test("reports a probe on nested fields and through a renamed constant", async () => {
  const source = `function read(value: unknown) {
  const input = value as { a: { b: unknown } }
  const inner = input.a
  return Object.prototype.toString.call(inner.b) === "[object Array]"
}
export const run = (text: string) => read(JSON.parse(text))
`;
  expect(await lines(noRealmProbeOnJson, source)).toEqual([4]);
});

test.each([
  [
    "a tag returned as a string",
    `function read(value: unknown) { return Object.prototype.toString.call(value) }
export const run = (text: string) => read(JSON.parse(text))`,
  ],
  [
    "a tag without a supported predicate",
    `function read(value: unknown) { return Object.prototype.toString.call(value) === '[object Date]' }
export const run = (text: string) => read(JSON.parse(text))`,
  ],
  [
    "a bound parse result mutated in the caller",
    `function read(row: { repository: unknown }) {
  return Object.prototype.toString.call(row.repository) === '[object Object]'
}
export function run(text: string) {
  const row = JSON.parse(text)
  row.repository = new Date()
  return read(row)
}`,
  ],
  [
    "a nested object passed to a mutator",
    `declare function hydrate(value: object): void
function read(value: { inner: { date: unknown } }) {
  hydrate(value.inner)
  return Object.prototype.toString.call(value.inner.date) === '[object String]'
}
export const run = (text: string) => read(JSON.parse(text))`,
  ],
  [
    "a whole argument passed to a mutator",
    `function read(value: object) {
  Object.assign(value, { [Symbol.toStringTag]: 'Report' })
  return Object.prototype.toString.call(value) === '[object Object]'
}
export const run = (text: string) => read(JSON.parse(text))`,
  ],
  [
    "a literal that can customize its own tag",
    `function read(value: unknown) { return Object.prototype.toString.call(value) === '[object Object]' }
export const run = () => read({ [Symbol.toStringTag]: 'Report' })`,
  ],
  [
    "a caller that spreads a parsed schema output",
    parseRow(`parseRow(JSON.parse(text))`, `parseRow({ ...record.output })`),
  ],
  ["an object literal, whose fields can hold anything", parseRow(`parseRow({ repository: "a" })`)],
  ["a JSON.parse with a reviver", parseRow(`parseRow(JSON.parse(text, (_key, item) => item))`)],
  [
    "a value that is not built in the file",
    `function parseRow(value: unknown) { return Object.prototype.toString.call((value as { a: unknown }).a) === "[object String]" }
export const run = async (request: { json(): Promise<unknown> }) => parseRow(await request.json())
`,
  ],
  [
    "a caller that passes a value of an open function",
    `function parseRow(value: unknown) { return Object.prototype.toString.call((value as { a: unknown }).a) === "[object String]" }
export const run = (text: string, input: unknown) => [parseRow(JSON.parse(text)), parseRow(input)]
`,
  ],
  [
    "a call that receives the object before the probe",
    `declare function normalize(value: object): void
function parseRow(value: unknown) {
  const input = value as Record<string, unknown>
  normalize(input)
  return Object.prototype.toString.call(input.repository) === "[object String]"
}
export const run = (text: string) => parseRow(JSON.parse(text))
`,
  ],
  [
    "a write to the object before the probe",
    `function parseRow(value: unknown) {
  const input = value as Record<string, unknown>
  input.repository = new String("a")
  return Object.prototype.toString.call(input.repository) === "[object String]"
}
export const run = (text: string) => parseRow(JSON.parse(text))
`,
  ],
  [
    "an exported function with importers Doctor does not list",
    `export function parseRow(value: unknown) { return Object.prototype.toString.call((value as { a: unknown }).a) === "[object String]" }
parseRow(JSON.parse("{}"))
`,
  ],
  [
    "a shadowed JSON",
    `function parseRow(value: unknown) { return Object.prototype.toString.call((value as { a: unknown }).a) === "[object String]" }
export const run = (JSON: { parse(text: string): unknown }, text: string) => parseRow(JSON.parse(text))
`,
  ],
  [
    "a probe on a value that is not a parameter",
    `export const run = (text: string) => Object.prototype.toString.call(JSON.parse(text)) === "[object Object]"
`,
  ],
  [
    "a parameter the function writes",
    `function parseRow(value: unknown) { value = globalThis; return Object.prototype.toString.call(value) === "[object Object]" }
export const run = (text: string) => parseRow(JSON.parse(text))
`,
  ],
])("keeps the realm probe for %s", async (_name, source) => {
  expect(await lines(noRealmProbeOnJson, source)).toEqual([]);
});

test("follows an export to every importer for a realm probe", async () => {
  const parse = `export function parseRow(value: unknown) {
  return Object.prototype.toString.call((value as { a: unknown }).a) === "[object String]"
}
`;
  const importer = (name: string, argument: string) => `import { parseRow } from "./parse"
export const ${name} = (text: string) => parseRow(${argument})
`;
  expect(
    await reports(noRealmProbeOnJson, {
      "src/parse.ts": parse,
      "src/a.ts": importer("a", "JSON.parse(text)"),
      "src/b.ts": importer("b", "JSON.parse(text)"),
    }),
  ).toEqual(["parse.ts:2"]);
  expect(
    await reports(noRealmProbeOnJson, {
      "src/parse.ts": parse,
      "src/a.ts": importer("a", "JSON.parse(text)"),
      "src/b.ts": importer("b", "{}"),
    }),
  ).toEqual([]);
});

test.each([noProbeOnOwnedValue, noRealmProbeOnJson])(
  "the documented examples trigger only on the invalid sample ($meta.id)",
  async (rule) => {
    const example = rule.meta.examples?.[0];
    expect(await lines(rule, example?.invalid ?? "")).toHaveLength(1);
    expect(await lines(rule, example?.valid ?? "")).toEqual([]);
  },
);
