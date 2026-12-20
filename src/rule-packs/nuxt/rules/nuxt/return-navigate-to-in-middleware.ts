import {
  createRule,
  isServerRuntimeFile,
  nearestFunctionOrProgram,
  walkScriptLocal,
} from "./shared.js";
import { isNuxtAppExport } from "./nuxt-app-binding.js";
import { diagnostics } from "../../diagnostics.js";
import { NUXT_ROUTER_SOURCES, routingCalleeName, routingReferences } from "./routing-bindings.js";
import { fileScriptScope, namedValueImport } from "../../../../core/internal/script-scope.js";
import type { RuleContext } from "../../../../core/index.js";
import {
  AWAIT,
  isFunctionNode,
  parentOf,
  scopeNode,
  unwrapExpression,
  TYPE_AND_PARENS,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";

// What may sit between navigateTo() and the statement or expression that uses its result.
const NAVIGATION_WRAPPERS: ReadonlySet<string> = new Set([...TYPE_AND_PARENS, ...AWAIT]);

export const returnNavigateToInMiddleware = createRule({
  meta: {
    id: "nuxt/routing/return-navigateto-in-middleware",
    title: "Return navigateTo in route middleware",
    category: "routing",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "safe",
    docsUrl: "https://nuxt.com/docs/4.x/api/utils/navigate-to#within-route-middleware",
    requires: { script: true, nuxt: true },
    prefilter: { calls: ["navigateTo"] },
  },
  create(ctx) {
    if (!/(^|\/)middleware\//.test(ctx.file.relativePath) || isServerRuntimeFile(ctx)) return;
    let handlers: Set<number> | undefined;
    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee, TYPE_AND_PARENS);
        if (callee.type !== "Identifier" || callee.name !== "navigateTo") return;
        if (!isNuxtRedirect(ctx, callee)) return;
        const expression = navigationExpression(node);
        if (isReturned(expression)) return;
        const statement = parentOf(expression);
        const owner = nearestFunctionOrProgram(expression);
        handlers ??= middlewareHandlers(ctx);
        const inHandler = isFunctionNode(owner) && handlers.has(owner.start);
        let inCallback = false;
        for (
          let ancestor = parentOf(owner);
          !inHandler && ancestor;
          ancestor = parentOf(ancestor)
        ) {
          if (isFunctionNode(ancestor) && handlers.has(ancestor.start)) {
            inCallback = true;
            break;
          }
        }
        ctx.report(
          diagnostics.NUXT0052({
            why: inCallback
              ? "This navigateTo() runs inside a nested function, so its result never reaches the route middleware and Nuxt cannot stop or redirect the navigation."
              : inHandler
                ? "Route middleware must return navigateTo() so Nuxt can stop or redirect the navigation."
                : "This navigateTo() result is discarded, and Doctor cannot verify the enclosing code is a route middleware handler.",
            fix: inCallback
              ? "Move the check out of the nested function and return navigateTo() from the route middleware itself."
              : "Return the navigateTo() result from the route middleware.",
          }),
          {
            ruleId: "nuxt/routing/return-navigateto-in-middleware",
            severity: "error",
            category: "routing",
            file: ctx.file.path,
            range: ctx.range(node),
            fix:
              statement?.type === "ExpressionStatement" && inHandler
                ? {
                    kind: "safe",
                    edits: [
                      { range: { start: statement.start, end: statement.start }, text: "return " },
                    ],
                  }
                : null,
          },
        );
      },
    };
  },
});

function isNuxtRedirect(ctx: RuleContext, callee: NodeOf<"Identifier">): boolean {
  const nuxt = ctx.project.nuxt;
  const reference = routingReferences(ctx).get(callee.start);
  if (!reference) return false;
  // Routing falls back to spelling for stale manifests. A known override makes that unsafe.
  if (nuxt && !nuxt.autoImportsAuthoritative) {
    const definition = reference.resolved?.defs.at(0);
    const binding = definition && namedValueImport(definition);
    if (!reference.resolved || binding?.source === "#imports") {
      const name = binding?.imported ?? callee.name;
      const entry =
        nuxt.runtimeAutoImportEntries?.find((item) => (item.as ?? item.name) === name) ??
        nuxt.autoImports.get(name);
      if (
        entry &&
        (entry.type ||
          entry.name !== "navigateTo" ||
          !(
            NUXT_ROUTER_SOURCES.test(entry.from) ||
            (entry.from === "#imports" && entry.kind === "nuxt")
          ))
      )
        return false;
    }
  }
  if (routingCalleeName(ctx, callee, NUXT_ROUTER_SOURCES) === "navigateTo") return true;
  if (!nuxt) return false;
  if (
    !nuxt.runtimeAutoImportEntries &&
    isNuxtAppExport(reference, nuxt, "navigateTo", "composables/router")
  )
    return true;
  // A partial manifest may omit the built-in entirely.
  return (
    !reference.resolved &&
    nuxt.autoImportEnabled &&
    !nuxt.autoImports.has(callee.name) &&
    !nuxt.runtimeAutoImportEntries?.some((item) => (item.as ?? item.name) === callee.name)
  );
}

function middlewareHandlers(ctx: RuleContext): Set<number> {
  const handlers = new Set<number>();
  const program = fileScriptScope(ctx)?.ast;
  if (!program) return handlers;
  const references = routingReferences(ctx);
  const nuxtCallee = (node: NodeOf<"CallExpression">) =>
    routingCalleeName(ctx, node.callee, NUXT_ROUTER_SOURCES);

  function resolve(input: Node | null | undefined, seen = new Set<Node>()): Node | undefined {
    const node = unwrapExpression(input, TYPE_AND_PARENS);
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (node.type === "Identifier") {
      const binding = references.get(node.start)?.resolved;
      if (
        binding?.defs.length !== 1 ||
        binding.references.some((ref) => ref.isWrite() && !ref.init)
      )
        return;
      const definition = binding.defs[0];
      if (definition.type === "FunctionName" && definition.node.type === "FunctionDeclaration")
        return scopeNode(definition.node);
      if (
        definition.type === "Variable" &&
        definition.parent.kind === "const" &&
        definition.node.id.type === "Identifier"
      )
        return resolve(scopeNode(definition.node.init), seen);
      return;
    }
    if (node.type === "CallExpression" && nuxtCallee(node) === "defineNuxtRouteMiddleware")
      return resolve(node.arguments.at(0), seen);
    return node;
  }

  function add(handler: Node | undefined) {
    if (isFunctionNode(handler) && !handler.generator) handlers.add(handler.start);
  }

  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") add(resolve(statement.declaration));
  }
  walkScriptLocal(program, (node) => {
    if (node.type !== "CallExpression" || nuxtCallee(node) !== "addRouteMiddleware") return;
    const firstArgument = node.arguments.at(0);
    const secondArgument = node.arguments.at(1);
    if (firstArgument?.type === "SpreadElement") return;
    const first = resolve(firstArgument);
    if (isFunctionNode(first)) {
      add(first);
    } else if (
      secondArgument &&
      secondArgument.type !== "SpreadElement" &&
      (first?.type !== "Literal" || typeof first.value === "string")
    ) {
      add(resolve(secondArgument));
    }
  });
  return handlers;
}

function navigationExpression(node: Node): Node {
  let current = node;
  for (
    let parent = parentOf(node);
    parent && NAVIGATION_WRAPPERS.has(parent.type);
    parent = parentOf(parent)
  )
    current = parent;
  return current;
}

function isReturned(node: Node): boolean {
  const parent = parentOf(node);
  if (!parent) return false;
  if (parent.type === "ReturnStatement" && parent.argument === node) return true;
  if (parent.type === "ArrowFunctionExpression" && parent.body === node) return true;
  if (
    parent.type === "ConditionalExpression" &&
    (parent.consequent === node || parent.alternate === node)
  )
    return isReturned(navigationExpression(parent));
  if (parent.type === "LogicalExpression" && parent.right === node)
    return isReturned(navigationExpression(parent));
  return false;
}
