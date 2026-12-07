import type { RuleContext } from "../../../../core/index.js";
import { resolveLexicalBinding } from "../../../../core/internal/request-values.js";
import { calleeImportName } from "./module-scope-state.js";
import { createRule, nearestFunctionOrProgram, report } from "./shared.js";
import {
  parentOf,
  unwrapExpression,
  TYPE_AND_PARENS,
  type FunctionNode,
  type Node,
} from "../../../../core/ast.js";
import type { Program } from "oxc-parser";

const DATA_COMPOSABLES = new Set(["useFetch", "useAsyncData"]);
const NUXT_SOURCES = /^(?:#app|nuxt\/(?:dist\/)?app)(?:\/|\.[cm]?[jt]s$|$)/;
const WRAPPER_NAME = /^use[A-Z]\w*$/;

export const noAwaitInsideCustomWrapper = createRule({
  meta: {
    id: "nuxt/fetch/no-await-inside-custom-wrapper",
    title: "Do not await inside custom useFetch/useAsyncData wrappers",
    category: "fetching",
    severity: "error",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/api/composables/use-fetch#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    return {
      AwaitExpression(node) {
        const wrapper = nearestFunctionOrProgram(node);
        if (!WRAPPER_NAME.test(functionName(wrapper) ?? "")) return;
        if (!awaitsDataComposable(ctx, node.argument, wrapper)) return;
        const wrapperName = functionName(wrapper) ?? "this composable";
        report(
          ctx,
          node,
          "nuxt/fetch/no-await-inside-custom-wrapper",
          "error",
          "fetching",
          `Awaiting useFetch/useAsyncData here makes ${wrapperName}() return a plain Promise and drops the Nuxt context for code after the await.`,
          "Return the useFetch() or useAsyncData() call without await; callers can await it in setup.",
        );
      },
    };
  },
});

function functionName(fn: FunctionNode | Program | null): string | null {
  if (fn?.type === "FunctionDeclaration") return fn.id?.name ?? null;
  if (fn?.type !== "FunctionExpression" && fn?.type !== "ArrowFunctionExpression") return null;
  let parent = parentOf(fn);
  while (parent && unwrapExpression(parent, TYPE_AND_PARENS) === fn) parent = parentOf(parent);
  if (
    parent?.type === "VariableDeclarator" &&
    unwrapExpression(parent.init, TYPE_AND_PARENS) === fn
  )
    return parent.id.type === "Identifier" ? parent.id.name : null;
  return fn.id?.name ?? null;
}

function isDataComposableCall(ctx: RuleContext, expression: Node | null | undefined) {
  const node = unwrapExpression(expression, TYPE_AND_PARENS);
  if (node?.type !== "CallExpression") return false;
  const name = calleeImportName(
    ctx,
    unwrapExpression(node.callee, TYPE_AND_PARENS),
    (source) => NUXT_SOURCES.test(source.replace(/^(?:.*\/)?node_modules\//, "")),
    { fallbackOnStaleAutoImports: true },
  );
  return name !== null && DATA_COMPOSABLES.has(name);
}

function awaitsDataComposable(
  ctx: RuleContext,
  operand: Node,
  wrapper: FunctionNode | Program | null,
) {
  const argument = unwrapExpression(operand, TYPE_AND_PARENS);
  if (isDataComposableCall(ctx, argument)) return true;
  if (argument.type !== "Identifier") return false;
  const declarator = resolveLexicalBinding(argument);
  const declaration = parentOf(declarator);
  return (
    declarator?.type === "VariableDeclarator" &&
    declarator.id.type === "Identifier" &&
    declaration?.type === "VariableDeclaration" &&
    declaration.kind === "const" &&
    nearestFunctionOrProgram(declarator) === wrapper &&
    isDataComposableCall(ctx, declarator.init)
  );
}
