import type { RuleContext } from "../../../core/index.js";
import { fileTextScope } from "../../../core/internal/script-scope.js";
import { createRule, isNitroServerFile, report } from "./shared.js";
import { scopeProgram, type Node, walk } from "../../../core/ast.js";

const clientComposables = new Set([
  "useRoute",
  "useRouter",
  "useState",
  "useFetch",
  "useAsyncData",
  "useHead",
  "useSeoMeta",
]);

const composableFix: Record<string, string> = {
  useRoute: "Use getRouterParam(event, name), getQuery(event), or getRequestURL(event).",
  useRouter: "Use getRouterParam(event, name), getQuery(event), or getRequestURL(event).",
  useFetch:
    "Call $fetch(url) directly and await it; on Nitro 2 use event.$fetch(url) to forward the request's headers to an internal route.",
  useAsyncData:
    "Call $fetch(url) directly and await it; on Nitro 2 use event.$fetch(url) to forward the request's headers to an internal route.",
  useState: "Keep per-request values in local variables or on event.context.",
  useHead:
    "Head tags are set while rendering the app. Remove the call from the server handler and set them in the page or component.",
  useSeoMeta:
    "Head tags are set while rendering the app. Remove the call from the server handler and set them in the page or component.",
};

export const noClientComposablesInServer = createRule({
  meta: {
    id: "nitro/server/no-client-composables",
    title: "Do not use app composables in Nitro server files",
    description:
      "Reports useRoute, useRouter, useState, useFetch, useAsyncData, useHead, and useSeoMeta calls in Nitro server files, when the name is unresolved or imported from #app or nuxt/app.",
    why: "These composables read the Nuxt app instance and the current Vue component. Nitro server code has neither, and #app is not auto-imported there, so the call fails when the handler runs.",
    recommendedReplacement:
      "Replace useRoute/useRouter with getRouterParam(event, name), getQuery(event), or getRequestURL(event). Replace useFetch/useAsyncData with $fetch(url) (or event.$fetch(url) on Nitro 2). Keep per-request state in local variables or event.context instead of useState, and set useHead/useSeoMeta tags in app pages or components.",
    category: "server",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://nitro.build/guide/routing#request-handler",
    requires: { script: true, nitro: true },
    prefilter: { names: [...clientComposables] },
  },
  create(ctx) {
    if (!isNitroServerFile(ctx)) return;
    const calls = appComposableCalls(ctx);
    return {
      CallExpression(node) {
        const name = calls
          ? calls.get(node.start)
          : node.callee.type === "Identifier" && clientComposables.has(node.callee.name)
            ? node.callee.name
            : undefined;
        if (!name) return;
        report(
          ctx,
          node,
          "nitro/server/no-client-composables",
          "error",
          "server",
          `${name}() is a Nuxt app composable and is not available in Nitro server files.`,
          composableFix[name] ?? "Use event-aware Nitro utilities in server handlers.",
        );
      },
    };
  },
});

function appComposableCalls(ctx: RuleContext): Map<number, string> | undefined {
  const names = clientComposables;
  const result = new Map<number, string>();
  const scope = fileTextScope(ctx);
  if (!scope) return undefined;
  try {
    const appName = (callee: Node): string | undefined => {
      const namespace = callee.type === "MemberExpression";
      const target = namespace ? callee.object : callee;
      if (target.type !== "Identifier") return;
      const name = !namespace
        ? target.name
        : !callee.computed
          ? callee.property.name
          : callee.property.type === "Literal" && typeof callee.property.value === "string"
            ? callee.property.value
            : undefined;
      if (name === undefined) return;
      const variable = scope.references.get(target)?.resolved;
      if (!variable) return !namespace && names.has(name) ? name : undefined;
      for (const definition of variable.defs) {
        if (
          definition.type !== "ImportBinding" ||
          definition.parent.type !== "ImportDeclaration" ||
          definition.parent.importKind === "type" ||
          !["#app", "nuxt/app"].includes(String(definition.parent.source.value))
        )
          continue;
        const binding = definition.node;
        if (namespace && binding.type === "ImportNamespaceSpecifier" && names.has(name))
          return name;
        if (!namespace && binding.type === "ImportSpecifier" && binding.importKind !== "type") {
          const imported =
            binding.imported.type === "Identifier"
              ? binding.imported.name
              : String(binding.imported.value);
          if (names.has(imported)) return imported;
        }
      }
    };
    walk(scopeProgram(scope), (node) => {
      if (node.type !== "CallExpression") return;
      const name = appName(node.callee);
      if (name) result.set(node.start, name);
    });
  } catch {
    return undefined;
  }
  return result;
}
