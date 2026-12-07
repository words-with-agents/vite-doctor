import { createRule } from "../../../core/index.js";
import { hasDoneCallback, isSingleAwaitedCall, mayAssert } from "../assertions.js";
import { resolveFunction, vitestApi } from "../bindings.js";
import { testAnalysis } from "../test-calls.js";
import { report } from "./shared.js";

const ruleId = "vitest/tests/no-assertionless-test";

export const noAssertionlessTest = createRule({
  meta: {
    id: ruleId,
    title: "Make every test assert something",
    description:
      "Report a `test` or `it` whose body makes no assertion: no `expect`, `expect.assertions`, `assert*`, `expectTypeOf` or snapshot matcher, and no call to a same-file helper that asserts.",
    why: "A test with no assertion passes whenever its body does not throw, so it keeps passing after the behavior it names breaks. Doctor stays silent when it cannot prove the absence: a body that is one awaited call (a deliberate does-not-throw test), a `done` callback, a call to an imported helper that may assert, and a file whose `afterEach` or `afterAll` asserts. Statically skipped tests are not tests that must assert.",
    recommendedReplacement:
      "Assert the outcome the test name promises. When the point is that a call does not throw, make the test that one awaited call, or assert `expect(() => run()).not.toThrow()`.",
    examples: [
      {
        title: "Assert the result",
        language: "ts",
        invalid:
          "import { test } from 'vitest'\n\ntest('adds', () => {\n  const total = 1 + 2\n  console.log(total)\n})",
        valid:
          "import { expect, test } from 'vitest'\n\ntest('adds', () => {\n  expect(1 + 2).toBe(3)\n})",
      },
    ],
    category: "tests",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: false,
    includeTestFiles: true,
    requires: { script: true },
    docsUrl: "https://vitest.dev/api/expect.html",
  },
  create(ctx) {
    return {
      Program() {
        const analysis = testAnalysis(ctx);
        if (!analysis?.cases.length || fileAssertsInHooks(analysis)) return;
        for (const { call, fn, disabled } of analysis.cases) {
          if (disabled || !fn.body) continue;
          if (hasDoneCallback(fn) || isSingleAwaitedCall(fn) || mayAssert(fn.body, analysis))
            continue;
          report(
            ctx,
            call,
            ruleId,
            "This test makes no assertion, so it passes whenever its body does not throw.",
            "Assert the outcome the test name promises with `expect`, or delete the test.",
            { category: "tests", confidence: "heuristic-high" },
          );
        }
      },
    };
  },
});

function fileAssertsInHooks(analysis: NonNullable<ReturnType<typeof testAnalysis>>): boolean {
  const { scope } = analysis;
  return scope.ast.body.some((statement) => {
    if (statement.type !== "ExpressionStatement" || statement.expression.type !== "CallExpression")
      return false;
    const api = vitestApi(scope, statement.expression.callee);
    if (api !== "afterEach" && api !== "afterAll") return false;
    const hook = resolveFunction(scope, statement.expression.arguments[0]);
    return !!hook?.body && mayAssert(hook.body, analysis);
  });
}
