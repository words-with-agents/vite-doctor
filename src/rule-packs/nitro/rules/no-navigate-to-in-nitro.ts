import { createRule, isNitroServerFile, report } from "./shared.js";

export const noNavigateToInNitro = createRule({
  meta: {
    id: "nitro/context/no-navigateto-in-nitro",
    title: "Do not use navigateTo in Nitro routes",
    description:
      "Reports navigateTo() calls in Nitro server files (routes, middleware, plugins, utils).",
    why: "navigateTo() is a Nuxt app composable: it needs the Nuxt app instance and is not auto-imported into Nitro server code, so the call fails at runtime. A server handler redirects by returning an HTTP redirect response.",
    recommendedReplacement:
      "With h3 v1 (Nitro 2, Nuxt 4): return sendRedirect(event, '/login', 302). With h3 v2 (Nitro 3): return redirect('/login', 302).",
    category: "server",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    requires: { script: true, nitro: true },
    prefilter: { calls: ["navigateTo"] },
  },
  create(ctx) {
    if (!isNitroServerFile(ctx)) return;
    return {
      CallExpression(node) {
        if (ctx.helpers.isCall(node, "navigateTo")) {
          const h3 = ctx.project.runtimeGraph?.packages.h3;
          const replacement =
            h3?.state === "resolved" && Number(h3.version?.split(".")[0]) >= 2
              ? "Return redirect(path) from the Nitro handler."
              : h3?.state === "resolved"
                ? "Use sendRedirect(event, path) from the Nitro handler."
                : "Use the redirect response API supported by the installed H3 runtime.";
          report(
            ctx,
            node,
            "nitro/context/no-navigateto-in-nitro",
            "error",
            "server",
            "navigateTo() is for Nuxt app navigation and cannot produce a Nitro server response.",
            replacement,
          );
        }
      },
    };
  },
});
