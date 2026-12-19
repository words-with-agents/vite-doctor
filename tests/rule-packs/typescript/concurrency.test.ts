import { describe, expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  noAwaitedGuardWithoutLoop,
  noSwallowedCleanup,
} from "../../../src/rule-packs/typescript/index.ts";

async function run(rule: typeof noAwaitedGuardWithoutLoop, source: string) {
  const result = await runProjectFixture({
    framework: "vite",
    rules: [rule],
    files: { "src/state.ts": source },
  });
  return result.diagnostics.map(({ code, range }) => [code, range?.line]);
}

const disposalHead = `let disposal: Promise<void> | undefined
export function dispose() {
  disposal = teardown().finally(() => { disposal = undefined })
  return disposal
}
`;

describe("TS0038", () => {
  test.each([
    ["an if", "if (disposal) await disposal"],
    ["an if with a block", "if (disposal) { await disposal }"],
    ["a not-undefined test", "if (disposal !== undefined) await disposal"],
  ])("reports %s followed by more work", async (_name, guard) => {
    const source = `${disposalHead}export async function open() {
  ${guard}
  return create()
}
`;
    expect(await run(noAwaitedGuardWithoutLoop, source)).toEqual([["TS0038", 7]]);
  });

  test.each([
    ["a while loop", "while (disposal) await disposal\n  return create()"],
    ["an else branch", "if (disposal) await disposal\n  else warm()\n  return create()"],
    ["no later statement", "if (disposal) await disposal"],
    ["a different awaited value", "if (disposal) await other()\n  return create()"],
    [
      "a shadowing local",
      "const disposal = load()\n  if (disposal) await disposal\n  return create()",
    ],
  ])("accepts %s", async (_name, body) => {
    const source = `${disposalHead}export async function open() {\n  ${body}\n}\n`;
    expect(await run(noAwaitedGuardWithoutLoop, source)).toEqual([]);
  });

  test("skips a let that nothing reassigns and a const", async () => {
    const never = `let pending: Promise<void> | undefined
export async function open() {
  if (pending) await pending
  return create()
}
`;
    const constant = `const pending = start()
export async function open() {
  if (pending) await pending
  return create()
}
`;
    expect(await run(noAwaitedGuardWithoutLoop, never)).toEqual([]);
    expect(await run(noAwaitedGuardWithoutLoop, constant)).toEqual([]);
  });
});

describe("TS0039", () => {
  test.each([
    ["a constant catch handler", "await leases.release(name, owner).catch(() => undefined)"],
    ["a block handler", "await lock.unlock().catch(() => {})"],
    ["a returned constant", "await db.dispose().catch(() => { return null })"],
    ["a lowercase name with a suffix", "await leases.releaseLease(name).catch(() => false)"],
    ["an empty catch around one call", "try { await handle.dispose() } catch {}"],
  ])("reports %s in a finally", async (_name, call) => {
    const source = `export async function refresh(name: string) {
  try {
    await work()
  } finally {
    ${call}
  }
}
`;
    expect(await run(noSwallowedCleanup, source)).toEqual([["TS0039", 5]]);
  });

  test.each([
    ["a handler that logs", "await leases.release(name).catch((error) => { log(error) })"],
    ["a handler that rethrows", "await lock.unlock().catch((error) => { throw wrap(error) })"],
    ["no catch", "await leases.release(name)"],
    [
      "a failure path that rethrows the first error",
      "try { await work() } catch (error) {\n    await lock.unlock().catch(() => undefined)\n    throw error\n  }",
    ],
    ["a stream controller close in an empty catch", "try { controller.close() } catch {}"],
    ["a close call", "await socket.close().catch(() => undefined)"],
    ["another method", "await cache.refresh(name).catch(() => undefined)"],
    ["a try that does more", "try { await handle.dispose(); record() } catch {}"],
  ])("accepts %s", async (_name, call) => {
    const source = `export async function refresh(name: string, controller: Controller) {\n  ${call}\n}\n`;
    expect(await run(noSwallowedCleanup, source)).toEqual([]);
  });
});
