import { createRule, isNitroServerFile, report } from "./shared.js";

export const noUseNuxtAppInNitro = createRule({
  meta: {
    id: "nitro/context/no-usenuxtapp-in-nitro",
    title: "Do not use useNuxtApp in Nitro routes",
    description: "Reports useNuxtApp() calls in Nitro server files.",
    why: "useNuxtApp() returns the Nuxt app instance that renders Vue. Server routes, middleware, and Nitro plugins run in Nitro, outside that instance, and #app composables are not auto-imported there, so the call fails. What it is usually used for has a server equivalent that takes the request event.",
    recommendedReplacement:
      "Replace useNuxtApp().$config with useRuntimeConfig(event) (useRuntimeConfig() on Nitro 3). Replace useNuxtApp().ssrContext.event with the handler's event parameter. payload, useState, and other render state do not exist in a server handler: return the data from the handler and read it in the app with useFetch().",
    category: "server",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    requires: { script: true, nitro: true },
    prefilter: { calls: ["useNuxtApp"] },
  },
  create(ctx) {
    if (!isNitroServerFile(ctx)) return;
    return {
      CallExpression(node) {
        if (ctx.helpers.isCall(node, "useNuxtApp"))
          report(
            ctx,
            node,
            "nitro/context/no-usenuxtapp-in-nitro",
            "error",
            "server",
            "useNuxtApp() needs the Nuxt app instance, which does not exist in Nitro server code.",
            "Replace useNuxtApp().$config with useRuntimeConfig(event) (useRuntimeConfig() on Nitro 3), and useNuxtApp().ssrContext.event with the handler's event parameter. Return data from the handler instead of writing to payload or useState.",
          );
      },
    };
  },
});
