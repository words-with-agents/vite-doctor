import { createRule, type RuleContext } from "../../../core/index.js";
import {
  isFunctionNode,
  memberName,
  scopeNode,
  unwrapExpression,
  walk,
  TYPE_PARENS_CHAIN,
  type FunctionNode,
  type Node,
} from "../../../core/ast.js";
import { escapesCatch, hasDoneCallback, isSingleAwaitedCall, mayAssert } from "../assertions.js";
import { binding, resolveFunction, vitestApi } from "../bindings.js";
import { mayRegisterTests, testAnalysis } from "../test-calls.js";
import { report } from "./shared.js";

const ruleId = "vitest/tests/no-assertionless-test";
// Vitest typecheck files: the compiler is the assertion, through `@ts-expect-error` and type-level calls.
const TYPE_TEST_FILE = /\.(?:test|spec)-d\.[cm]?[jt]sx?$/;
const MUTATION_METHODS = new Set([
  "add",
  "clear",
  "copyWithin",
  "delete",
  "fill",
  "pop",
  "push",
  "reverse",
  "set",
  "shift",
  "sort",
  "splice",
  "unshift",
]);
type TestAnalysis = NonNullable<ReturnType<typeof testAnalysis>>;

export const noAssertionlessTest = createRule({
  meta: {
    id: ruleId,
    title: "Make every test assert something",
    description:
      "Report a `test` or `it` whose body makes no assertion: no `expect`, `expect.assertions`, `assert*`, `expectTypeOf` or snapshot matcher, and no call to a same-file helper that asserts.",
    why: "A test with no assertion passes whenever its body does not throw, so it keeps passing after the behavior it names breaks. Doctor stays silent when it cannot prove the absence: a body that is one awaited call (a deliberate does-not-throw test), a `done` callback, an awaited `vi.waitFor` or `vi.waitUntil`, a Testing Library query or Cypress command, a promise that settles only on an event, a call to an imported helper that may assert, and a file or suite whose `afterEach` or `afterAll` asserts. Statically skipped tests are not tests that must assert.",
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
        if (TYPE_TEST_FILE.test(ctx.file.path) || !mayRegisterTests(ctx)) return;
        const analysis = testAnalysis(ctx);
        if (!analysis?.cases.length || assertsInHooks(analysis.scope.ast.body, analysis)) return;
        const covered = new Map<FunctionNode, boolean>();
        let callbacks: Set<Node> | undefined;
        const isTestCallback = (node: Node) =>
          (callbacks ??= new Set(analysis.cases.map((item) => item.fn))).has(node);
        for (const { call, fn, disabled } of analysis.cases) {
          if (disabled || !fn.body || coveredBySuite(call, analysis, covered)) continue;
          if (
            hasDoneCallback(fn) ||
            isSingleAwaitedCall(fn) ||
            mayAssert(fn.body, analysis, "test")
          )
            continue;
          if (assertsElsewhere(ctx, fn.body, fn, analysis, isTestCallback)) continue;
          report(
            ctx,
            call,
            ruleId,
            "This test makes no assertion, so it passes whenever its body does not throw.",
            "Assert the outcome the test name promises with `expect`, or delete the test.",
            { confidence: "heuristic-high" },
          );
        }
      },
    };
  },
});

/** `process.stdout.write = ...` and `document.body.innerHTML = ...` change state every later test sees. */
function writesGlobal(target: Node, analysis: TestAnalysis): boolean {
  let root = unwrapExpression(target, TYPE_PARENS_CHAIN);
  if (root.type !== "MemberExpression") return false;
  while (root.type === "MemberExpression") root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
  return root.type === "Identifier" && analysis.scope.references.get(root)?.resolved === null;
}

function coveredBySuite(
  call: Node,
  analysis: TestAnalysis,
  covered: Map<FunctionNode, boolean>,
): boolean {
  const { parents, suites } = analysis;
  for (let node = parents.get(call); node; node = parents.get(node)) {
    if (!isFunctionNode(node)) continue;
    const suite = suites.get(node);
    if (!suite) continue;
    const known = covered.get(node);
    if (known !== undefined) return known;
    // A recursive registration cannot prove that every call is covered.
    covered.set(node, false);
    const result =
      (node.body?.type === "BlockStatement" && assertsInHooks(node.body.body, analysis)) ||
      suite.calls.every((site) => coveredBySuite(site, analysis, covered));
    covered.set(node, result);
    return result;
  }
  return false;
}

function assertsInHooks(statements: readonly Node[], analysis: TestAnalysis): boolean {
  const { scope } = analysis;
  return statements.some((statement) => {
    if (statement.type !== "ExpressionStatement" || statement.expression.type !== "CallExpression")
      return false;
    const api = vitestApi(scope, statement.expression.callee);
    if (api !== "afterEach" && api !== "afterAll") return false;
    const hook = resolveFunction(scope, statement.expression.arguments[0]);
    return !!hook?.body && mayAssert(hook.body, analysis, "hook");
  });
}

/**
 * A body whose check Doctor does not see: a type test (compiler errors are the assertion), a throw
 * (a failing condition), a write to state declared outside the test or on a global (read by a later test or hook),
 * or a call nested in another test (not a test of its own).
 */
function assertsElsewhere(
  ctx: RuleContext,
  body: Node,
  fn: FunctionNode,
  analysis: TestAnalysis,
  isTestCallback: (node: Node) => boolean,
): boolean {
  const [from, to] = fn.range ?? [0, 0];
  if (
    ctx.file.scriptAst?.comments.some(
      ({ start, end, value }) => start >= from && end <= to && /^\s*@ts-expect-error\b/.test(value),
    )
  )
    return true;
  for (
    let node: Node | undefined = analysis.parents.get(fn);
    node;
    node = analysis.parents.get(node)
  )
    if (isFunctionNode(node) && isTestCallback(node)) return true;
  let found = false;
  const outside = (target: Node) => {
    let root = unwrapExpression(target, TYPE_PARENS_CHAIN);
    while (root.type === "MemberExpression")
      root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
    const def = root.type === "Identifier" ? binding(analysis.scope, root)?.defs[0] : undefined;
    return def?.type === "Variable" && (def.name.range[0] < from || def.name.range[0] > to);
  };
  walk(body, (node) => {
    if (found || isFunctionNode(node)) return false;
    if (node.type === "TSSatisfiesExpression") found = true;
    else if (node.type === "AwaitExpression")
      found = awaitsSynchronization(node.argument, analysis);
    else if (node.type === "ThrowStatement") found = escapesCatch(node, body, analysis);
    else if (node.type === "AssignmentExpression")
      found = outside(node.left) || writesGlobal(node.left, analysis);
    else if (node.type === "UpdateExpression") found = outside(node.argument);
    else if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      MUTATION_METHODS.has(memberName(node.callee) ?? "")
    )
      found = outside(node.callee.object);
  });
  return found;
}

function awaitsSynchronization(argument: Node, { scope, parents }: TestAnalysis): boolean {
  let awaited: Node | null = unwrapExpression(argument, TYPE_PARENS_CHAIN);
  const seen = new Set<Node>();
  while (awaited?.type === "Identifier") {
    const variable = binding(scope, awaited);
    if (!variable) return !/^(undefined|NaN|Infinity)$/.test(awaited.name);
    const def = variable.defs.length === 1 ? variable.defs[0] : undefined;
    if (def?.type !== "Variable" || variable.references.some((ref) => ref.isWrite() && !ref.init))
      return true;
    const declarator = scopeNode(def.node);
    if (declarator.type !== "VariableDeclarator" || declarator.id.type !== "Identifier")
      return true;
    const declaration = parents.get(declarator);
    const loop = declaration && parents.get(declaration);
    if (loop?.type === "ForOfStatement" && loop.left === declaration) return true;
    if (seen.has(declarator)) return true;
    seen.add(declarator);
    awaited = unwrapExpression(declarator.init, TYPE_PARENS_CHAIN);
  }
  return (
    awaited?.type === "MemberExpression" ||
    awaited?.type === "NewExpression" ||
    (seen.size > 0 && awaited?.type === "CallExpression")
  );
}
