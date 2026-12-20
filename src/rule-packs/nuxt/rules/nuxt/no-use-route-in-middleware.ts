import { createRule, isServerRuntimeFile, report } from "./shared.js";
import { NUXT_ROUTER_SOURCES, routingCalleeName } from "./routing-bindings.js";

const ROUTE_SOURCES = new RegExp(`${NUXT_ROUTER_SOURCES.source}|^vue-router$`);

export const noUseRouteInMiddleware = createRule({
  meta: {
    id: "nuxt/routing/no-useroute-in-middleware",
    title: "Use middleware to/from arguments instead of useRoute",
    category: "routing",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl:
      "https://nuxt.com/docs/4.x/guide/directory-structure/app/middleware#accessing-route-in-middleware",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!/(^|\/)middleware\//.test(ctx.file.relativePath) || isServerRuntimeFile(ctx)) return;
    return {
      CallExpression(node) {
        if (routingCalleeName(ctx, node.callee, ROUTE_SOURCES) === "useRoute") {
          report(
            ctx,
            node,
            "nuxt/routing/no-useroute-in-middleware",
            "Route middleware receives to/from route arguments. useRoute() can point at the previous route in this context.",
            "Read route data from the to/from middleware arguments instead of useRoute().",
          );
        }
      },
    };
  },
});
