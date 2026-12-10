import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  noTryThatCannotThrow,
  noWideConstantCatch,
  requireCatchReason,
} from "../../../src/rule-packs/typescript/index.ts";

async function run(rule: typeof noTryThatCannotThrow, source: string) {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [rule],
    files: { "src/state.ts": source },
  });
  return result.diagnostics.map(({ code, range }) => [code, range?.line]);
}

// Reads and parses one state file in a single try: the bounded recovery all three Rules accept.
const boundedRecovery = `import { readFileSync } from "node:fs"
import { isState } from "./is-state"
export function readState(path: string) {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    return isState(value) ? value : undefined
  } catch {
    return undefined
  }
}
`;

const wide = "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()";

describe("TS0031", () => {
  test.each([
    ["an inner try with its own catch", `try { ${wide} } catch {}`],
    [
      "deferred instance fields",
      `class Example { ${Array.from({ length: 10 }, (_, index) => `field${index} = work();`).join(" ")} }`,
    ],
    [
      "eight calls and an awaited optional call",
      "a(); b(); c(); d(); e(); f(); g(); h(); await client?.load()",
    ],
    [
      "eight calls and an awaited import",
      "a(); b(); c(); d(); e(); f(); g(); h(); await import('./plugin')",
    ],
  ])("does not reach the threshold with %s", async (_, body) => {
    expect(
      await run(
        noWideConstantCatch,
        `async function load() { try { ${body} } catch { return false } }`,
      ),
    ).toEqual([]);
  });

  test.each([
    [
      "an inner catch and finally",
      "try {} catch { a(); b(); c(); d(); e() } finally { f(); g(); h(); i(); j() }",
    ],
    ["an inner try with only a finally", `try { ${wide} } finally {}`],
    [
      "class definition-time expressions",
      `class Example extends base() { [key()] = deferred(); static value = init(); static { a(); b(); c(); d(); e(); f(); g() } }`,
    ],
    [
      "nine calls and an awaited optional call",
      "a(); b(); c(); d(); e(); f(); g(); h(); i(); await client?.load()",
    ],
  ])("includes operations from %s", async (_, body) => {
    expect(
      await run(
        noWideConstantCatch,
        `async function load() { try { ${body} } catch { return false } }`,
      ),
    ).toEqual([["TS0031", 1]]);
  });

  test("does not treat a throwing unary plus as a constant fallback", async () => {
    expect(
      await run(
        noWideConstantCatch,
        `function load() { try { ${wide} } catch { return +(1n as any) } }`,
      ),
    ).toEqual([]);
  });

  test("the published example crosses the threshold only before the repair", async () => {
    const example = noWideConstantCatch.meta.examples?.[0];
    if (!example?.invalid || !example.valid) throw new Error("Expected a before and after example");
    expect(await run(noWideConstantCatch, example.invalid)).toHaveLength(1);
    expect(await run(noWideConstantCatch, example.valid)).toEqual([]);
  });

  test("accepts bounded recovery around a read and a parse", async () => {
    expect(await run(noWideConstantCatch, boundedRecovery)).toEqual([]);
    expect(await run(noTryThatCannotThrow, boundedRecovery)).toEqual([]);
    expect(await run(requireCatchReason, boundedRecovery)).toEqual([]);
  });

  test("reports a wide try whose catch returns a constant and names the calls", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      rules: [noWideConstantCatch],
      files: {
        "src/load.ts": `export function load(path: string) {
  try {
    const file = readConfigFile(path)
    const config = parseConfig(file)
    applyDefaults(config)
    registerWatchers(config)
    const merged = mergeLayers(config, readLayers(path))
    emitChange(merged)
    checkVersion(merged)
    saveSnapshot(merged)
    return validate(merged)
  } catch {
    return false
  }
}
`,
      },
    });
    expect(result.diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
      ["TS0031", 12],
    ]);
    const [diagnostic] = result.diagnostics;
    expect(diagnostic?.why).toContain("returns `false`");
    expect(diagnostic?.why).toContain("10 operations");
    expect(diagnostic?.why).toContain("`readConfigFile`");
  });

  test.each([
    ["null", "return null"],
    ["an empty array", "return []"],
    ["an empty object", "return {}"],
    ["undefined", "return undefined"],
    ["a bare return", "return"],
    ["a string", 'return "none"'],
    ["a negative number", "return -1"],
    ["a constant array", 'return ["a", 1]'],
    ["a constant with a cast", "return [] as string[]"],
  ])("reports a catch that returns %s", async (_, statement) => {
    const source = `export function f() {
  try {
    a(); b(); c(); d(); e(); f(); g(); h(); i(); j()
  } catch {
    ${statement}
  }
}`;
    expect(await run(noWideConstantCatch, source)).toEqual([["TS0031", 4]]);
  });

  test.each([
    ["a try with nine operations", "a(); b(); c(); d(); e(); f(); g(); h(); i()", "return false"],
    [
      "a catch that reads the error",
      "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()",
      "return String(error)",
    ],
    ["a catch that rethrows", "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()", "throw error"],
    [
      "a catch that logs first",
      "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()",
      "log(error); return false",
    ],
    [
      "a catch that returns a computed value",
      "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()",
      "return fallback()",
    ],
    [
      "a catch that returns a variable",
      "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()",
      "return undefined2",
    ],
    [
      "a catch that returns a spread",
      "a(); b(); c(); d(); e(); f(); g(); h(); i(); j()",
      "return [...rest]",
    ],
    [
      "calls inside a nested function",
      "const f = () => { a(); b(); c(); d(); e(); f(); g(); h(); i(); j() }",
      "return 0",
    ],
  ])("does not report %s", async (_, body, handler) => {
    const source = `export function f(rest: number[]) {
  const undefined2 = 1
  try {
    ${body}
  } catch (error) {
    ${handler}
  }
}`;
    expect(await run(noWideConstantCatch, source)).toEqual([]);
  });

  test.each(["{ message }", "[first]", "{ message = recover() }"])(
    "does not report a constant fallback with catch binding %s",
    async (binding) => {
      expect(
        await run(
          noWideConstantCatch,
          `function load() { try { ${wide} } catch (${binding}) { return false } }`,
        ),
      ).toEqual([]);
    },
  );

  test("reports a constant fallback with a plain catch binding", async () => {
    expect(
      await run(
        noWideConstantCatch,
        `function load() { try { ${wide} } catch (error) { return false } }`,
      ),
    ).toEqual([["TS0031", 1]]);
  });

  test("reads undefined as a constant only when it is not shadowed", async () => {
    const source = (shadow: string) => `export function f(undefined: number) {
  ${shadow}
  try {
    a(); b(); c(); d(); e(); f(); g(); h(); i(); j()
  } catch {
    return undefined
  }
}`;
    expect(await run(noWideConstantCatch, source(""))).toEqual([]);
    expect(await run(noWideConstantCatch, source("").replace("undefined: number", ""))).toEqual([
      ["TS0031", 5],
    ]);
  });
});

describe("TS0032", () => {
  test.each([
    [
      "a lexical read from a different switch case",
      `function f(mode: number) { switch (mode) { case 0: const value = 1; return value; case 1: try { return value } catch { return 2 } } }`,
    ],
    [
      "a lexical write from a different switch case",
      `function f(mode: number) { switch (mode) { case 0: let value = 1; return value; case 1: try { value = 2 } catch {} } }`,
    ],
    [
      "an ambient binding",
      "declare const FEATURE_FLAG: boolean; try { if (FEATURE_FLAG) {} } catch {}",
    ],
    [
      "a loop binding used before the loop body",
      "for (const value of class { static { try { value } catch {} } }) {}",
    ],
    [
      "a later parameter read during default initialization",
      "function make(value = class { static { try { later } catch {} } }, later = 1) { return value }",
    ],
    [
      "a later parameter write during default initialization",
      "function make(value = class { static { try { later = 2 } catch {} } }, later = 1) { return value }",
    ],
    [
      "an async generator return with implicit await",
      "async function* read(p: Promise<number>) { try { return p } catch { return 0 } }",
    ],
  ])("does not prove safe %s", async (_, source) => {
    expect(await run(noTryThatCannotThrow, source)).toEqual([]);
  });

  test.each([
    [
      "a declaration in the same switch case",
      "function f(mode: number) { switch (mode) { case 0: const value = 1; try { return value } catch {} } }",
    ],
    ["a bare async generator return", "async function* read() { try { return } catch {} }"],
    ["a primitive async generator return", "async function* read() { try { return 1 } catch {} }"],
    ["an exported declaration", "export const value = 1; try { const copy = value } catch {}"],
  ])("proves safe %s", async (_, source) => {
    expect(await run(noTryThatCannotThrow, source)).toEqual([["TS0032", 1]]);
  });

  test.each([
    ["a literal return", "return 1"],
    ["an empty block", ""],
    ["a negation of a parameter", "return !flag"],
    ["a comparison of parameters", "return flag === other"],
    ["a typeof check", "return typeof flag === 'boolean'"],
    ["a declaration used after it", "const value = [1, 'a', { ok: true }]; return value"],
    ["a function value", "const run = () => work(); return run"],
    ["a conditional over parameters", "return flag ? other : 0"],
    ["an assignment to a let declared before", "outer = !flag"],
    ["a logical chain of literals", "return flag && other || 'x'"],
    ["a nested if", "if (flag) { return 1 } else { return 2 }"],
  ])("reports a try with %s", async (_, body) => {
    const source = `export function f(flag: boolean, other: boolean) {
  let outer = true
  try {
    ${body}
  } catch {
    return false
  }
}`;
    expect(await run(noTryThatCannotThrow, source)).toEqual([["TS0032", 5]]);
  });

  test.each([
    ["a call", "return work()"],
    ["a property read", "return flag.value"],
    ["an index read", "return list[0]"],
    ["a new expression", "return new Map()"],
    ["a loose comparison", "return flag == other"],
    ["an addition", "return flag + other"],
    ["a template with a hole", "return `${flag}`"],
    ["an await", "return await flag"],
    ["a throw", "throw new Error('x')"],
    ["a spread", "return [...list]"],
    ["a destructuring declaration", "const { a } = flag; return a"],
    ["an assignment to a const", "fixed = 1"],
    ["an assignment to a property", "list.length = 0"],
    ["an update expression", "outer++"],
    ["a name declared after the try", "return later"],
    ["a name initialized by itself", "const a = a; return a"],
    ["an imported name", "return imported"],
    ["a name declared outside the function", "return topLevel"],
    ["a computed key", "return { [flag]: 1 }"],
    ["a loop", "for (const item of list) {}"],
    ["a delete", "delete flag"],
  ])("does not report a try with %s", async (_, body) => {
    const source = `import { imported } from "./imported"
const topLevel = 1
export async function f(flag: any, other: boolean, list: number[]) {
  let outer = true
  const fixed = 0
  try {
    ${body}
  } catch {
    return false
  }
  let later = 1
}`;
    expect(await run(noTryThatCannotThrow, source)).toEqual([]);
  });

  test("ignores a try without a catch", async () => {
    expect(await run(noTryThatCannotThrow, `try { cleanup = 1 } finally { done = true }`)).toEqual(
      [],
    );
  });

  test("accepts a module-level declaration read at module level", async () => {
    const source = `const value = 1
try {
  const copy = value
} catch {}
`;
    expect(await run(noTryThatCannotThrow, source)).toEqual([["TS0032", 4]]);
  });

  test("explains that the catch never runs", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      rules: [noTryThatCannotThrow],
      files: { "src/a.ts": `try { 1 } catch { 2 }\n` },
    });
    const [diagnostic] = result.diagnostics;
    expect(diagnostic?.why).toContain("never runs");
    expect(diagnostic?.suggestion).toContain("Remove the try");
    expect(diagnostic?.suggestion).toContain("keep the original block");
  });

  test("recommends keeping the finally block", async () => {
    const result = await runProjectFixture({
      framework: "vite",
      rules: [noTryThatCannotThrow],
      files: {
        "src/a.ts": "function f() { try { return 1 } catch { return 2 } finally { cleanup() } }",
      },
    });
    expect(result.diagnostics[0]?.suggestion).toBe(
      "Remove only the catch; keep the try and finally blocks.",
    );
  });
});

describe("TS0033", () => {
  test("does not use a comment in a following finally as the reason", async () => {
    expect(
      await run(requireCatchReason, "try { work() } catch {} finally { /* Cleanup. */ cleanup() }"),
    ).toEqual([["TS0033", 1]]);
  });

  test.each([
    ["an empty catch", "catch {}"],
    ["an empty catch with a binding", "catch (error) {}"],
    ["an empty catch whose block has a blank line", "catch {\n\n}"],
  ])("reports %s", async (_, handler) => {
    expect(await run(requireCatchReason, `try {\n  work()\n} ${handler}\n`)).toEqual([
      ["TS0033", 3],
    ]);
  });

  test.each([
    ["a comment in the block", "catch {\n  // Already gone.\n}"],
    ["a block comment in the block", "catch {\n  /* Already gone. */\n}"],
    ["a comment after the brace", "catch {} // Already gone."],
    ["a comment on the catch line", "catch { // Already gone.\n}"],
    ["a statement in the block", "catch (error) {\n  log(error)\n}"],
    ["a return", "catch {\n  return\n}"],
  ])("does not report %s", async (_, handler) => {
    expect(await run(requireCatchReason, `try {\n  work()\n} ${handler}\n`)).toEqual([]);
  });

  test("does not take a comment on the next line as the reason", async () => {
    expect(
      await run(requireCatchReason, `try {\n  work()\n} catch {}\n// Unrelated note.\n`),
    ).toEqual([["TS0033", 3]]);
  });
});
