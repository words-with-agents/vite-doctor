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

  test("ignores test and it that Vitest does not own", async () => {
    expect(
      await codes("", {
        "src/b.test.ts": "import { test } from 'node:test'\ntest('a', () => { run() })\n",
      }),
    ).toEqual([]);
  });
});

describe("VITEST0004 self-fulfilling expects", () => {
  test("reports identical expressions and literal subjects", async () => {
    expect(
      await codes(`
test('a', () => {
  expect(x).toBe(x)
  expect(user.name).toEqual(user.name)
  expect(1).toBe(1)
  expect(true).toBeTruthy()
  expect({ a: 1 }).toEqual({ a: 1 })
  expect('a').not.toBe('b')
})
`),
    ).toEqual(Array(6).fill("VITEST0004"));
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
