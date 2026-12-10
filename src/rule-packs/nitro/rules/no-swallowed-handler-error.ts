import { operationLabel, swallowedCatches } from "../../../core/internal/catch-outcomes.js";
import { fileTextScope } from "../../../core/internal/script-scope.js";
import { isNitroMiddlewareOnlyFile } from "./nitro-config.js";
import { nitroHandlerFunctions } from "./nitro-handlers.js";
import { isServerRuntimeFile } from "./no-runtime-config-in-response.js";
import { createRule, report } from "./shared.js";

const RULE_ID = "nitro/handler/no-swallowed-error";

export const noSwallowedHandlerError = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not answer a failed request with a constant",
    description:
      "Report a try/catch in a Nitro event handler whose catch only returns a constant while the try runs a call that can fail.",
    why: "A constant fallback hides the original failure from Nitro's error handling. A response body can look like real data. Middleware that returns nothing is left alone, because that is how optional middleware lets the request continue.",
    recommendedReplacement:
      "Let the error propagate, or throw `createError({ statusCode, message })` so h3 sends an error response with the right status.",
    examples: [
      {
        title: "Answer a failure with an error status",
        language: "ts",
        filename: "server/api/posts.get.ts",
        invalid: `export default defineEventHandler(async () => {
  try {
    return await listPosts()
  } catch {
    return []
  }
})`,
        valid: `export default defineEventHandler(async () => {
  try {
    return await listPosts()
  } catch (cause) {
    throw createError({ statusCode: 502, message: "Posts are unavailable", cause })
  }
})`,
      },
    ],
    category: "handler",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "structural-review",
    docsUrl: "https://nitro.build/docs/routing#error-handling",
    requires: { script: true, nitro: true },
  },
  create(ctx) {
    if (!isServerRuntimeFile(ctx)) return;
    const middlewareOnly = isNitroMiddlewareOnlyFile(ctx, ctx.file.path);
    return {
      Program() {
        const scope = fileTextScope(ctx);
        if (!scope) return;
        for (const fn of nitroHandlerFunctions(scope)) {
          for (const { handler, operations, result, nullish } of swallowedCatches(ctx, fn)) {
            if (middlewareOnly && nullish === "undefined") continue;
            const names = operations
              .slice(0, 3)
              .map((operation) => `\`${operationLabel(ctx, operation)}\``);
            const outcome = !nullish
              ? "The handler returns a response body instead of propagating the error."
              : "The handler returns a nullish value instead of propagating the error.";
            report(
              ctx,
              handler,
              RULE_ID,
              "warn",
              "handler",
              `This catch hides a failure of ${names.join(", ")} by returning \`${result}\`. ${outcome}`,
              "Let the error propagate, or throw createError({ statusCode, message }) so h3 sends an error response.",
            );
          }
        }
      },
    };
  },
});
