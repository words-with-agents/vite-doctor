import { createRule } from "../../../core/index.js";
import {
  unwrapExpression,
  walk,
  TYPE_PARENS_CHAIN,
  type FunctionNode,
  type Node,
} from "../../../core/ast.js";
import { hasDoneCallback, isSingleAwaitedCall, mayAssert } from "../assertions.js";
import { binding, resolveFunction, vitestApi } from "../bindings.js";
import { testAnalysis } from "../test-calls.js";
import { report } from "./shared.js";

const ruleId = "vitest/tests/no-assertionless-test";
// Vitest typecheck files: the compiler is the assertion, through `@ts-expect-error` and type-level calls.
const TYPE_TEST_FILE = /\.(?:test|spec)-d\.[cm]?[jt]sx?$/;

export const noAssertionlessTest = createRule({
  meta: {
    id: ruleId,
    title: "Make every test assert something",
    description:
      "Report a `test` or `it` whose body makes no assertion: no `expect`, `expect.assertions`, `assert*`, `expectTypeOf` or snapshot matcher, and no call to a same-file helper that asserts.",
    why: "A test with no assertion passes whenever its body does not throw, so it keeps passing after the behavior it names breaks. Doctor stays silent when it cannot prove the absence: a body that is one awaited call (a deliberate does-not-throw test), a `done` callback, an awaited `vi.waitFor` or `vi.waitUntil`, a Testing Library query or Cypress command, a promise that settles only on an event, a call to an imported helper that may assert, and a file whose `afterEach` or `afterAll` asserts. Statically skipped tests are not tests that must assert.",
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
        if (TYPE_TEST_FILE.test(ctx.file.path)) return;
        const analysis = testAnalysis(ctx);
        if (!analysis?.cases.length || fileAssertsInHooks(analysis)) return;
        for (const { call, fn, disabled } of analysis.cases) {
          if (disabled || !fn.body) continue;
          if (hasDoneCallback(fn) || isSingleAwaitedCall(fn) || mayAssert(fn.body, analysis))
            continue;
          if (assertsElsewhere(ctx.file.text, fn, analysis)) continue;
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

/** `process.stdout.write = ...` and `document.body.innerHTML = ...` change state every later test sees. */
function writesGlobal(
  target: Node,
  analysis: NonNullable<ReturnType<typeof testAnalysis>>,
): boolean {
  let root = unwrapExpression(target, TYPE_PARENS_CHAIN);
  if (root.type !== "MemberExpression") return false;
  while (root.type === "MemberExpression") root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
  return root.type === "Identifier" && analysis.scope.references.get(root)?.resolved === null;
}

function isTypeLevel(node: Node, parent: Node | undefined): boolean {
  if (node.type === "TSClassImplements")
    return node.expression.type === "Identifier" && node.expression.name.startsWith("Mock");
  if (node.type !== "TSTypeParameterInstantiation" || parent?.type !== "CallExpression")
    return false;
  let root = unwrapExpression(parent.callee, TYPE_PARENS_CHAIN);
  while (root.type === "MemberExpression") root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
  return root.type === "Identifier" && root.name === "vi";
}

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

/**
 * A body whose check Doctor does not see: a type test (compiler errors are the assertion), a throw
 * (a failing condition), a mock typed for the compiler (`vi.fn<T>()` or `implements Mocked<T>`), a write to state declared outside the test or on a global (read by a later test or hook),
 * or a call nested in another test (not a test of its own).
 */
function assertsElsewhere(
  text: string,
  fn: FunctionNode,
  analysis: NonNullable<ReturnType<typeof testAnalysis>>,
): boolean {
  const [from, to] = fn.range ?? [0, 0];
  const source = text.slice(from, to);
  if (/@ts-expect-error|\bsatisfies\b|\bexpectType\b/.test(source)) return true;
  for (
    let node: Node | undefined = analysis.parents.get(fn);
    node;
    node = analysis.parents.get(node)
  )
    if (analysis.cases.some((item) => item.fn === node)) return true;
  let found = false;
  const outside = (target: Node) => {
    let root = unwrapExpression(target, TYPE_PARENS_CHAIN);
    while (root.type === "MemberExpression")
      root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
    const def = root.type === "Identifier" ? binding(analysis.scope, root)?.defs[0] : undefined;
    return def?.type === "Variable" && (def.name.range[0] < from || def.name.range[0] > to);
  };
  walk(fn.body!, (node, parent) => {
    if (found) return false;
    if (node.type === "ThrowStatement" || isTypeLevel(node, parent)) found = true;
    else if (node.type === "AssignmentExpression")
      found = outside(node.left) || writesGlobal(node.left, analysis);
    else if (node.type === "UpdateExpression") found = outside(node.argument);
    else if (node.type === "CallExpression" && node.callee.type === "MemberExpression")
      found = outside(node.callee.object);
  });
  return found;
}
