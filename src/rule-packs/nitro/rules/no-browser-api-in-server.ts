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
  TYPE_PARENS_CHAIN,
  type Node,
  type NodeOf,
  memberName,
  moduleExportName,
  propertyName,
  scopeNode,
  setParent,
  walk,
} from "../../../core/ast.js";
import {
  analyzeScript,
  scopeDialect,
  type ScopeVariable,
} from "../../../core/internal/script-scope.js";

const PLAYWRIGHT_MODULES = new Set(["playwright", "playwright-core", "@playwright/test"]);
const PLAYWRIGHT_ENGINES = new Set(["chromium", "firefox", "webkit"]);
const PUPPETEER_MODULES = new Set(["puppeteer", "puppeteer-core"]);
const VITEHUB_BROWSER_MODULES = new Set(["vite-hub/browser", "@vite-hub/browser"]);
const VITEHUB_PLAYWRIGHT_MODULES = new Set([
  "vite-hub/browser/controllers/playwright",
  "@vite-hub/browser/controllers/playwright",
]);
const BROWSER_MODULES: ReadonlySet<string> = new Set([
  ...PLAYWRIGHT_MODULES,
  ...PUPPETEER_MODULES,
  ...VITEHUB_BROWSER_MODULES,
  ...VITEHUB_PLAYWRIGHT_MODULES,
]);

export const noBrowserApiInServer = createRule({
  meta: {
    id: "nitro/server/no-browser-api",
    title: "Do not use browser APIs in Nitro server files",
    description:
      "Reports window, document, localStorage, sessionStorage, navigator, location, ResizeObserver, and IntersectionObserver used as globals in Nitro server files, unless a typeof x !== 'undefined' check guards the use. Skips functions passed in the browser callback position of APIs such as page.evaluate or locator.evaluateAll when the receiver traces to a recognized browser library import. A named function declared in the same file counts when every runtime use passes it to such an API and the file does not export it. An imported function is checked in its own file, where its server callers are not known.",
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
    let bindings: ReturnType<typeof scriptBindings> | undefined;
    const bindingOf: BindingLookup = (node) => {
      bindings ??= scriptBindings(ctx.file.text, ctx.file.path);
      return bindings.get(node.start);
    };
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
          isInPageFunction(node, bindingOf)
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

function scriptBindings(text: string, path: string) {
  const bindings = new Map<number, ScopeVariable>();
  const scope = analyzeScript(text, scopeDialect(path));
  if (!scope) return bindings;
  for (const reference of scope.references.values()) {
    if (reference.resolved) bindings.set(reference.identifier.range[0], reference.resolved);
  }
  for (const variable of scope.scopeManager.scopes.flatMap((item) => item.variables)) {
    for (const definition of variable.defs) bindings.set(definition.name.range[0], variable);
  }
  if (
    scope.ast.body.some(
      (node) => node.type === "ImportDeclaration" && BROWSER_MODULES.has(node.source.value),
    )
  )
    walk(scope.ast, (node, parent) => {
      if (parent) setParent(node, parent);
    });
  return bindings;
}

type BindingLookup = (node: Node) => ScopeVariable | undefined;

type BrowserLibrary = "playwright" | "puppeteer" | "vitehub";
type ReturnShape = "direct" | "tuple";
type Receiver =
  | {
      library: BrowserLibrary;
      kind:
        | "module"
        | "launcher"
        | "factory"
        | "definition"
        | "browser"
        | "client"
        | "pageSession"
        | "controllerModule"
        | "controllerFactory"
        | "controller"
        | "control"
        | "controllerClient"
        | "context"
        | "page"
        | "frame"
        | "locator";
    }
  | {
      library: "vitehub";
      kind: "handlerContext" | "definitionBrowser" | "clientSession";
      returnShape: ReturnShape;
    }
  | { library: "vitehub"; kind: "result"; direct?: Receiver; tuple?: Receiver; pending: boolean };

function viteHubResult(shape: ReturnShape, data: Receiver): Receiver {
  return { library: "vitehub", kind: "result", [shape]: data, pending: true };
}

function directReceiver(receiver: Receiver | undefined): Receiver | undefined {
  return receiver?.kind === "result" ? (receiver.pending ? undefined : receiver.direct) : receiver;
}

function viteHubHandlerContext(
  parameter: Node,
  bindingOf: BindingLookup,
  seen: Set<ScopeVariable>,
): Receiver | undefined {
  const handler = parentOf(parameter);
  if (
    (handler?.type !== "FunctionExpression" && handler?.type !== "ArrowFunctionExpression") ||
    handler.params[1] !== parameter
  )
    return;
  const property = parentOf(handler);
  if (property?.type !== "Property" || property.kind !== "init" || property.value !== handler)
    return;
  const method = propertyName(property, PARENS);
  if (method !== "handler" && method !== "run") return;
  const options = parentOf(property);
  if (options?.type !== "ObjectExpression") return;
  const call = parentOf(options);
  if (call?.type !== "CallExpression" || call.arguments[0] !== options) return;
  if (browserReceiver(call.callee, bindingOf, seen)?.kind === "definition")
    return {
      library: "vitehub",
      kind: "handlerContext",
      returnShape: method === "handler" ? "direct" : "tuple",
    };
}

function viteHubMember(
  receiver: Receiver | undefined,
  name: string | undefined,
): Receiver | undefined {
  if (receiver?.library !== "vitehub") return;
  if (receiver.kind === "handlerContext" && name === "browser")
    return { ...receiver, kind: "definitionBrowser" };
  if (receiver.kind === "pageSession" && name === "page")
    return { library: "vitehub", kind: "page" };
  if (receiver.kind === "control" && name === "client")
    return { library: "vitehub", kind: "controllerClient" };
  if (
    receiver.kind === "controllerClient" &&
    (name === "browser" || name === "context" || name === "page")
  )
    return { library: "playwright", kind: name };
  if (receiver.kind === "controllerModule" && name === "playwright")
    return { library: "vitehub", kind: "controllerFactory" };
}

function destructuredElement(name: Node, pattern: Node, init: Receiver | undefined) {
  if (
    pattern.type === "ArrayPattern" &&
    pattern.elements[1] === name &&
    init?.kind === "result" &&
    !init.pending
  )
    return init.tuple;
}

function destructuredMember(name: Node, pattern: Node): string | undefined {
  const property = parentOf(name);
  if (
    pattern.type === "ObjectPattern" &&
    property?.type === "Property" &&
    parentOf(property) === pattern &&
    property.value === name
  )
    return propertyName(property, PARENS);
}

function browserReceiver(
  input: Node | null | undefined,
  bindingOf: BindingLookup,
  seen = new Set<ScopeVariable>(),
): Receiver | undefined {
  const node = unwrapExpression(input, TYPE_PARENS_CHAIN);
  if (node?.type === "AwaitExpression") {
    const result = browserReceiver(node.argument, bindingOf, seen);
    if (result?.kind === "result") return { ...result, pending: false };
    return result;
  }
  if (node?.type === "Identifier") {
    const binding = bindingOf(node);
    if (binding?.defs.length !== 1 || seen.has(binding)) return;
    seen.add(binding);
    const definition = binding.defs[0];
    if (definition.type === "Parameter") {
      if (binding.references.some((reference) => reference.isWrite())) return;
      const name = scopeNode(definition.name);
      const property = parentOf(name);
      if (property?.type === "Property" && property.value === name) {
        const pattern = parentOf(property);
        if (pattern?.type === "ObjectPattern")
          return viteHubMember(
            viteHubHandlerContext(pattern, bindingOf, seen),
            propertyName(property, PARENS),
          );
      }
      return viteHubHandlerContext(name, bindingOf, seen);
    }
    if (
      definition.type === "Variable" &&
      definition.parent.kind === "const" &&
      !binding.references.some((reference) => !reference.init && reference.isWrite())
    ) {
      const pattern = scopeNode(definition.node.id);
      const name = scopeNode(definition.name);
      const init = scopeNode(definition.node.init);
      if (pattern.type === "Identifier") return browserReceiver(init, bindingOf, seen);
      const member = destructuredMember(name, pattern);
      if (member)
        return viteHubMember(directReceiver(browserReceiver(init, bindingOf, seen)), member);
      return destructuredElement(name, pattern, browserReceiver(init, bindingOf, seen));
    }
    if (
      definition.type !== "ImportBinding" ||
      definition.parent.type !== "ImportDeclaration" ||
      definition.parent.importKind === "type"
    )
      return;
    const source = String(definition.parent.source.value);
    const specifier = scopeNode(definition.node);
    if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type")
      return browserExport(source, moduleExportName(specifier.imported));
    if (
      specifier.type !== "ImportNamespaceSpecifier" &&
      specifier.type !== "ImportDefaultSpecifier"
    )
      return;
    if (
      PLAYWRIGHT_MODULES.has(source) &&
      (source !== "@playwright/test" || specifier.type === "ImportNamespaceSpecifier")
    )
      return { library: "playwright", kind: "module" };
    if (PUPPETEER_MODULES.has(source)) return { library: "puppeteer", kind: "launcher" };
    if (specifier.type !== "ImportNamespaceSpecifier") return;
    if (VITEHUB_BROWSER_MODULES.has(source)) return { library: "vitehub", kind: "module" };
    if (VITEHUB_PLAYWRIGHT_MODULES.has(source))
      return { library: "vitehub", kind: "controllerModule" };
    return;
  }
  if (node?.type === "MemberExpression")
    return moduleMember(
      directReceiver(browserReceiver(node.object, bindingOf, seen)),
      memberName(node, PARENS),
    );
  if (node?.type !== "CallExpression") return;
  const callee = unwrapExpression(node.callee, TYPE_PARENS_CHAIN);
  if (callee.type !== "MemberExpression")
    return factoryCall(browserReceiver(callee, bindingOf, seen));
  const receiver = directReceiver(browserReceiver(callee.object, bindingOf, seen));
  if (!receiver) return;
  const method = memberName(callee, PARENS);
  const created = factoryCall(moduleMember(receiver, method));
  if (created) return created;
  const { library, kind } = receiver;
  if (kind === "definitionBrowser" && method === "open")
    return viteHubResult(receiver.returnShape, { library, kind: "pageSession" });
  switch (method) {
    case "open":
    case "claim":
      if (kind === "client")
        return {
          library: "vitehub",
          kind: "result",
          direct: { library: "vitehub", kind: "clientSession", returnShape: "direct" },
          tuple: { library: "vitehub", kind: "clientSession", returnShape: "tuple" },
          pending: true,
        };
      break;
    case "attach":
      if (
        kind === "clientSession" &&
        browserReceiver(node.arguments[0], bindingOf, seen)?.kind === "controller"
      )
        return viteHubResult(receiver.returnShape, { library, kind: "control" });
      break;
    case "launch":
    case "connect":
      if (kind === "launcher") return { library, kind: "browser" };
      break;
    case "connectOverCDP":
      if (kind === "launcher" && library === "playwright") return { library, kind: "browser" };
      break;
    case "launchPersistentContext":
      if (kind === "launcher" && library === "playwright") return { library, kind: "context" };
      break;
    case "newContext":
      if (kind === "browser" && library === "playwright") return { library, kind: "context" };
      break;
    case "createBrowserContext":
      if (kind === "browser" && library === "puppeteer") return { library, kind: "context" };
      break;
    case "newPage":
      if (library !== "vitehub" && (kind === "browser" || kind === "context"))
        return { library, kind: "page" };
      break;
    case "mainFrame":
      if (kind === "page") return { library, kind: "frame" };
      break;
    case "frame":
      if (kind === "page" && library === "playwright") return { library, kind: "frame" };
      break;
    case "locator":
      if (library === "playwright" && (kind === "page" || kind === "frame" || kind === "locator"))
        return { library, kind: "locator" };
      break;
  }
}

function moduleMember(
  receiver: Receiver | undefined,
  name: string | undefined,
): Receiver | undefined {
  if (receiver?.kind === "module" && name) {
    if (receiver.library === "playwright" && PLAYWRIGHT_ENGINES.has(name))
      return { library: "playwright", kind: "launcher" };
    if (receiver.library === "vitehub" && name === "defineBrowser")
      return { library: "vitehub", kind: "definition" };
    if (receiver.library === "vitehub" && name === "createBrowser")
      return { library: "vitehub", kind: "factory" };
  }
  return viteHubMember(receiver, name);
}

function factoryCall(factory: Receiver | undefined): Receiver | undefined {
  if (factory?.kind === "factory")
    return { library: factory.library, kind: factory.library === "vitehub" ? "client" : "browser" };
  if (factory?.kind === "controllerFactory") return { library: "vitehub", kind: "controller" };
}

function browserExport(source: string, name: string): Receiver | undefined {
  if (PLAYWRIGHT_MODULES.has(source) && PLAYWRIGHT_ENGINES.has(name))
    return { library: "playwright", kind: "launcher" };
  if (PUPPETEER_MODULES.has(source) && (name === "launch" || name === "connect"))
    return { library: "puppeteer", kind: "factory" };
  if (VITEHUB_BROWSER_MODULES.has(source) && name === "defineBrowser")
    return { library: "vitehub", kind: "definition" };
  if (VITEHUB_BROWSER_MODULES.has(source) && name === "createBrowser")
    return { library: "vitehub", kind: "factory" };
  if (VITEHUB_PLAYWRIGHT_MODULES.has(source) && name === "playwright")
    return { library: "vitehub", kind: "controllerFactory" };
}

function callbackIndex(method: string | undefined, { kind, library }: Receiver) {
  const pageOrFrame = kind === "page" || kind === "frame";
  switch (method) {
    case "evaluate":
    case "evaluateHandle":
      if (pageOrFrame || kind === "locator") return 0;
      break;
    case "$eval":
    case "$$eval":
      if (pageOrFrame) return 1;
      break;
    case "waitForFunction":
      if (pageOrFrame) return 0;
      break;
    case "evaluateAll":
      if (kind === "locator") return 0;
      break;
    case "addInitScript":
      if (library !== "puppeteer" && (kind === "page" || kind === "context")) return 0;
      break;
    case "evaluateOnNewDocument":
      if (library === "puppeteer" && kind === "page") return 0;
      break;
  }
}

const callbackWrappers: ReadonlySet<string> = TYPE_AND_PARENS;

function isInPageFunction(node: Node, bindingOf: BindingLookup): boolean {
  for (let current = parentOf(node); current; current = parentOf(current)) {
    if (current.type === "FunctionDeclaration") {
      if (current.id && namedInPageFunction(current.id, current, bindingOf)) return true;
      continue;
    }
    if (current.type !== "FunctionExpression" && current.type !== "ArrowFunctionExpression")
      continue;
    const argument = outerWrappers(current);
    if (isPageCallback(argument, bindingOf)) return true;
    const declarator = parentOf(argument);
    const declaration = declarator && parentOf(declarator);
    if (
      declarator?.type === "VariableDeclarator" &&
      declarator.init === argument &&
      declarator.id.type === "Identifier" &&
      declaration?.type === "VariableDeclaration" &&
      declaration.kind === "const" &&
      namedInPageFunction(declarator.id, declaration, bindingOf)
    )
      return true;
  }
  return false;
}

/** A local function that the file never exports or calls and only passes to an in-page API. */
function namedInPageFunction(name: Node, declaration: Node, bindingOf: BindingLookup): boolean {
  if (isDirectlyExported(declaration)) return false;
  const binding = bindingOf(name);
  if (!binding) return false;
  const definitions = binding.defs.filter((definition) => {
    const node = scopeNode(definition.node);
    return (
      declaration.type !== "FunctionDeclaration" ||
      node.type !== "TSDeclareFunction" ||
      isDirectlyExported(node)
    );
  });
  if (definitions.length !== 1) return false;

  let hasPageCallback = false;
  for (const reference of binding.references) {
    if (reference.init) continue;
    if (!reference.isReadOnly()) return false;
    const identifier = scopeNode(reference.identifier);
    if (isTypeQueryReference(identifier)) continue;
    if (!isPageCallback(outerWrappers(identifier), bindingOf)) return false;
    hasPageCallback = true;
  }
  return hasPageCallback;
}

function isDirectlyExported(declaration: Node): boolean {
  const parent = parentOf(declaration);
  return parent?.type === "ExportNamedDeclaration" || parent?.type === "ExportDefaultDeclaration";
}

function isTypeQueryReference(identifier: Node): boolean {
  let name = identifier;
  let parent = parentOf(name);
  while (parent?.type === "TSQualifiedName") {
    name = parent;
    parent = parentOf(name);
  }
  return parent?.type === "TSTypeQuery" && parent.exprName === name;
}

function outerWrappers(node: Node): Node {
  for (
    let parent = parentOf(node);
    parent && callbackWrappers.has(parent.type);
    parent = parentOf(node)
  )
    node = parent;
  return node;
}

function isPageCallback(argument: Node, bindingOf: BindingLookup): boolean {
  const call = parentOf(argument);
  if (call?.type !== "CallExpression") return false;
  const index = call.arguments.findIndex((value) => value === argument);
  if (
    index < 0 ||
    index > 1 ||
    call.arguments.slice(0, index).some((value) => value.type === "SpreadElement")
  )
    return false;
  const callee = unwrapExpression(call.callee, TYPE_PARENS_CHAIN);
  if (callee.type !== "MemberExpression") return false;
  const receiver = browserReceiver(callee.object, bindingOf);
  return receiver !== undefined && callbackIndex(memberName(callee, PARENS), receiver) === index;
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
