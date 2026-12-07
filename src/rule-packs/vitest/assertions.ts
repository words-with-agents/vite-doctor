import {
  TYPE_PARENS_CHAIN,
  memberName,
  propertyKey,
  isFunctionNode,
  scopeNode,
  unwrapExpression,
  walk,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../core/ast.js";
import { binding, importedBinding, resolveFunction, vitestApi } from "./bindings.js";
import type { testAnalysis } from "./test-calls.js";

type TestAnalysis = NonNullable<ReturnType<typeof testAnalysis>>;

const ASSERTION_ROOTS = new Set(["expect", "expectTypeOf", "assertType", "assert", "should"]);
// An imported helper called with its result discarded or named like a check can assert for the test.
const CHECK_NAME = /assert|expect|check|verify|ensure|should|validate|must|snapshot/i;
// Testing Library queries throw when nothing matches, so a bare `getByText(...)` is the check.
const THROWING_QUERY = /^(?:get|find)(?:All)?By[A-Z]/;
const NODE_ASSERT_SOURCE = /^(?:node:)?assert(?:\/strict)?$/;
const NODE_ASSERT_METHODS = new Set([
  "ok",
  "fail",
  "equal",
  "notEqual",
  "deepEqual",
  "notDeepEqual",
  "deepStrictEqual",
  "notDeepStrictEqual",
  "strictEqual",
  "notStrictEqual",
  "partialDeepStrictEqual",
  "match",
  "doesNotMatch",
  "throws",
  "rejects",
  "doesNotThrow",
  "doesNotReject",
  "ifError",
]);

function isAssertionName(name: string): boolean {
  return ASSERTION_ROOTS.has(name) || /^assert[A-Z_]/.test(name);
}

function contextAssertion({ scope, contexts, parents }: TestAnalysis, node: Node): boolean {
  const member = node.type === "MemberExpression";
  if (member && memberName(node) !== "expect") return false;
  const identifier = member ? unwrapExpression(node.object, TYPE_PARENS_CHAIN) : node;
  if (identifier.type !== "Identifier") return false;
  const variable = binding(scope, identifier);
  if (variable?.defs.length !== 1 || variable.references.some((ref) => ref.isWrite())) return false;
  const [def] = variable.defs;
  if (def.type !== "Parameter") return false;
  const name = scopeNode(def.name);
  if (member) return contexts.has(name);
  const parent = parents.get(name);
  const property = parent?.type === "AssignmentPattern" ? parents.get(parent) : parent;
  if (property?.type !== "Property" || propertyKey(property.key, property.computed) !== "expect")
    return false;
  const pattern = parents.get(property);
  return pattern !== undefined && contexts.has(pattern);
}

export function isVitestExpect(
  analysis: TestAnalysis,
  callee: Node,
  allowGlobal: boolean,
): boolean {
  const node = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  return (
    vitestApi(analysis.scope, node, allowGlobal) === "expect" || contextAssertion(analysis, node)
  );
}

function isAssertionCall(analysis: TestAnalysis, callee: Node): boolean {
  let node = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  if (isExternalAssertCall(analysis, node)) return true;
  for (;;) {
    const api = vitestApi(analysis.scope, node);
    if ((api && isAssertionName(api)) || contextAssertion(analysis, node)) return true;
    if (node.type !== "MemberExpression") return false;
    node = unwrapExpression(node.object, TYPE_PARENS_CHAIN);
  }
}

/** An asynchronous check counts only when the test awaits or returns it; no parent is a concise arrow body. */
function observed(parent: Node | undefined): boolean {
  return (
    parent === undefined ||
    parent.type === "AwaitExpression" ||
    parent.type === "ReturnStatement" ||
    isFunctionNode(parent)
  );
}

/** `vi.waitFor` and `vi.waitUntil` reject on timeout, so awaiting one is the check. */
function isWaitCall(analysis: TestAnalysis, callee: Node): boolean {
  if (callee.type !== "MemberExpression") return false;
  const name = memberName(callee);
  return (
    (name === "waitFor" || name === "waitUntil") &&
    vitestApi(analysis.scope, unwrapExpression(callee.object, TYPE_PARENS_CHAIN)) === "vi"
  );
}

function throwsInside(body: Node): boolean {
  let found = false;
  walk(body, (node) => {
    if (found) return false;
    if (node.type === "ThrowStatement") found = true;
  });
  return found;
}

function isExternalAssertCall({ scope }: TestAnalysis, callee: Node): boolean {
  const members: string[] = [];
  let root = callee;
  while (root.type === "MemberExpression") {
    const name = memberName(root);
    if (!name) return false;
    members.unshift(name);
    root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
  }
  const imported = importedBinding(scope, root);
  if (!imported) return false;
  if (NODE_ASSERT_SOURCE.test(imported.source)) {
    if (!imported.namespace) members.unshift(imported.name);
    if (members.length === 0) return false;
    if (members[0] === "default") members.shift();
    if (members[0] === "strict") members.shift();
    return members.length === 0 || (members.length === 1 && NODE_ASSERT_METHODS.has(members[0]));
  }
  if (imported.source !== "chai") return false;
  const chaiAssert = imported.namespace ? members.shift() === "assert" : imported.name === "assert";
  return chaiAssert && members.length <= 1;
}

function calleeName(callee: Node): string {
  return callee.type === "Identifier" ? callee.name : "";
}

function calleeRoot(callee: Node): Node {
  let root = callee;
  while (root.type === "MemberExpression") root = unwrapExpression(root.object, TYPE_PARENS_CHAIN);
  return root;
}

/**
 * A name taken out of what a call returned, as in `const { valid } = tester()` or
 * `const nuxt = tester()`. Doctor cannot read the function behind it, and a discarded call to one is
 * a check helper in the usual harnesses (rule testers, test utilities). A method of a plain call
 * result counts only when awaited, so `const list = make(); list.push(1)` still reports.
 */
function fromCallResult({ scope }: TestAnalysis, callee: Node, parent: Node | undefined): boolean {
  const root = calleeRoot(callee);
  if (root.type !== "Identifier") return false;
  const def = binding(scope, root)?.defs[0];
  if (def?.type !== "Variable") return false;
  const declarator = scopeNode(def.node);
  if (declarator.type !== "VariableDeclarator") return false;
  const init = unwrapExpression(declarator.init, TYPE_PARENS_CHAIN);
  const call =
    init?.type === "AwaitExpression" ? unwrapExpression(init.argument, TYPE_PARENS_CHAIN) : init;
  if (call?.type !== "CallExpression") return false;
  return declarator.id.type !== "Identifier" || parent?.type === "AwaitExpression";
}

/**
 * `new Promise((resolve) => emitter.on('x', () => { if (ok) resolve() }))` settles only when the
 * event arrives, so a test that returns it times out unless the code under test behaves. A
 * `setTimeout(resolve, ms)` settles on its own and only waits.
 */
function settlesOnEvent(node: NodeOf<"NewExpression">): boolean {
  const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
  const executor = unwrapExpression(node.arguments[0], TYPE_PARENS_CHAIN);
  if (callee.type !== "Identifier" || callee.name !== "Promise" || !isFunctionNode(executor))
    return false;
  if (!executor.body) return false;
  const settlers = new Set(
    executor.params.flatMap((param) => (param.type === "Identifier" ? [param.name] : [])),
  );
  let found = false;
  walk(executor.body, (inner) => {
    if (found) return false;
    if (inner.type !== "IfStatement") return;
    walk(inner.consequent, (call) => {
      if (
        call.type === "CallExpression" &&
        call.callee.type === "Identifier" &&
        settlers.has(call.callee.name)
      )
        found = true;
    });
  });
  return found;
}

/** An `await` of something that is not a call waits on a promise another test resolves. */
function awaitsSynchronization(body: Node): boolean {
  let found = false;
  walk(body, (node) => {
    if (found) return false;
    if (
      node.type === "AwaitExpression" &&
      unwrapExpression(node.argument, TYPE_PARENS_CHAIN).type !== "CallExpression"
    )
      found = true;
  });
  return found;
}

/**
 * Whether `body` can make an assertion: it calls `expect`, `assert*` or `expectTypeOf`, calls a
 * same-file function that does (one level), or calls an imported function Doctor cannot read and
 * that may assert. Nested callbacks count, so `await vi.waitFor(() => expect(x))` is an assertion.
 */
export function mayAssert(body: Node, analysis: TestAnalysis, followLocal = true): boolean {
  let found = awaitsSynchronization(body);
  walk(body, (node, parent) => {
    if (found) return false;
    if (node.type === "NewExpression" && observed(parent) && settlesOnEvent(node)) {
      found = true;
      return false;
    }
    if (node.type !== "CallExpression") return;
    if (
      isAssertionCall(analysis, node.callee) ||
      (observed(parent) && isWaitCall(analysis, node.callee))
    ) {
      found = true;
      return;
    }
    const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
    const discarded = parent?.type === "ExpressionStatement" || parent?.type === "AwaitExpression";
    if (discarded && fromCallResult(analysis, callee, parent)) {
      found = true;
      return;
    }
    const name = callee.type === "MemberExpression" ? memberName(callee) : undefined;
    // Cypress commands fail the test when the page or element is missing; Chai chains use `.should(...)`.
    const root = calleeRoot(callee);
    const query = name ?? calleeName(callee);
    if (
      name === "should" ||
      (root.type === "Identifier" && root.name === "cy") ||
      (discarded && THROWING_QUERY.test(query) && (!query.startsWith("find") || observed(parent)))
    ) {
      found = true;
      return;
    }
    if (callee.type !== "Identifier") return;
    const local = resolveFunction(analysis.scope, callee);
    if (local) {
      if (
        followLocal &&
        local.body &&
        (mayAssert(local.body, analysis, false) || throwsInside(local.body))
      )
        found = true;
      return;
    }
    if (!importedBinding(analysis.scope, callee)) return;
    if (discarded || CHECK_NAME.test(callee.name)) found = true;
  });
  return found;
}

/**
 * A body that is one awaited call relies on "does not throw". Declarations and plain assignments
 * before it only set up its arguments.
 */
export function isSingleAwaitedCall(fn: FunctionNode): boolean {
  const { body } = fn;
  if (!body) return false;
  const statement =
    body.type === "BlockStatement" &&
    body.body
      .slice(0, -1)
      .every(
        (item) =>
          item.type === "VariableDeclaration" ||
          (item.type === "ExpressionStatement" && item.expression.type === "AssignmentExpression"),
      )
      ? body.body.at(-1)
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
