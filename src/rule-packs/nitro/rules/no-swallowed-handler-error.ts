import { operationLabel, swallowedCatches } from "../../../core/internal/catch-outcomes.js";
import { fileTextScope } from "../../../core/internal/script-scope.js";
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
    why: "A handler's return value is the response body with status 200. A catch that returns `[]`, `null` or `{ ok: false }` tells the client the request worked, so its retry and error handling never run, and the server log has no trace of the failure.",
    recommendedReplacement:
      "Let the error propagate, or throw `createError({ statusCode, message })` so h3 sends an error response with the right status.",
    examples: [
      {
        title: "Answer a failure with an error status",
        language: "ts",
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
    return {
      Program() {
        const scope = fileTextScope(ctx);
        if (!scope) return;
        for (const fn of nitroHandlerFunctions(scope)) {
          for (const { handler, operations, result } of swallowedCatches(ctx, fn)) {
            const names = operations
              .slice(0, 3)
              .map((operation) => `\`${operationLabel(ctx, operation)}\``);
            report(
              ctx,
              handler,
              RULE_ID,
              "warn",
              "handler",
              `This catch hides a failure of ${names.join(", ")} and the handler returns \`${result}\`, so the client gets a 200 response with that value instead of an error.`,
              "Let the error propagate, or throw createError({ statusCode, message }) so h3 sends an error response.",
            );
          }
        }
      },
    };
  },
});
