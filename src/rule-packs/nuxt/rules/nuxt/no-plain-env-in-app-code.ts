import { createRule, report } from "./shared.js";
import { topLevelFunctionHasCaller } from "./browser-global-callers.js";
import { createNuxtRuntimeEvidence } from "./evidence.js";
import type { NodeOf } from "../../../../core/ast.js";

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
