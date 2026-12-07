import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  noAssertionlessTest,
  noSelfFulfillingExpect,
} from "../../../src/rule-packs/vitest/index.ts";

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

describe("VITEST0004 self-fulfilling expects", () => {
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
