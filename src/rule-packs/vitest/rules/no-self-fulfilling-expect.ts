import {
  TYPE_PARENS_CHAIN,
  isFunctionNode,
  memberName,
  parentOf,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { createRule, type RuleContext } from "../../../core/index.js";
import { report } from "./shared.js";

const ruleId = "vitest/tests/no-self-fulfilling-expect";

const EQUALITY_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual", "toMatchObject"]);

export const noSelfFulfillingExpect = createRule({
  meta: {
    id: ruleId,
    title: "Assert on values the code under test produced",
    description:
      "Report an `expect` whose subject is a literal or the same expression as its expected value, and an `expect` on a value the test built from literals and never passed anywhere.",
    why: "`expect(x).toBe(x)` and `expect(1).toBe(1)` pass whatever the project does. The same holds for a value the test builds from literals and compares with a literal: no project code ran between the two, so the assertion cannot fail because of a bug. Doctor reports identical pure expressions and literal subjects as proven, and a constructed value that is otherwise unused at lower confidence. Calls such as `expect(f()).toBe(f())` are not reported: they can check determinism.",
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
      CallExpression(call) {
        const assertion = readAssertion(call);
        if (!assertion) return;
        const { subject, matcher, expected } = assertion;
        if (isPure(subject) && isLiteral(subject)) {
          flag(ctx, call, "its subject is a literal, so no project code runs");
        } else if (
          expected &&
          EQUALITY_MATCHERS.has(matcher) &&
          isPure(subject) &&
          source(ctx, subject) === source(ctx, expected)
        ) {
          flag(ctx, call, "its subject and expected value are the same expression");
        } else if (subject.type === "Identifier" && isUntouchedLiteralConstant(subject)) {
          flag(
            ctx,
            call,
            `\`${subject.name}\` is built from literals in this test and never passed to any code`,
            "heuristic-high",
          );
        }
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

const source = (ctx: RuleContext, node: Node) =>
  ctx.file.text.slice(node.start, node.end).replace(/\s+/g, "");

interface Assertion {
  subject: Node;
  matcher: string;
  expected: Node | undefined;
}

/** `expect(subject).matcher(expected)`, and `.not.` forms. Promise and `soft`/`poll` forms are skipped. */
function readAssertion(call: NodeOf<"CallExpression">): Assertion | undefined {
  const callee = unwrapExpression(call.callee, TYPE_PARENS_CHAIN);
  if (callee.type !== "MemberExpression") return undefined;
  const matcher = memberName(callee);
  if (!matcher) return undefined;
  let target = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
  if (target.type === "MemberExpression" && memberName(target) === "not")
    target = unwrapExpression(target.object, TYPE_PARENS_CHAIN);
  if (
    target.type !== "CallExpression" ||
    target.callee.type !== "Identifier" ||
    target.callee.name !== "expect" ||
    target.arguments.length === 0
  )
    return undefined;
  return {
    subject: unwrapExpression(target.arguments[0], TYPE_PARENS_CHAIN),
    matcher,
    expected: call.arguments[0],
  };
}

function isLiteral(node: Node): boolean {
  switch (node.type) {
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
          property.type === "Property" && !property.computed && isLiteral(property.value),
      );
    default:
      return false;
  }
}

/** Identifiers, member chains and literals: expressions whose value cannot differ between two reads. */
function isPure(node: Node): boolean {
  if (isLiteral(node) || node.type === "Identifier" || node.type === "ThisExpression") return true;
  if (node.type === "MemberExpression")
    return isPure(node.object) && (!node.computed || isLiteral(node.property));
  return false;
}

/**
 * A `const` the enclosing test function builds from literals, whose only other references are as
 * the subject of `expect(...)`. Any other use could have changed it or handed it to project code.
 */
function isUntouchedLiteralConstant(subject: NodeOf<"Identifier">): boolean {
  const fn = enclosingFunction(subject);
  if (!fn?.body) return false;
  let declaration: NodeOf<"VariableDeclarator"> | undefined;
  let otherUses = 0;
  walk(fn.body, (node, parent) => {
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      node.id.name === subject.name
    ) {
      if (
        parent?.type === "VariableDeclaration" &&
        parent.kind === "const" &&
        node.init &&
        isLiteral(node.init)
      )
        declaration = node;
      else otherUses++;
      return false;
    }
    if (node.type !== "Identifier" || node.name !== subject.name) return;
    const asSubject =
      parent?.type === "CallExpression" &&
      parent.callee.type === "Identifier" &&
      parent.callee.name === "expect" &&
      parent.arguments[0] === node;
    if (!asSubject) otherUses++;
  });
  return declaration !== undefined && otherUses === 0;
}

function enclosingFunction(node: Node) {
  for (let current = parentOf(node); current; current = parentOf(current))
    if (isFunctionNode(current)) return current;
  return undefined;
}
