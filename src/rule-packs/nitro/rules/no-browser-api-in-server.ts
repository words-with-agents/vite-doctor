import {
  BROWSER_GLOBALS,
  createRule,
  isNitroServerFile,
  isObjectPropertyKey,
  report,
} from "./shared.js";
import {
  parentOf,
  unwrapExpression,
  PARENS,
  TYPE_AND_PARENS,
  type Node,
  type NodeOf,
  memberName,
} from "../../../core/ast.js";

/**
 * Methods of Puppeteer, Playwright, and the ViteHub Browser API that run a function they are given in the page, not in
 * the server. Its body may read `window` and `document`.
 */
const IN_PAGE_METHODS: ReadonlySet<string> = new Set([
  "$$eval",
  "$eval",
  "addInitScript",
  "evaluate",
  "evaluateHandle",
  "evaluateOnNewDocument",
  "waitForFunction",
]);

export const noBrowserApiInServer = createRule({
  meta: {
    id: "nitro/server/no-browser-api",
    title: "Do not use browser APIs in Nitro server files",
    description:
      "Reports window, document, localStorage, sessionStorage, navigator, location, ResizeObserver, and IntersectionObserver used as globals in Nitro server files, unless a typeof x !== 'undefined' check guards the use. Skips a function passed to an in-page API such as page.evaluate, page.$eval, or page.addInitScript, which runs in the browser.",
    why: "Nitro server code may run without browser APIs. Reading an absent global as an identifier throws a ReferenceError. Where navigator or storage APIs exist, they describe or belong to the server runtime, not the visitor's browser.",
    recommendedReplacement:
      "Read request data from the event: getRequestURL(event) for the URL, getRequestHeader(event, 'user-agent') for the browser's user agent, getCookie(event, name) instead of localStorage. Move DOM work to app code that runs in the browser.",
    category: "server",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://nitro.build/guide/routing#request-handler",
    requires: { script: true, nitro: true },
    prefilter: { names: [...BROWSER_GLOBALS] },
  },
  create(ctx) {
    if (!isNitroServerFile(ctx)) return;
    return {
      Identifier(node) {
        if (!BROWSER_GLOBALS.has(node.name)) return;
        const expression = outerParentheses(node);
        const parent = parentOf(expression);
        const navigatorAccess =
          node.name === "navigator" &&
          parent?.type === "MemberExpression" &&
          parent.object === expression
            ? parent
            : undefined;
        const member = memberName(navigatorAccess);
        if (
          ctx.helpers.isTypeOnlyContext(node) ||
          ctx.helpers.isTypeofOperand(expression) ||
          isObjectPropertyKey(node) ||
          ctx.helpers.hasLocalBinding(node) ||
          isInPageFunction(node)
        )
          return;
        const isSameGlobal = (identifier: Node | null | undefined) =>
          identifier?.type === "Identifier" &&
          identifier.name === node.name &&
          !ctx.helpers.hasLocalBinding(identifier);
        if (
          hasEnclosingGuard(node, (test, truthy) => provesDefined(test, truthy, isSameGlobal)) &&
          (!navigatorAccess ||
            member === "userAgent" ||
            hasOptionalContinuation(navigatorAccess) ||
            (member !== undefined &&
              hasEnclosingGuard(
                node,
                (test, truthy) => truthy && testsMemberPresence(test, member, isSameGlobal),
              )))
        )
          return;
        report(
          ctx,
          node,
          "nitro/server/no-browser-api",
          "error",
          "server",
          navigatorAccess && member === "userAgent"
            ? "Where navigator exists, navigator.userAgent describes the server runtime, not the visitor's browser."
            : node.name === "navigator"
              ? "Where it exists, navigator describes the server runtime, not the visitor's browser. Its available properties depend on the runtime."
              : `The server runtime may not provide ${node.name}. If it is absent, reading this identifier can throw a ReferenceError.`,
          navigatorAccess && member === "userAgent"
            ? "Use getRequestHeader(event, 'user-agent')."
            : "Read request data from the event (getRequestURL, getRequestHeader, getCookie) or move browser work to app client code.",
        );
      },
    };
  },
});

const transparent: ReadonlySet<string> = TYPE_AND_PARENS;

function isInPageFunction(node: Node): boolean {
  for (let current = parentOf(node); current; current = parentOf(current)) {
    if (current.type !== "FunctionExpression" && current.type !== "ArrowFunctionExpression")
      continue;
    let argument: Node = current;
    for (
      let parent = parentOf(argument);
      parent && transparent.has(parent.type);
      parent = parentOf(argument)
    )
      argument = parent;
    const call = parentOf(argument);
    if (call?.type !== "CallExpression" || !call.arguments.includes(argument as never)) continue;
    const method = memberName(unwrapExpression(call.callee, TYPE_AND_PARENS), PARENS);
    if (method !== undefined && IN_PAGE_METHODS.has(method)) return true;
  }
  return false;
}

function outerParentheses(node: Node): Node {
  for (
    let parent = parentOf(node);
    parent?.type === "ParenthesizedExpression";
    parent = parentOf(node)
  )
    node = parent;
  return node;
}

/** The expression inside a parenthesis or type wrapper, which leaves an optional chain going. */
function wrappedExpression(node: Node): Node | undefined {
  switch (node.type) {
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSInstantiationExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
      return node.expression;
    default:
      return undefined;
  }
}

function hasOptionalContinuation(access: Node): boolean {
  const expression = outerParentheses(access);
  const first = parentOf(expression);
  if (!first || !continuesChain(first, expression) || !first.optional) return false;

  let chainEnded = false;
  for (
    let node: Node = first, parent = parentOf(node);
    parent;
    node = parent, parent = parentOf(node)
  ) {
    if (continuesChain(parent, node)) {
      if (chainEnded && !parent.optional) return false;
      chainEnded = false;
    } else if (parent.type === "ChainExpression" && parent.expression === node) {
      chainEnded = true;
    } else if (
      (parent.type === "NewExpression" && parent.callee === node) ||
      (parent.type === "TaggedTemplateExpression" && parent.tag === node)
    ) {
      return false;
    } else if (wrappedExpression(parent) !== node) {
      break;
    }
  }
  return true;
}

function continuesChain(
  operation: Node,
  value: Node,
): operation is NodeOf<"MemberExpression" | "CallExpression"> {
  return (
    (operation.type === "MemberExpression" && operation.object === value) ||
    (operation.type === "CallExpression" && operation.callee === value)
  );
}

function testsMemberPresence(
  test: Node,
  member: string,
  isSameGlobal: (node: Node) => boolean,
): boolean {
  if (test.type !== "BinaryExpression" || test.operator !== "in") return false;
  const key = unwrapExpression(test.left, PARENS);
  return (
    key.type === "Literal" &&
    key.value === member &&
    isSameGlobal(unwrapExpression(test.right, PARENS))
  );
}

function provesDefined(
  test: Node,
  truthy: boolean,
  isSameGlobal: (node: Node) => boolean,
): boolean {
  if (test.type !== "BinaryExpression") return false;
  if (!(truthy ? ["!=", "!=="] : ["==", "==="]).includes(test.operator)) return false;
  const left = unwrapExpression(test.left, PARENS);
  const right = unwrapExpression(test.right, PARENS);
  const [operand, kind] = left.type === "UnaryExpression" ? [left, right] : [right, left];
  return (
    operand.type === "UnaryExpression" &&
    operand.operator === "typeof" &&
    isSameGlobal(unwrapExpression(operand.argument, PARENS)) &&
    kind.type === "Literal" &&
    kind.value === "undefined"
  );
}

function hasEnclosingGuard(node: Node, proves: (test: Node, truthy: boolean) => boolean) {
  const implies = (expression: Node, truthy: boolean): boolean => {
    const test = unwrapExpression(expression, PARENS);
    if (test.type === "UnaryExpression" && test.operator === "!")
      return implies(test.argument, !truthy);
    if (test.type === "LogicalExpression") {
      if (test.operator !== "&&" && test.operator !== "||") return false;
      const left = implies(test.left, truthy);
      const right = implies(test.right, truthy);
      return (test.operator === "&&") === truthy ? left || right : left && right;
    }
    return proves(test, truthy);
  };

  for (
    let child: Node = node, parent = parentOf(child);
    parent;
    child = parent, parent = parentOf(child)
  ) {
    if (parent.type === "IfStatement" || parent.type === "ConditionalExpression") {
      if (parent.consequent === child && implies(parent.test, true)) return true;
      if (parent.alternate === child && implies(parent.test, false)) return true;
    } else if (parent.type === "LogicalExpression" && parent.right === child) {
      if (parent.operator === "&&" && implies(parent.left, true)) return true;
      if (parent.operator === "||" && implies(parent.left, false)) return true;
    }
  }
  return false;
}
