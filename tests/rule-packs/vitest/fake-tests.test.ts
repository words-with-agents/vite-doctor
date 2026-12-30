import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vite-plus/test";
import type { RuleContext } from "../../../src/core/index.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  noAssertionlessTest,
  noSelfFulfillingExpect,
} from "../../../src/rule-packs/vitest/index.ts";
import { mayRegisterTests } from "../../../src/rule-packs/vitest/test-calls.ts";

async function codes(source: string, extra: Record<string, string> = {}) {
  const result = await runProjectFixture({
    dependencies: { vitest: "^3.0.0" },
    rules: [noAssertionlessTest, noSelfFulfillingExpect],
    files: {
      "src/a.test.ts": `import { expect, test, it, assert } from 'vitest'\n${source}\n`,
      ...extra,
    },
  });
  return result.diagnostics.map((diagnostic) => diagnostic.code).sort();
}

describe("VITEST0003 assertionless tests", () => {
  test("reports tests with no assertion, including each, concurrent and for forms", async () => {
    expect(
      await codes(`
test('a', () => { const x = 1 + 2; console.log(x) })
it('b', () => {})
test.concurrent('c', () => { run() })
test.each([1, 2])('d %s', (n) => { console.log(n) })
test.for([1])('e', ([n]) => { console.log(n) })
it.only('f', () => { console.log(1) })
`),
    ).toEqual(Array(6).fill("VITEST0003"));
  });

  test("accepts expect, assert, soft, assertions, expectTypeOf and snapshots", async () => {
    expect(
      await codes(`
import { expectTypeOf } from 'vitest'
test('a', () => { expect(1).toBe(1) })
test('b', () => { expect.assertions(0) })
test('c', () => { assert.equal(1, 1) })
test('d', () => { assertIsOk(1) })
test('e', () => { expectTypeOf(1).toBeNumber() })
test('f', () => { expect(x).toMatchSnapshot() })
test('g', async () => { await expect(p).rejects.toThrow() })
test('h', async ({ expect }) => { expect.soft(1).toBe(1) })
test('i', async () => { await vi.waitFor(() => expect(x).toBe(1)) })
`),
    ).not.toContain("VITEST0003");
  });

  test("follows a same-file helper one level and trusts imported helpers", async () => {
    expect(
      await codes(`
import { checkTotals, prepare } from './helpers'
function verify(n) { expect(n).toBe(1) }
const quiet = (n) => { console.log(n) }
function nested(n) { verify(n) }
test('local helper', () => { verify(1) })
test('imported checker', () => { checkTotals(1) })
test('imported statement', () => { prepare() })
test('helper that does not assert', () => { quiet(1) })
test('two levels deep', () => { nested(1) })
`),
    ).toEqual(["VITEST0003", "VITEST0003"]);
  });

  test("stays quiet for todo, skip, one awaited call, done callbacks and hook assertions", async () => {
    expect(
      await codes(`
test.todo('a')
test.skip('b', () => { console.log(1) })
test('c', async () => { await run() })
test('d', (done) => { setTimeout(done, 1) })
`),
    ).toEqual([]);
    expect(
      await codes(`
import { afterEach } from 'vitest'
afterEach(() => { expect(leaks()).toEqual([]) })
test('e', () => { run() })
`),
    ).toEqual([]);
  });

  test("limits hook assertions to tests in the same suite and its children", async () => {
    expect(
      await codes(`
import { describe as group, afterEach } from 'vitest'
import * as v from 'vitest'
const runTest = () => { run() }
group('resource', () => {
  test('dispose', runTest)
  group('nested', () => { test('dispose nested', runTest) })
  afterEach(() => { expect(leaks()).toEqual([]) })
})
v.suite('other', () => {
  v.afterAll(() => { expect(leaks()).toEqual([]) })
  test('dispose', runTest)
})
group('sibling', () => { test('uncovered', runTest) })
`),
    ).toEqual(["VITEST0003"]);
  });

  test("skips disabled suites without hiding a second, active registration", async () => {
    expect(
      await codes(`
import { describe, suite } from 'vitest'
describe.skip('disabled', () => { test('a', () => {}) })
suite.skipIf(true)('conditional', () => { test('b', () => {}) })
describe('options', { skip: true }, () => { test('c', () => {}) })
const shared = () => { test('d', () => {}) }
describe('enabled', shared)
describe.skip('also disabled', shared)
`),
    ).toEqual(["VITEST0003"]);
  });

  test("checks a skipped suite callback when it also registers tests directly", async () => {
    const source = `
import { describe } from 'vitest'
const register = () => { test('uncovered', () => {}) }
describe.skip('skip', register)
`;
    expect(await codes(source)).toEqual([]);
    for (const call of ["register()", "register!()", "(register as () => void)()"])
      expect(await codes(source + ";" + call)).toEqual(["VITEST0003"]);
  });

  test("follows each registration of a named child through its parent suites", async () => {
    const source = `
import { afterEach, describe } from 'vitest'
function child() { test('a', () => {}) }
describe.skip('skipped', () => { describe('inner', child) })
describe('covered', () => {
  afterEach(() => { expect(leaks()).toEqual([]) })
  describe('inner', child)
})
`;
    expect(await codes(source)).toEqual([]);
    expect(await codes(source + "describe('uncovered', child)")).toEqual(["VITEST0003"]);
  });

  test("stays quiet for type tests, awaited setup calls and helpers destructured from a call", async () => {
    expect(
      await codes("", {
        "src/types.test-d.ts": "import { test } from 'vitest'\ntest('a', () => { run() })\n",
      }),
    ).toEqual([]);
    expect(
      await codes(`
test('setup then one awaited call', async () => {
  const input = build()
  await run(input)
})
describe('rules', () => {
  const { valid, invalid } = tester('term')
  test('a', async () => { await valid('x'); invalid('y') })
  const nuxt = tester('nuxt')
  test('b', async () => { await nuxt.valid('x') })
  test('c', async () => { await gate; done2() })
  test('d', async () => { const list = make(); list.push(1) })
  test('e', async () => { const x = 1; await Promise.resolve(x); log(x) })
})
`),
    ).toEqual(["VITEST0003", "VITEST0003"]);
  });

  test("skips tests registered inside inline, named, shared and disabled test callbacks", async () => {
    expect(
      await codes(`
function named() { test('in named', () => { console.log(1) }) }
test('named', named)
const shared = () => { describe('group', () => { test('in shared', () => { console.log(1) }) }) }
test('shared once', shared)
test('shared twice', shared)
test.skip('disabled', () => { test('in disabled', () => { console.log(1) }) })
test('inline', () => { [1].forEach(() => { test('in inline', () => { console.log(1) }) }) })
`),
    ).toEqual([]);
    expect(
      await codes(`
function helper() { test('in helper', () => { console.log(1) }) }
helper()
test.skip('later', () => { test('in later', () => { console.log(1) }) })
`),
    ).toEqual(["VITEST0003"]);
  });

  test("stays quiet for type tests, throws, outer state writes and nested tests", async () => {
    expect(
      await codes(`
const seen = []
test('a', () => { // @ts-expect-error wrong
  run(1) })
test('type assertion', () => { const result = run() satisfies string })
test('b', () => { if (bad()) throw new Error('x') })
test('c', () => { seen.push(1) })
test('state assignment', () => { seen[0] = 2 })
test('throw from catch', () => { try { run() } catch (error) { throw error } })
test('d', () => { expect(() => { test('inner', () => { run() }) }).toThrow() })
test('e', () => { const local = []; local.push(1) })
`),
    ).toEqual(["VITEST0003"]);
  });

  test("does not count teardown or scalar awaits as assertions", async () => {
    expect(
      await codes(`
afterEach(async () => { const cleanup = Promise.resolve(); await cleanup })
test('empty', () => {})
test('number literal', async () => { await 0 })
test('scalar binding', async () => { const value = 0; await value })
test('scalar alias', async () => { const value = 0; const alias = value; await alias })
test('mutable scalar', async () => { let value = 0; await value })
test('synchronization', async () => { const gate = Promise.resolve(); await gate })
test('synchronization alias', async () => { const gate = Promise.resolve(); const alias = gate; await alias })
`),
    ).toEqual(Array(5).fill("VITEST0003"));
  });

  test("preserves synchronization awaits supplied by a for-of loop", async () => {
    expect(
      await codes(`
const gates = [Promise.resolve()]
test('waits for gates', async () => { for (const gate of gates) await gate })
`),
    ).toEqual([]);
  });

  test.each([
    { body: "const cleanup = startCleanup(); await cleanup.finish()", expected: ["VITEST0003"] },
    { body: "const { finish } = startCleanup(); await finish()", expected: ["VITEST0003"] },
    {
      body: "const cleanup = startCleanup(); await cleanup.finish(); expect(leaks()).toBe(0)",
      expected: [],
    },
  ])("requires assertion evidence in teardown: $body", async ({ body, expected }) => {
    expect(
      await codes(`
import { afterEach } from 'vitest'
async function teardown() { ${body} }
afterEach(async () => { await teardown() })
test('empty', () => {})
`),
    ).toEqual(expected);
  });

  test("reports reads, strings, caught throws and uncalled callbacks", async () => {
    expect(
      await codes(`
const records = []
test('read', () => { records.slice() })
test('log', () => { console.log('satisfies expectType @ts-expect-error') })
test('caught', () => { try { throw new Error('x') } catch {} })
test('uncalled', () => { const later = () => { throw new Error('x') } })
`),
    ).toEqual(Array(4).fill("VITEST0003"));
  });

  test("treats waits, thrown helpers, Testing Library queries and Cypress chains as checks", async () => {
    expect(
      await codes(`
function checkTimers() { if (leaked()) throw new Error('leak') }
test('a', async () => { await vi.waitFor(() => ready()) })
test('b', async () => { await vi.waitUntil(() => ready()) })
test('c', () => { checkTimers(); advance() })
test('d', () => { const { getByText } = render(C); getByText('x') })
test('e', () => { screen.getByRole('button') })
test('f', () => { cy.visit('/'); cy.title().should('include', 'x') })
test('g', () => { render(C) })
test('h', () => { screen.queryByText('x') })
test('i', () => { advance() })
test('j', () => new Promise((resolve) => { store.on('x', (v) => { if (v === 1) resolve() }) }))
test('k', () => new Promise((resolve) => setTimeout(resolve, 10)))
`),
    ).toEqual(Array(4).fill("VITEST0003"));
  });

  test("counts an asynchronous check only when the test observes it", async () => {
    expect(
      await codes(`
test('a', async () => { vi.waitUntil(() => ready()) })
test('b', async () => { screen.findByText('x') })
test('c', async () => { new Promise((resolve) => { store.on('x', () => { if (ok()) resolve() }) }) })
test('d', async () => { await screen.findByText('x') })
test('e', () => { return new Promise((resolve) => { store.on('x', () => { if (ok()) resolve() }) }) })
`),
    ).toEqual(["VITEST0003", "VITEST0003", "VITEST0003"]);
    expect(
      await codes(`
import { afterEach } from 'vitest'
afterEach(() => { vi.waitUntil(() => true) })
test('empty', () => {})
`),
    ).toEqual(["VITEST0003"]);
  });

  test("counts returned aggregates and transparently wrapped checks", async () => {
    expect(
      await codes(`
test('returned waits', () => Promise.all([vi.waitUntil(() => ready()), vi.waitUntil(() => healthy())]))
test('wrapped wait', async () => { await (vi.waitFor(() => ready()) as Promise<void>); log() })
test('returned query', () => { return screen.findByText('x') })
test('awaited queries', async () => { await Promise.all([screen.findByText('x')]); log() })
`),
    ).toEqual([]);
  });

  test("does not credit detached aggregates, callbacks or imported queries", async () => {
    expect(
      await codes(`
import { findByText } from '@testing-library/dom'
test('floating aggregate', () => { Promise.all([vi.waitUntil(() => ready())]) })
test('floating callback', () => { setTimeout(async () => { await vi.waitFor(() => ready()) }, 0) })
test('floating imported query', () => { findByText(container, 'x') })
test('shadowed aggregate', () => { const Promise = { all: (values) => values.length }; return Promise.all([vi.waitUntil(() => ready())]) })
`),
    ).toEqual(Array(4).fill("VITEST0003"));
  });

  test("uses the body of local query-named helpers as assertion evidence", async () => {
    expect(
      await codes(`
function findById(id) { const result = lookup(id); expect(result.id).toBe(id); return result }
test('checked', () => { const result = findById('a'); console.log(result) })
`),
    ).toEqual([]);
    expect(
      await codes(`
async function findById(id) { const result = await lookup(id); expect(result.id).toBe(id); return result }
function getById(id) { return lookup(id) }
test('detached', () => { findById('a') })
test('awaited', async () => { await findById('a'); log() })
test('unchecked', () => { getById('a') })
`),
    ).toEqual(Array(2).fill("VITEST0003"));
  });

  test("distinguishes type assertions from ordinary type syntax", async () => {
    expect(
      await codes(`
import { expectTypeOf } from 'vitest'
test('a', () => { vi.fn<() => string>().mockReturnValue('a') })
test('b', () => { class Foo implements Mocked<Bar> { x = vi.fn() } })
test('c', () => { vi.fn().mockReturnValue('a') })
test('d', () => { const user = parse<User>('{}'); console.log(user) })
test('e', () => { expectTypeOf(vi.fn<() => string>()).toBeFunction() })
`),
    ).toEqual(Array(4).fill("VITEST0003"));
  });

  test("stays quiet for global writes and awaited calls after assignments", async () => {
    expect(
      await codes(`
test('global write', () => { process.stdout.write = () => true })
test('local setup', async () => { let input; input = '<b/>'; await click(input) })
`),
    ).toEqual([]);
  });

  test("ignores test and it that Vitest does not own", async () => {
    expect(
      await codes("", {
        "src/b.test.ts": "import { test } from 'node:test'\ntest('a', () => { run() })\n",
      }),
    ).toEqual([]);
  });

  test("recognizes Vitest assertion aliases and test context bindings", async () => {
    expect(
      await codes(`
import { expect as match } from 'vitest'
test('import', () => match(Math.sqrt(4)).toBe(2))
test.concurrent('destructured', ({ expect: check }) => check(Math.sqrt(4)).toBe(2))
test('context', (ctx) => ctx.expect(Math.sqrt(4)).toBe(2))
test.for([4])('parameterized', (input, { expect: check }) => check(Math.sqrt(input)).toBe(2))
test('shadowed', () => { const match = () => {}; match(2) })
`),
    ).toEqual(["VITEST0003"]);
  });

  test.each([
    ["import check from 'node:assert/strict'", "check.equal(sum(), 3)"],
    ["import * as check from 'assert'", "check.strict.equal(sum(), 3)"],
    ["import { strictEqual as equal } from 'node:assert'", "equal(sum(), 3)"],
    ["import { assert as check } from 'chai'", "check.equal(sum(), 3)"],
    ["import * as chai from 'chai'", "chai.assert.equal(sum(), 3)"],
  ])("recognizes external assertions from %s", async (declaration, assertion) => {
    expect(await codes(`${declaration}\ntest('sum', () => ${assertion})`)).toEqual([]);
  });

  test("recognizes external assertions in teardown hooks", async () => {
    expect(
      await codes(`
import { afterEach } from 'vitest'
import check from 'node:assert/strict'
afterEach(() => { check.equal(leaks(), 0) })
test('with teardown assertion', () => { run() })
`),
    ).toEqual([]);
  });

  test.each([
    [
      "import supertest from 'supertest'",
      "const request = supertest(app); await request.get('/idle').expect(204)",
    ],
    ["import request from 'supertest'", "await request(app).get('/idle').expect(204)"],
    ["import { agent as client } from 'supertest'", "await client(app).get('/idle').expect(204)"],
  ])("recognizes SuperTest teardown assertions from %s", async (declaration, assertion) => {
    expect(
      await codes(`
import { afterEach } from 'vitest'
${declaration}
afterEach(async () => { ${assertion} })
test('drains queue', () => { drainQueue() })
`),
    ).toEqual([]);
  });

  test("does not confuse an unrelated expect method with SuperTest", async () => {
    expect(
      await codes(`
import { afterEach } from 'vitest'
import createClient from './client'
afterEach(async () => { const client = createClient(); await client.get('/idle').expect(204) })
test('empty', () => {})
`),
    ).toEqual(["VITEST0003"]);
  });

  test("does not treat shadowed or unrelated assert objects as assertions", async () => {
    expect(
      await codes(`
import check from 'node:assert/strict'
import * as project from './project'
test('shadowed', () => { const check = project.assert; check.equal(sum(), 3) })
test('unrelated', () => { const assert = project.assert; assert.equal(sum(), 3) })
test('namespace member', () => project.assert.equal(sum(), 3))
`),
    ).toEqual(Array(3).fill("VITEST0003"));
  });

  test.each(["let", "var"])("follows stable %s function initializers", async (kind) => {
    expect(
      await codes(`
${kind} verify = () => expect(sum()).toBe(3)
test('local helper', () => { verify() })
`),
    ).toEqual([]);
    expect(
      await codes(`
${kind} empty = () => {}
test('empty callback', empty)
`),
    ).toEqual(["VITEST0003"]);
    expect(
      await codes(`
import { afterEach } from 'vitest'
${kind} verify = () => expect(leaks()).toBe(0)
afterEach(verify)
test('with teardown assertion', () => { run() })
`),
    ).toEqual([]);
  });

  test("does not follow a reassigned helper's initializer", async () => {
    expect(
      await codes(`
let verify = () => expect(sum()).toBe(3)
verify = () => {}
test('reassigned helper', () => { verify() })
`),
    ).toEqual(["VITEST0003"]);
  });

  test("resolves named callbacks and helpers in their own lexical scopes", async () => {
    expect(
      await codes(`
import { checkTotals } from './helpers'
function check() { expect(Math.sqrt(4)).toBe(2) }
function callback() { check() }
test('outer helper', () => check())
test('outer callback', callback)
describe('inner', () => {
  function check() {}
  function callback() {}
  test('inner helper', () => check())
  test('inner callback', callback)
  test('shadowed import', () => { const checkTotals = () => {}; checkTotals() })
})
`),
    ).toEqual(Array(3).fill("VITEST0003"));
  });

  test("selects handlers by position and excludes statically disabled tests", async () => {
    expect(
      await codes(`
const title = 'named title'
const options = { timeout: 1000 }
const callback = () => {}
test(title, () => {})
test('named options', options, callback)
test('timeout', callback, 1000)
test('skip false', { skip: false }, callback)
test.runIf(true)('runs', callback)
test('options skip', { skip: true }, callback)
test('options todo', { todo: true }, callback)
test.skipIf(true).concurrent('skipped', callback)
test.runIf(false)('not run', callback)
`),
    ).toEqual(Array(5).fill("VITEST0003"));
  });
});

describe("files that register no test", () => {
  const global = "'empty', () => {}";
  test.each([
    ["global call", `it(${global})`],
    ["global with a comment and line break", `it /* why */\n(${global})`],
    ["global line comment", `it // why\n.only(${global})`],
    ["split chain", `test\n  .\n  concurrent\n  .only(${global})`],
    ["comment inside a chain", `it. /* why */ each([1])(${global})`],
    ["computed modifier", `it["only"](${global})`],
    ["optional call", `it?.(${global})`],
    ["type arguments", `it<object>(${global})`],
    ["non-null", `it!(${global})`],
    ["parenthesized", `(it)(${global})`],
    ["asserted", `(it as any)(${global})`],
    ["checked with satisfies", `(it satisfies unknown)(${global})`],
    ["angle assertion", `(<any>it)(${global})`],
    ["tagged each", `it.each\`a\n\${1}\`(${global})`],
    ["spread result", `run(...it(${global}))`],
    ["escaped global", String.raw`\u0069t(${global})`],
    ["braced escape", String.raw`i\u{0074}(${global})`],
    ["escaped modifier", String.raw`it.\u006fnly(${global})`],
    ["alias", `import { it as check } from 'vitest'\ncheck(${global})`],
    ["string import name", `import { "test" as check } from 'vitest'\ncheck(${global})`],
    ["vite-plus alias", `import { test as check } from 'vite-plus/test'\ncheck(${global})`],
    ["escaped source", String.raw`import { it as check } from 'v\x69test'` + `\ncheck(${global})`],
    ["namespace", `import * as v from 'vitest'\nv.test(${global})`],
    ["computed namespace", `import * as v from 'vitest'\nv["it"].only(${global})`],
  ])("still reports a %s in a file with an ordinary name", async (_name, source) => {
    const result = await runProjectFixture({
      dependencies: { vitest: "^3.0.0" },
      rules: [noAssertionlessTest],
      files: { "src/checks.ts": source },
    });
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["VITEST0003"]);
  });

  test("still reports a Vue file whose setup script registers a test", async () => {
    const result = await runProjectFixture({
      dependencies: { vitest: "^3.0.0", vue: "^3.5.0" },
      rules: [noAssertionlessTest],
      files: {
        "src/Checks.vue": `<script lang="ts">\nexport const a = 1\n</script>\n<script setup lang="ts">\nit(${global})\n</script>\n`,
      },
    });
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["VITEST0003"]);
  });

  test.each([
    ["// Reads it. Then writes it, if it is there.\nexport const a = 1", false],
    ["export const matches = (value: string) => /a/.test(value)", false],
    ["export const item = await visit(latest)", false],
    ["it('a', () => {})", true],
  ])("analyzes %j only when it could register a test", (text, expected) => {
    const ctx = { file: { text } } as RuleContext;
    expect(mayRegisterTests(ctx)).toBe(expected);
  });

  test.each([
    ["alias", "import { expect as check } from 'vitest'\ncheck(1).toBe(1)"],
    ["namespace", "import * as v from 'vitest'\nv.expect(1).toBe(1)"],
    [
      "escaped name",
      String.raw`import { e\u0078pect as check } from 'vitest'` + "\ncheck(1).toBe(1)",
    ],
    [
      "test context",
      "import { it as check } from 'vitest'\ncheck('a', (t) => t.expect(1).toBe(1))",
    ],
  ])(
    "still reports a self-fulfilling %s in a file with an ordinary name",
    async (_name, source) => {
      const result = await runProjectFixture({
        dependencies: { vitest: "^3.0.0" },
        rules: [noSelfFulfillingExpect],
        files: { "src/checks.ts": source },
      });
      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["VITEST0004"]);
    },
  );
});

describe("VITEST0004 self-fulfilling expects", () => {
  test("does not prove negated matches from unsupported object comparisons", async () => {
    expect({ __proto__: null }).toEqual({});
    expect({ value: null }).toMatchObject({ value: {} });
    expect(
      await codes(`
test('fixtures', () => {
  expect({ __proto__: null }).not.toEqual({})
  expect({ value: null }).not.toMatchObject({ value: {} })
})
`),
    ).toEqual([]);
  });

  test("reports only checks it can prove pass, and survives literals that throw when coerced", async () => {
    expect(
      await codes(`
test('unknown', () => {
  expect(+1n).toBe(1)
  expect(-{ toString: 0 }).toBe(1)
  expect({ a: void 0 }).not.toEqual({})
  expect(null).not.toMatchObject({})
  expect({ 1: 'x' }).toEqual({ 1: 'y' })
})
test('proven', () => { expect(1).toBe(1) })
`),
    ).toEqual(["VITEST0004"]);
  });

  test("stays quiet when the literal check fails every time or the project ships the matchers", async () => {
    expect(
      await codes(`
test('fails', () => {
  expect(1).toBe(2)
  expect(true).toBe(false)
  expect({ a: 1 }).toEqual({ a: 2 })
  expect(0).toBeTruthy()
  expect(null).not.toBeNull()
  expect({}).toBe({})
  expect(-0).toStrictEqual(0)
  const answer = 42
  expect(answer).toBe(41)
})
`),
    ).toEqual([]);
    expect(
      await codes(`
test('passes', () => {
  expect(1).toBe(1)
  expect({}).not.toBe({})
  expect([1]).toEqual([1])
  expect({ a: 1, b: 2 }).toMatchObject({ a: 1 })
  expect(null).toBeNull()
})
`),
    ).toEqual(Array(5).fill("VITEST0004"));
    expect(
      await codes("test('x', () => { expect(1).toBe(1) })", {
        "package.json": JSON.stringify({
          name: "@vitest/expect",
          devDependencies: { vitest: "^3.0.0" },
        }),
      }),
    ).toEqual([]);
  });

  test("reports stable self-comparisons and literal-only assertions", async () => {
    expect(
      await codes(`
test('a', ({ task: x }) => {
  expect(x).toBe(x)
  expect(1).toBe(1)
  expect(true).toBeTruthy()
  expect({ a: 1 }).toEqual({ a: 1 })
  expect('a').not.toBe('b')
})
`),
    ).toEqual(Array(5).fill("VITEST0004"));
  });

  test("does not report executable matcher arguments or unrelated expect bindings", async () => {
    expect(
      await codes(
        `
test('runtime behavior', () => {
  const port = 80
  expect(200).toBe(parseStatus('200 OK'))
  expect('theme').toSatisfy(isValid)
  expect(port).toBe(toPort('80'))
})
`,
        {
          "src/production.ts": "import { expect } from './project'; expect(1).toBe(1)",
          "src/custom.ts": "function expect(value) { return project(value) }; expect(1).toBe(1)",
        },
      ),
    ).toEqual([]);
  });

  test("does not equate repeated property reads, different keys or negated self-comparisons", async () => {
    expect(
      await codes(`
test('properties', () => {
  const stable = load()
  expect(counter.next).not.toBe(counter.next)
  expect(labels['in progress']).not.toBe(labels['inprogress'])
  expect(counter.next).toBe(counter.next)
  expect(stable).not.toBe(stable)
})
`),
    ).toEqual([]);
  });

  test("counts references to the resolved constant only", async () => {
    expect(
      await codes(`
import { settings } from './project'
import { expect as match } from 'vitest'
test('shadowed constant', () => {
  { const settings = { enabled: true } }
  expect(settings).toEqual({ enabled: true })
})
test('isolated constant', () => {
  const settings = { enabled: true }
  { const settings = load(); consume(settings) }
  match(settings).toEqual({ enabled: true })
})
`),
    ).toEqual(["VITEST0004"]);
  });

  test("reports a literal-built constant that is otherwise unused", async () => {
    expect(
      await codes(`
test('a', () => {
  const v = { a: 1 }
  expect(v).toEqual({ a: 1 })
})
`),
    ).toEqual(["VITEST0004"]);
  });

  test("stays quiet when project code could have touched the value", async () => {
    expect(
      await codes(`
import { change, load } from './mod'
test('a', () => {
  const v = { a: 1 }
  change(v)
  expect(v).toEqual({ a: 2 })
  expect(load()).toBe(load())
  expect(x).toBe(y)
  expect(f(1)).toBe(1)
  expect(a[i]).toBe(a[j])
})
`),
    ).toEqual([]);
  });
});

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../fixtures/apps/fake-tests", import.meta.url));

describe("fake-tests fixture app through the built CLI", () => {
  test.skipIf(!existsSync(cli))(
    "reports the assertionless and self-fulfilling tests under the Strict Preset",
    () => {
      const run = spawnSync(
        process.execPath,
        [cli, fixture, "--format", "json", "--no-cache", "--extends", "auto,vitest/strict"],
        { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
      );
      expect(run.error).toBeUndefined();
      expect(run.status, run.stderr).toBe(0);
      const report = JSON.parse(run.stdout) as {
        diagnostics: Array<{ code: string; location: { path: string; line: number } }>;
      };
      expect(report.diagnostics.map((d) => [d.code, d.location.path, d.location.line])).toEqual([
        ["VITEST0003", "src/sum.test.ts", 8],
        ["VITEST0004", "src/sum.test.ts", 15],
      ]);
    },
    60_000,
  );
});
