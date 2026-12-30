import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { afterAll, expect, test } from "vite-plus/test";
import { createProjectFixture } from "../../../src/core/testkit.js";
import { runViteDoctor } from "../../../src/doctor.js";
import {
  noDeadParameterDefault,
  noUnpassedParameter,
} from "../../../src/rule-packs/typescript/index.js";

const strict = createProjectFixture({
  framework: "vite",
  files: { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }) },
});
const loose = createProjectFixture({ framework: "vite", files: { "tsconfig.json": "{}" } });
afterAll(() => Promise.all([strict.dispose(), loose.dispose()]));

type Rule = typeof noDeadParameterDefault;

async function lines(rule: Rule, source: string, project = strict) {
  const result = await project.run({ rule, files: { "src/index.ts": source } });
  return result.diagnostics.map((item) => item.range?.line);
}

const clone = (...calls: string[]) => `export const entry = () => {
  const memo = new WeakMap<object, unknown>()
  ${calls.join("\n  ")}
}
function clone(value: unknown, memo = new WeakMap<object, unknown>(), active = new WeakMap<object, unknown>()): unknown {
  return typeof value === "object" && value ? clone(value, memo, active) : value
}
`;

test("keeps defaults when some callers pass parameters with only a declared type", async () => {
  const source = `function merge(parent: object, child: object | undefined, memo: WeakMap<object, unknown>, active: WeakMap<object, unknown>): unknown {
  return clone(child ?? parent, memo, active)
}
function clone(value: unknown, memo = new WeakMap<object, unknown>(), active = new WeakMap<object, unknown>()): unknown {
  if (value === null || typeof value !== "object") return value
  return merge(value, undefined, memo, active)
}
export function run(input: object) {
  return clone(input, new WeakMap(), new WeakMap())
}
`;
  expect(await lines(noDeadParameterDefault, source)).toEqual([]);
});

test("proves arguments from literals, constructed values and unchanged bindings", async () => {
  const source = `function configure(name = "x", flags = {}, list = [], level = 1, parse = () => 1) {
  return [name, flags, list, level, parse]
}
const flags = { on: true }
export const value = configure("a", flags, [], -1, function () { return 2 })
`;
  expect(await lines(noDeadParameterDefault, source)).toEqual([1, 1, 1, 1, 1]);
});

test.each([
  [
    "bindings",
    (index: number, a: number, b: number) => `const v${index} = flag ? v${a} : v${b}`,
    "const v0 = {}",
    "v36",
  ],
  [
    "factories",
    (index: number, a: number, b: number) =>
      `function v${index}() { return flag ? v${a}() : v${b}() }`,
    "function v0() { return {} }",
    "v36()",
  ],
  [
    "function values",
    (index: number, a: number, b: number) => `const v${index} = flag ? v${a} : v${b}`,
    "const v0 = () => true",
    "v36",
  ],
])("proves an argument whose branches share earlier %s", async (_, step, first, argument) => {
  const steps = Array.from({ length: 36 }, (_, index) =>
    step(index + 1, index, Math.max(0, index - 1)),
  );
  const source = ["export {}", first, ...steps, "function use(x = {}) { return x }"];
  expect(await lines(noDeadParameterDefault, [...source, `use(${argument})`].join("\n"))).toEqual([
    39,
  ]);
});

test("reads a cycle between a function and its value the same in any call order", async () => {
  const source = (...calls: string[]) => `export {}
const held = get()
const alias = held
const self = () => alias
function get() { return self }
function use(x = {}) { return x }
${calls.join("\n")}
`;
  expect(await lines(noDeadParameterDefault, source("use(held)"))).toEqual([6]);
  expect(await lines(noDeadParameterDefault, source("use(self())", "use(held)"))).toEqual([]);
  expect(await lines(noDeadParameterDefault, source("use(held)", "use(self())"))).toEqual([]);
  expect(
    await lines(noDeadParameterDefault, source("use(held)", "use(alias)", "use(self())")),
  ).toEqual([]);
});

test("keeps defaults when the argument is a mutable namespace export", async () => {
  const source = `export namespace API {
  export let value: number | undefined = 1
  function read(value = 0) { return value }
  export function run() { return read(value) }
}
API.value = undefined
API.run()
`;
  expect(await lines(noDeadParameterDefault, source)).toEqual([]);
});

test.each(["let", "const"])(
  "keeps defaults for directly exported CommonJS %s arguments",
  async (kind) => {
    const result = await strict.run({
      rule: noDeadParameterDefault,
      files: {
        "src/state.cts": `export ${kind} value: number | undefined = 1
function read(value = 0) { return value }
export function run() { return read(value) }`,
        "src/consumer.cjs": `const state = require("./state.cjs")
state.value = undefined
state.run()`,
      },
    });
    expect(result.diagnostics).toEqual([]);
  },
);

test("keeps defaults when another script can change the argument", async () => {
  const result = await strict.run({
    rule: noDeadParameterDefault,
    files: {
      "src/index.ts": `let value: number | undefined = 1
function run() {
  function read(value = 0) { return value }
  return read(value)
}`,
      "src/consumer.ts": "value = undefined; run()",
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test("keeps cached default reports after an unrelated function body changes", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-caller-cache-"));
  try {
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
    writeFileSync(
      join(root, "reader.ts"),
      "function read(n = 0) { return n }\nexport function pass(value = 1) { return read(value) }",
    );
    const unrelated = join(root, "unrelated.ts");
    writeFileSync(unrelated, "export function unrelated() { return 1 }");
    const rules = noDeadParameterDefault.meta.id;
    const options = {
      root,
      framework: "vite" as const,
      rules,
      config: { rules: { [rules]: "warn" as const } },
      cache: true,
      profile: true,
    };
    expect((await runViteDoctor(options)).diagnostics).toHaveLength(1);

    writeFileSync(unrelated, "export function unrelated() { return 200 }");
    const edited = await runViteDoctor(options);
    expect(edited.diagnostics).toHaveLength(1);
    expect(edited.ruleTimings?.find((timing) => timing.rule === rules)?.files).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a call that omits the argument keeps the default", async () => {
  expect(
    await lines(noDeadParameterDefault, clone("clone({}, memo, new WeakMap())", "clone({}, memo)")),
  ).toEqual([6]);
});

test.each([
  ["an explicit undefined", clone("clone({}, undefined, undefined)", "clone({}, undefined, memo)")],
  ["a void expression", clone("clone({}, void 0, void 0)")],
  [
    "a name that may be undefined",
    `function pick(memo?: WeakMap<object, unknown>) { return clone({}, memo, memo) }
export const go = () => pick()
function clone(value: unknown, memo = new WeakMap<object, unknown>(), active = new WeakMap<object, unknown>()) { return [value, memo, active] }
`,
  ],
  [
    "a binding that is reassigned",
    `let memo: WeakMap<object, unknown> | undefined = new WeakMap()
export const reset = () => { memo = undefined }
function clone(value: unknown, store = new WeakMap<object, unknown>()) { return [value, store] }
export const go = () => clone({}, memo)
`,
  ],
  [
    "a call with a spread",
    `function clone(value: unknown, memo = new Map()) { return [value, memo] }
export const go = (args: [unknown, Map<unknown, unknown>]) => [clone(1, new Map()), clone(...args)]
`,
  ],
  [
    "a binding reassigned through a type assertion",
    `export {}
let value: number | undefined = 1
;(value as number | undefined) = undefined
function read(param = 0) { return param }
read(value)
`,
  ],
  [
    "a function read as a value",
    `function clone(value: unknown, memo = new Map()) { return [value, memo] }
export const go = (items: unknown[]) => items.map(clone)
export const once = () => clone(1, new Map())
`,
  ],
  [
    "a function bound with call",
    `function clone(value: unknown, memo = new Map()) { return [value, memo] }
export const go = () => clone.call(undefined, 1, new Map())
`,
  ],
  [
    "an exported function",
    `export function clone(value: unknown, memo = new Map()) { return [value, memo] }
clone(1, new Map())
`,
  ],
  [
    "a function exported by name",
    `function clone(value: unknown, memo = new Map()) { return [value, memo] }
clone(1, new Map())
export { clone as copy }
`,
  ],
  [
    "a function with no call",
    `function clone(value: unknown, memo = new Map()) { return [value, memo] }
`,
  ],
  [
    "a function whose only caller never runs",
    `function clone(value: unknown, memo = new Map()) { return [value, memo] }
function unused() { return clone(1, new Map()) }
`,
  ],
  [
    "a function that only calls itself",
    `function clone(value: unknown, memo = new Map()): unknown { return clone(value, new Map()) }
`,
  ],
  [
    "an overloaded function",
    `function clone(value: string, memo: Map<unknown, unknown>): string
function clone(value: number, memo?: Map<unknown, unknown>): number
function clone(value: unknown, memo = new Map()) { return [value, memo] }
export const go = () => clone("a", new Map())
`,
  ],
  [
    "a function with a this parameter",
    `function clone(this: Window, value: unknown, memo = new Map()) { return [value, memo] }
export const go = () => clone.call(window, 1, new Map())
export const once = () => clone(1, new Map())
`,
  ],
  [
    "a result that may be undefined",
    `function find(): Map<unknown, unknown> | undefined { return undefined }
function clone(value: unknown, memo = new Map()) { return [value, memo] }
export const go = () => clone(1, find())
`,
  ],
])("keeps the default for %s", async (_name, source) => {
  expect(await lines(noDeadParameterDefault, source)).toEqual([]);
});

test("a declared type is not proof even with strict null checks", async () => {
  const source = `function clone(value: unknown, memo = new Map<unknown, unknown>()) { return [value, memo] }
export function go(memo: Map<unknown, unknown>) { return clone(1, memo) }
`;
  expect(await lines(noDeadParameterDefault, source, strict)).toEqual([]);
  expect(await lines(noDeadParameterDefault, source, loose)).toEqual([]);
});

test("reports an option no call passes (Doctor auto-import-edges.ts:422)", async () => {
  const source = `function addEdge(name: string, requiresVerbatimModuleSyntax = false, possible = false, trace?: string) {
  return [name, requiresVerbatimModuleSyntax, possible, trace]
}
export function collect() {
  addEdge("a")
  addEdge("b")
}
`;
  expect(await lines(noUnpassedParameter, source)).toEqual([1, 1, 1]);
});

test("one call that passes the option keeps it", async () => {
  const source = `function addEdge(name: string, possible = false) { return [name, possible] }
export function collect() {
  addEdge("a")
  addEdge("b", true)
}
`;
  expect(await lines(noUnpassedParameter, source)).toEqual([]);
});

test.each([
  { rule: noDeadParameterDefault, call: "read(1)", other: "read()" },
  { rule: noUnpassedParameter, call: "read()", other: "read(1)" },
])(
  "keeps script globals open despite a namespace export ($rule.meta.id)",
  async ({ rule, call, other }) => {
    const result = await strict.run({
      rule,
      files: {
        "src/index.ts": `namespace Settings { export const enabled = true }
function read(value = 0) { return value }
${call}
`,
        "src/other.ts": other,
      },
    });
    expect(result.diagnostics).toEqual([]);
  },
);

test.each([
  [
    "a spread call",
    `function addEdge(name: string, possible = false) { return [name, possible] }
export const go = (args: [string]) => [addEdge("a"), addEdge(...args)]
`,
  ],
  [
    "a function read as a value",
    `function addEdge(name: string, possible = false) { return [name, possible] }
export const go = (names: string[]) => [addEdge("a"), names.map(addEdge)]
`,
  ],
  [
    "an exported function",
    `export function addEdge(name: string, possible = false) { return [name, possible] }
addEdge("a")
`,
  ],
  ["no call", `function addEdge(name: string, possible = false) { return [name, possible] }\n`],
  [
    "a recursive call that passes it",
    `function walk(node: object, seen = new Set<object>()): number {
  if (seen.has(node)) return 0
  seen.add(node)
  return walk(node, seen)
}
export const go = () => walk({})
`,
  ],
  [
    "a call in code that never runs",
    `function addEdge(name: string, possible = false) { return [name, possible] }
function unused() { return addEdge("a", true) }
export const go = () => addEdge("b")
`,
  ],
])("does not report an unpassed option behind %s", async (_name, source) => {
  expect(await lines(noUnpassedParameter, source)).toEqual([]);
});

test("follows a const arrow function and skips a method", async () => {
  const source = `const addEdge = (name: string, possible = false) => [name, possible]
export const go = () => addEdge("a")
export class Graph {
  add(name: string, possible = false) { return [name, possible] }
  run() { return this.add("a") }
}
`;
  expect(await lines(noUnpassedParameter, source)).toEqual([1]);
});

test.each([
  [
    "a wrapped exported arrow",
    "export const read = ((n = 0) => n) satisfies (n?: number) => number",
    "read",
  ],
  [
    "an exported namespace member",
    "export namespace API { export function read(n = 0) { return n } __CALL__ }",
    "API.read",
  ],
] as const)("keeps caller sets open for %s", async (_name, declaration, imported) => {
  for (const [rule, local, external] of [
    [noDeadParameterDefault, "read(1)", "read()"],
    [noUnpassedParameter, "read()", "read(1)"],
  ] as const) {
    const source = declaration.includes("__CALL__")
      ? declaration.replace("__CALL__", local)
      : `${declaration}\n${local}`;
    const name = imported.split(".")[0];
    const result = await strict.run({
      rule,
      files: {
        "src/index.ts": source,
        "src/consumer.ts": `import { ${name} } from './index'; ${external.replace("read", imported)}`,
      },
    });
    expect(result.diagnostics).toEqual([]);
  }
});

test.each([
  ["a switch discriminant", "switch (CALL) { default: const read = 2; console.log(read) }"],
  [
    "a parameter initializer outside the body var scope",
    "function start(value = CALL) { var read = 2; return value + read } start(undefined)",
  ],
  [
    "a function containing a static block with a local var",
    "function start() { class Example { static { var read = 2; console.log(read) } } return [Example, CALL] } start()",
  ],
])("counts calls in %s", async (_name, source) => {
  const declaration = "export {}; function read(n = 0) { return n }";
  expect(
    await lines(
      noDeadParameterDefault,
      `${declaration} read(1); ${source.replace("CALL", "read()")}`,
    ),
  ).toEqual([]);
  expect(
    await lines(noUnpassedParameter, `${declaration} read(); ${source.replace("CALL", "read(1)")}`),
  ).toEqual([]);
});

test("only describes argument omission and preserves binding semantics in the suggestion", async () => {
  const { diagnostics } = await strict.run({
    rule: noUnpassedParameter,
    files: {
      "src/index.ts": `export {};
function read(values = new Set<number>(), value?: number) {
  value = 2;
  values.add(value);
  return values.has(value);
}
read();`,
    },
  });
  expect(diagnostics).toHaveLength(2);
  for (const diagnostic of diagnostics) {
    expect(diagnostic.message).toContain("receives no argument");
    expect(diagnostic.diagnostic.fix).toContain("once per call in the same order and scope");
    expect(diagnostic.diagnostic.fix).toContain("keep any later writes");
  }
});

test.each([noDeadParameterDefault, noUnpassedParameter])(
  "the documented examples trigger only on the invalid sample ($meta.id)",
  async (rule) => {
    const example = rule.meta.examples?.[0];
    expect(await lines(rule, example?.invalid ?? "")).toEqual([2]);
    expect(await lines(rule, example?.valid ?? "")).toEqual([]);
  },
);
