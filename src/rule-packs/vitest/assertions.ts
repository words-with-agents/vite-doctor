import {
  TYPE_PARENS_CHAIN,
  unwrapExpression,
  walk,
  type FunctionNode,
  type Node,
} from "../../core/ast.js";
import type { ProgramIndex } from "./test-calls.js";

const ASSERTION_ROOTS = new Set(["expect", "expectTypeOf", "assertType", "assert", "should"]);
// An imported helper called with its result discarded or named like a check can assert for the test.
const CHECK_NAME = /assert|expect|check|verify|ensure|should|validate|must|snapshot/i;

/** The names along `a.b(c).d`, from the root `a` outward. */
function calleeChain(callee: Node): string[] {
  const names: string[] = [];
  let current: Node = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  for (;;) {
    if (current.type === "MemberExpression") {
      if (!current.computed && current.property.type === "Identifier")
        names.unshift(current.property.name);
      current = unwrapExpression(current.object, TYPE_PARENS_CHAIN);
    } else if (current.type === "CallExpression") {
      current = unwrapExpression(current.callee, TYPE_PARENS_CHAIN);
    } else break;
  }
  if (current.type === "Identifier") names.unshift(current.name);
  return names;
}

function isAssertionName(name: string): boolean {
  return ASSERTION_ROOTS.has(name) || /^assert[A-Z_]/.test(name);
}

/**
 * Whether `body` can make an assertion: it calls `expect`, `assert*` or `expectTypeOf`, calls a
 * same-file function that does (one level), or calls an imported function Doctor cannot read and
 * that may assert. Nested callbacks count, so `await vi.waitFor(() => expect(x))` is an assertion.
 */
export function mayAssert(body: Node, index: ProgramIndex, followLocal = true): boolean {
  let found = false;
  walk(body, (node, parent) => {
    if (found) return false;
    if (
      node.type === "Identifier" &&
      ASSERTION_ROOTS.has(node.name) &&
      parent?.type !== "Property"
    ) {
      found = true;
      return;
    }
    if (node.type !== "CallExpression") return;
    const chain = calleeChain(node.callee);
    if (chain.some(isAssertionName)) {
      found = true;
      return;
    }
    const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
    if (callee.type !== "Identifier") return;
    const local = index.functions.get(callee.name);
    if (local) {
      if (followLocal && local.body && mayAssert(local.body, index, false)) found = true;
      return;
    }
    if (!index.imports.has(callee.name)) return;
    const discarded = parent?.type === "ExpressionStatement" || parent?.type === "AwaitExpression";
    if (discarded || CHECK_NAME.test(callee.name)) found = true;
  });
  return found;
}

/** A body that is one awaited call relies on "does not throw". */
export function isSingleAwaitedCall(fn: FunctionNode): boolean {
  const { body } = fn;
  if (!body) return false;
  const statement =
    body.type === "BlockStatement"
      ? body.body.length === 1
        ? body.body[0]
        : undefined
      : undefined;
  const expression =
    body.type === "BlockStatement"
      ? statement?.type === "ExpressionStatement"
        ? statement.expression
        : undefined
      : body;
  return (
    expression?.type === "AwaitExpression" &&
    unwrapExpression(expression.argument, TYPE_PARENS_CHAIN).type === "CallExpression"
  );
}

export function hasDoneCallback(fn: FunctionNode): boolean {
  return fn.params.some((param) => param.type === "Identifier" && param.name === "done");
}
