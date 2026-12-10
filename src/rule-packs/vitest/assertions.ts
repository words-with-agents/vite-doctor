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
import {
  binding,
  constDeclaration,
  importedBinding,
  resolveFunction,
  vitestApi,
} from "./bindings.js";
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
  if (isExternalAssertCall(analysis, node) || isSuperTestAssertion(analysis, node)) return true;
  for (;;) {
    const api = vitestApi(analysis.scope, node);
    if ((api && isAssertionName(api)) || contextAssertion(analysis, node)) return true;
    if (node.type !== "MemberExpression") return false;
    node = unwrapExpression(node.object, TYPE_PARENS_CHAIN);
  }
}

function isSuperTestAssertion({ scope }: TestAnalysis, callee: Node): boolean {
  if (callee.type !== "MemberExpression" || memberName(callee) !== "expect") return false;
  let receiver: Node | null | undefined = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
  const seen = new Set<Node>();
  while (receiver) {
    if (receiver.type === "Identifier") {
      const declaration = constDeclaration(scope, receiver);
      if (!declaration || seen.has(declaration)) return false;
      seen.add(declaration);
      receiver = unwrapExpression(declaration.init, TYPE_PARENS_CHAIN);
    } else if (receiver.type === "CallExpression") {
      const called: Node = unwrapExpression(receiver.callee, TYPE_PARENS_CHAIN);
      const imported = importedBinding(scope, called);
      if (imported?.source === "supertest" && !imported.namespace)
        return imported.name === "default" || imported.name === "agent";
      if (called.type !== "MemberExpression") return false;
      const object: Node = unwrapExpression(called.object, TYPE_PARENS_CHAIN);
      const factory = importedBinding(scope, object);
      if (factory?.source === "supertest") {
        const method = memberName(called);
        return factory.namespace
          ? method === "agent" || method === "default"
          : factory.name === "default" && method === "agent";
      }
      receiver = object;
    } else {
      return false;
    }
  }
  return false;
}

function belongsToBody(node: Node, body: Node, { parents }: TestAnalysis): boolean {
  for (let current: Node | undefined = node; current; current = parents.get(current)) {
    if (current === body) return true;
    if (isFunctionNode(current)) return false;
  }
  return false;
}

function observed(node: Node, body: Node, analysis: TestAnalysis): boolean {
  const { parents, scope } = analysis;
  for (let current = node; ;) {
    if (current === body) return true;
    const parent = parents.get(current);
    if (!parent) return false;
    if (parent.type === "AwaitExpression" || parent.type === "ReturnStatement")
      return belongsToBody(parent, body, analysis);
    if (
      unwrapExpression(parent, TYPE_PARENS_CHAIN) === unwrapExpression(current, TYPE_PARENS_CHAIN)
    ) {
      current = parent;
      continue;
    }
    if (parent.type !== "ArrayExpression") return false;
    let input: Node = parent;
    let aggregate = parents.get(input);
    while (aggregate && unwrapExpression(aggregate, TYPE_PARENS_CHAIN) === parent) {
      input = aggregate;
      aggregate = parents.get(input);
    }
    if (aggregate?.type !== "CallExpression" || aggregate.arguments[0] !== input) return false;
    const callee = unwrapExpression(aggregate.callee, TYPE_PARENS_CHAIN);
    if (callee.type !== "MemberExpression" || memberName(callee) !== "all") return false;
    const receiver = unwrapExpression(callee.object, TYPE_PARENS_CHAIN);
    if (
      receiver.type !== "Identifier" ||
      receiver.name !== "Promise" ||
      scope.references.get(receiver)?.resolved !== null
    )
      return false;
    current = aggregate;
  }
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

export function escapesCatch(node: Node, body: Node, { parents }: TestAnalysis): boolean {
  for (let child = node; child !== body;) {
    const parent = parents.get(child);
    if (!parent) break;
    if (parent.type === "TryStatement" && parent.block === child && parent.handler) return false;
    child = parent;
  }
  return true;
}

function throwsInside(body: Node, analysis: TestAnalysis): boolean {
  let found = false;
  walk(body, (node) => {
    if (found || isFunctionNode(node)) return false;
    if (node.type === "ThrowStatement") found = escapesCatch(node, body, analysis);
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

/**
 * Whether `body` can make an assertion: it calls `expect`, `assert*` or `expectTypeOf`, calls a
 * same-file function that does (one level), or calls an imported function Doctor cannot read and
 * that may assert. Nested callbacks count, so `await vi.waitFor(() => expect(x))` is an assertion.
 */
export function mayAssert(
  body: Node,
  analysis: TestAnalysis,
  context: "test" | "hook",
  followLocal = true,
  observeAsync = true,
): boolean {
  let found = false;
  const observes = (node: Node) => observeAsync && observed(node, body, analysis);
  walk(body, (node, parent) => {
    if (found) return false;
    if (node.type === "NewExpression" && settlesOnEvent(node)) {
      found = observes(node);
      return false;
    }
    if (node.type !== "CallExpression") return;
    const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
    if (isWaitCall(analysis, callee)) {
      found = observes(node);
      return false;
    }
    if (isAssertionCall(analysis, callee)) {
      found = true;
      return;
    }
    const local =
      callee.type === "Identifier" ? resolveFunction(analysis.scope, callee) : undefined;
    if (local) {
      const observedCall = observes(node);
      if (
        followLocal &&
        local.body &&
        (!local.async || observedCall) &&
        (mayAssert(local.body, analysis, context, false, observedCall) ||
          throwsInside(local.body, analysis))
      )
        found = true;
      return;
    }
    const name = callee.type === "MemberExpression" ? memberName(callee) : undefined;
    // Cypress commands fail the test when the page or element is missing; Chai chains use `.should(...)`.
    const root = calleeRoot(callee);
    const query = name ?? calleeName(callee);
    if (name === "should" || (root.type === "Identifier" && root.name === "cy")) {
      found = true;
      return;
    }
    if (query.startsWith("find") && THROWING_QUERY.test(query)) {
      found = observes(node);
      return;
    }
    const discarded = parent?.type === "ExpressionStatement" || parent?.type === "AwaitExpression";
    if (
      discarded &&
      ((context === "test" && fromCallResult(analysis, callee, parent)) ||
        THROWING_QUERY.test(query))
    ) {
      found = true;
      return;
    }
    if (callee.type !== "Identifier") return;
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
