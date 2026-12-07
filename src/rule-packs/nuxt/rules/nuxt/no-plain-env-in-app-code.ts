import { createRule, report } from "./shared.js";
import { topLevelFunctionHasCaller } from "./browser-global-callers.js";
import { createNuxtRuntimeEvidence } from "./evidence.js";
import {
  type Node,
  type NodeOf,
  parentOf,
  TYPE_AND_PARENS,
  unwrapExpression,
} from "../../../../core/ast.js";

export const noPlainEnvInAppCode = createRule({
  meta: {
    id: "nuxt/runtime/no-plain-env-in-app-code",
    title: "Use runtimeConfig instead of process.env in app code",
    category: "runtime-config",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/guide/going-further/runtime-config#environment-variables",
    cacheScope: "none",
    requires: { script: true, nuxt: true, crossFile: true },
  },
  create(ctx) {
    const evidence = createNuxtRuntimeEvidence(ctx);
    if (!evidence.isRuntimeAppFile()) return;
    const visit = (node: NodeOf<"MemberExpression" | "Literal">) => {
      if (ctx.helpers.getNodeName(node) !== "process.env") return;
      const parent = parentOf(node);
      if (
        parent?.type === "MemberExpression" &&
        parent.object === node &&
        ctx.file.text.slice(parent.start, parent.end) === "process.env.NODE_ENV" &&
        !isMutationTarget(parent)
      )
        return;
      if (topLevelFunctionHasCaller(ctx, node) === false) return;
      report(
        ctx,
        node,
        "nuxt/runtime/no-plain-env-in-app-code",
        "error",
        "runtime-config",
        "Nuxt does not expose process.env to the browser bundle, so this value is undefined on the client even when it works during SSR.",
        "Declare the value in runtimeConfig (under public if the browser needs it) and read it with useRuntimeConfig().",
      );
    };
    return { MemberExpression: visit, Literal: visit };
  },
});

function isMutationTarget(node: Node): boolean {
  for (let parent = parentOf(node); parent; parent = parentOf(node)) {
    switch (parent.type) {
      case "AssignmentExpression":
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node;
      case "UpdateExpression":
        return parent.argument === node;
      case "UnaryExpression":
        return parent.operator === "delete" && parent.argument === node;
      case "AssignmentPattern":
        if (parent.left !== node) return false;
        break;
      case "Property":
        if (parent.value !== node || parentOf(parent)?.type !== "ObjectPattern") return false;
        break;
      case "ArrayPattern":
      case "ObjectPattern":
      case "RestElement":
        break;
      default:
        if (unwrapExpression(parent, TYPE_AND_PARENS) === parent) return false;
    }
    node = parent;
  }
  return false;
}
