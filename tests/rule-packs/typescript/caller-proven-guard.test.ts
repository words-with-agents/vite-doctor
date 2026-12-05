import { afterAll, expect, test } from "vite-plus/test";
import { createProjectFixture } from "../../../src/core/testkit.js";
import { noCallerProvenGuard } from "../../../src/rule-packs/typescript/index.js";

const strict = createProjectFixture({
  framework: "vite",
  files: { "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }) },
});
afterAll(() => strict.dispose());

async function diagnostics(source: string) {
  const result = await strict.run({
    rule: noCallerProvenGuard,
    files: { "src/index.ts": source },
  });
  return result.diagnostics;
}

async function lines(source: string) {
  return (await diagnostics(source)).map((item) => item.range?.line);
}

test("reports an early return that every caller makes unreachable", async () => {
  const source = `function run(options: object | undefined) {
  if (options === undefined) return
  return options
}
export const a = () => run({})
export const b = () => run({ a: 1 })
`;
  expect(await lines(source)).toEqual([2]);
});

test("reports a null check, a typeof check and a negation", async () => {
  const source = `function run(a: object | null, b: object | undefined, c = {}) {
  if (a == null) throw new Error("a")
  if (typeof b === "undefined") { return }
  if (!c) return
  return [a, b, c]
}
export const go = () => run({}, {}, {})
`;
  expect(await lines(source)).toEqual([2, 3, 4]);
});

test("reports a fallback for a parameter every caller passes", async () => {
  const source = `function run(name: string | undefined, flags = {}) {
  return [name ?? "x", flags ?? {}]
}
export const go = () => [run("a", {}), run("b", { on: true })]
`;
  expect(await lines(source)).toEqual([2, 2]);
});

test("a default proves a parameter and the guidance preserves omitted calls", async () => {
  const source = `function run(options: object | undefined = {}) {
  if (options == null) return
  return options
}
export const go = () => [run(), run({})]
`;
  const findings = await diagnostics(source);
  expect(findings.map((item) => item.range?.line)).toEqual([2]);
  expect(findings[0]?.message).toContain("values on entry");
  expect(findings[0]?.diagnostic.fix).toContain("Keep defaults that supply omitted arguments");
});

test("fallback guidance accounts for the nullable declared type", async () => {
  const findings = await diagnostics(`function run(name?: string) {
  return (name ?? "").trim()
}
export const used = run("a")`);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.diagnostic.fix).toContain("Narrow its type if needed");
});

test.each([
  [
    "an argument with only a declared type as evidence",
    `function run(name?: string) { return name ?? "x" }
export const use = (name: string) => run(name)`,
  ],
  [
    "a parenthesized exported arrow",
    `export const run = ((name?: string) => name ?? "x")
export const used = run("a")`,
  ],
  [
    "an exported arrow wrapped in satisfies",
    `export const run = ((name?: string) => name ?? "x") satisfies (name?: string) => string
export const used = run("a")`,
  ],
  [
    "an exported namespace member",
    `export namespace API {
  export function run(name?: string) { return name ?? "x" }
  export const used = run("a")
}`,
  ],
  [
    "an initialized var redeclaration of the parameter",
    `function run(name: string | undefined) {
  var name: string | undefined = undefined
  return name ?? "x"
}
export const used = run("a")`,
  ],
  [
    "an assertion on the assignment target",
    `function run(name: string | undefined) {
  (name as string | undefined) = undefined
  return name ?? "x"
}
export const used = run("a")`,
  ],
  [
    "an argument reassigned through an assertion before the call",
    `function run(name?: string) { return name ?? "x" }
let name: string | undefined = "a"
;(name as string | undefined) = undefined
export const used = run(name)`,
  ],
  [
    "an explicit undefined",
    `function run(options: object | undefined) { if (options === undefined) return; return options }
export const go = () => [run({}), run(undefined)]
`,
  ],
  [
    "a call that omits the argument",
    `function run(options?: object) { if (options === undefined) return; return options }
export const go = () => [run({}), run()]
`,
  ],
  [
    "a name that may be undefined",
    `function run(options: object | undefined) { if (options === undefined) return; return options }
export const go = (value?: object) => run(value)
`,
  ],
  [
    "a guard after a write to the parameter",
    `function run(options: object | undefined) {
  options = Math.random() > 0.5 ? undefined : options
  if (options === undefined) return
  return options
}
export const go = () => run({})
`,
  ],
  [
    "an exported function",
    `export function run(options: object | undefined) { if (options === undefined) return; return options }
run({})
`,
  ],
  [
    "a function passed as a value",
    `function run(options: object | undefined) { if (options === undefined) return; return options }
export const go = (items: object[]) => [run({}), items.map(run)]
`,
  ],
  [
    "a spread call",
    `function run(options: object | undefined) { if (options === undefined) return; return options }
export const go = (args: [object]) => [run({}), run(...args)]
`,
  ],
  [
    "a function with no call",
    `function run(options: object | undefined) { if (options === undefined) return; return options }
`,
  ],
  [
    "a guard that does something other than leave",
    `function run(options: object | undefined) {
  if (options === undefined) console.log("none")
  return options
}
export const go = () => run({})
`,
  ],
  [
    "a check on another parameter",
    `function run(options: object | undefined, extra: object | undefined) {
  if (options === undefined || extra === undefined) return
  return [options, extra]
}
export const go = () => run({}, undefined)
`,
  ],
  [
    "a falsy check that a defined argument can still match",
    `function run(options: object | undefined, count: number) {
  if (!count) return
  return options
}
export const go = () => [run({}, 1), run({}, 0)]
`,
  ],
])("keeps the guard behind %s", async (_name, source) => {
  expect(await lines(source)).toEqual([]);
});
