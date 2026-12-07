import {
  TYPE_PARENS_CHAIN,
  memberName,
  scopeNode,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { createRule, type RuleContext } from "../../../core/index.js";
import { isTestFileHandle } from "../../../core/internal/facts.js";
import { isVitestExpect } from "../assertions.js";
import { binding, constDeclaration } from "../bindings.js";
import { testAnalysis } from "../test-calls.js";
import { report } from "./shared.js";

const ruleId = "vitest/tests/no-self-fulfilling-expect";

const EQUALITY_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual", "toMatchObject"]);
const VALUE_MATCHERS = new Set([
  "toBeDefined",
  "toBeFalsy",
  "toBeNaN",
  "toBeNull",
  "toBeTruthy",
  "toBeUndefined",
]);

type TestAnalysis = NonNullable<ReturnType<typeof testAnalysis>>;

export const noSelfFulfillingExpect = createRule({
  meta: {
    id: ruleId,
    title: "Assert on values the code under test produced",
    description:
      "Report a Vitest `expect` that compares a local binding to itself with `toBe`, or uses only literal values with a built-in value matcher.",
    why: "`expect(x).toBe(x)` and `expect(1).toBe(1)` pass whatever the project does. Doctor reports an otherwise unused constant built from literals at lower confidence. It does not equate repeated calls or property reads, and skips matchers or arguments that may run project code.",
    recommendedReplacement:
      "Make the subject the result of calling the code under test, and write the expected value as a literal in the test.",
    examples: [
      {
        title: "Assert the result of the code under test",
        language: "ts",
        invalid:
          "import { expect, test } from 'vitest'\n\ntest('totals', () => {\n  const total = 3\n  expect(total).toBe(total)\n})",
        valid:
          "import { expect, test } from 'vitest'\nimport { sum } from './sum'\n\ntest('totals', () => {\n  expect(sum(1, 2)).toBe(3)\n})",
      },
    ],
    category: "tests",
    severity: "warn",
    confidence: "proven",
    fixable: false,
    includeTestFiles: true,
    requires: { script: true },
    docsUrl: "https://vitest.dev/api/expect.html",
  },
  create(ctx) {
    return {
      Program() {
        const analysis = testAnalysis(ctx);
        if (!analysis) return;
        const allowGlobal = isTestFileHandle(ctx.file);
        walk(analysis.scope.ast, (call) => {
          if (call.type !== "CallExpression") return;
          const assertion = readAssertion(call, analysis, allowGlobal);
          if (!assertion) return;
          const { subject, matcher, negated } = assertion;
          const expected = unwrapExpression(call.arguments[0], TYPE_PARENS_CHAIN);
          if (
            !negated &&
            matcher === "toBe" &&
            call.arguments.length === 1 &&
            subject.type === "Identifier" &&
            expected.type === "Identifier"
          ) {
            const resolved = binding(analysis.scope, subject);
            if (
              resolved &&
              resolved === binding(analysis.scope, expected) &&
              resolved.defs.length === 1 &&
              resolved.defs[0].type !== "ImportBinding"
            ) {
              flag(ctx, call, "its subject and expected value read the same local binding");
              return;
            }
          }
          if (!isLiteralMatcher(call, matcher)) return;
          if (isLiteral(subject)) {
            flag(ctx, call, "the matcher only checks literal values");
          } else if (
            subject.type === "Identifier" &&
            isUntouchedLiteralConstant(subject, analysis, allowGlobal)
          ) {
            flag(
              ctx,
              call,
              `\`${subject.name}\` is built from literals and used only in literal checks`,
              "heuristic-high",
            );
          }
        });
      },
    };
  },
});

function flag(
  ctx: RuleContext,
  call: NodeOf<"CallExpression">,
  reason: string,
  confidence: "proven" | "heuristic-high" = "proven",
) {
  report(
    ctx,
    call,
    ruleId,
    `This assertion cannot fail because of a bug: ${reason}.`,
    "Assert on the result of calling the code under test, and write the expected value as a literal.",
    { category: "tests", confidence },
  );
}

interface Assertion {
  subject: Node;
  matcher: string;
  negated: boolean;
}

/** `expect(subject).matcher(expected)`, and `.not.` forms. Promise and `soft`/`poll` forms are skipped. */
function readAssertion(
  call: NodeOf<"CallExpression">,
  analysis: TestAnalysis,
  allowGlobal: boolean,
): Assertion | undefined {
  const callee = unwrapExpression(call.callee, TYPE_PARENS_CHAIN);
  if (callee.type !== "MemberExpression") return undefined;
  const matcher = memberName(callee);
  if (!matcher) return undefined;
  let target = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
  const negated = target.type === "MemberExpression" && memberName(target) === "not";
  if (negated && target.type === "MemberExpression")
    target = unwrapExpression(target.object, TYPE_PARENS_CHAIN);
  if (
    target.type !== "CallExpression" ||
    !isVitestExpect(analysis, target.callee, allowGlobal) ||
    target.arguments.length !== 1 ||
    target.arguments[0].type === "SpreadElement"
  )
    return undefined;
  return {
    subject: unwrapExpression(target.arguments[0], TYPE_PARENS_CHAIN),
    matcher,
    negated,
  };
}

function isLiteralMatcher(call: NodeOf<"CallExpression">, matcher: string): boolean {
  if (VALUE_MATCHERS.has(matcher)) return call.arguments.length === 0;
  return (
    EQUALITY_MATCHERS.has(matcher) && call.arguments.length === 1 && isLiteral(call.arguments[0])
  );
}

function isLiteral(expression: Node | null | undefined): boolean {
  const node = unwrapExpression(expression, TYPE_PARENS_CHAIN);
  switch (node?.type) {
    case "Literal":
      return true;
    case "TemplateLiteral":
      return node.expressions.length === 0;
    case "UnaryExpression":
      return node.operator !== "delete" && isLiteral(node.argument);
    case "ArrayExpression":
      return node.elements.every(
        (element) => element !== null && element.type !== "SpreadElement" && isLiteral(element),
      );
    case "ObjectExpression":
      return node.properties.every(
        (property) =>
          property.type === "Property" &&
          property.kind === "init" &&
          !property.computed &&
          isLiteral(property.value),
      );
    default:
      return false;
  }
}

function isUntouchedLiteralConstant(
  subject: NodeOf<"Identifier">,
  analysis: TestAnalysis,
  allowGlobal: boolean,
): boolean {
  const { scope, parents } = analysis;
  const declaration = constDeclaration(scope, subject);
  if (!declaration || !isLiteral(declaration.init)) return false;
  const statement = parents.get(declaration);
  if (statement && parents.get(statement)?.type === "ExportNamedDeclaration") return false;
  return (
    binding(scope, subject)?.references.every((reference) => {
      const node = scopeNode(reference.identifier);
      if (reference.init && node === declaration.id) return true;
      if (!reference.isReadOnly()) return false;
      const expect = parents.get(node);
      if (expect?.type !== "CallExpression") return false;
      let member = parents.get(expect);
      if (member?.type === "MemberExpression" && memberName(member) === "not")
        member = parents.get(member);
      const call = member && parents.get(member);
      if (call?.type !== "CallExpression") return false;
      const assertion = readAssertion(call, analysis, allowGlobal);
      return assertion?.subject === node && isLiteralMatcher(call, assertion.matcher);
    }) === true
  );
}
