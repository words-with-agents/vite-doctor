import { createRule, isNitroServerFile, report } from "./shared.js";

export const noEventRuntimeConfigInServer = createRule({
  meta: {
    id: "nitro/runtime/no-event-runtime-config-in-server",
    title: "Remove the event argument from Nitro 3 runtime config",
    description:
      "Nitro 3 only. Reports useRuntimeConfig() called with an argument in Nitro server files.",
    why: "Nitro 3's useRuntimeConfig() takes no parameters. An argument left over from Nitro 2 is ignored at runtime and is a type error. On Nitro 2 the event is required instead; see nitro/runtime/require-event-runtime-config-in-server.",
    recommendedReplacement:
      "Remove the argument: useRuntimeConfig(). If the handler's event parameter is then unused, remove it too.",
    category: "runtime-config",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://nitro.build/docs/migration",
    requires: { script: true, nitro: true },
    prefilter: { calls: ["useRuntimeConfig"] },
    applicability: {
      runtimes: { nitro: ">=3.0.0-0" },
      includePrerelease: true,
    },
  },
  create(ctx) {
    if (!isNitroServerFile(ctx)) return;
    return {
      CallExpression(node) {
        if (!ctx.helpers.isCall(node, "useRuntimeConfig") || node.arguments.length === 0) return;
        report(
          ctx,
          node,
          "nitro/runtime/no-event-runtime-config-in-server",
          "warn",
          "runtime-config",
          "Nitro 3's useRuntimeConfig() takes no parameters; this argument is ignored.",
          "Remove the argument and call useRuntimeConfig().",
        );
      },
    };
  },
});
