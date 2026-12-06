import { operationLabel, swallowedCatches } from "../../../../core/internal/catch-outcomes.js";
import { fileMayCallAsyncData, getAsyncDataCall } from "./async-data.js";
import { createRule, report } from "./shared.js";

const RULE_ID = "nuxt/fetch/no-swallowed-async-data-error";

export const noSwallowedAsyncDataError = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not catch a failure inside a useAsyncData handler and return a constant",
    description:
      "Report a try/catch in a `useAsyncData` or `useLazyAsyncData` handler whose catch only returns a constant while the try runs a call that can fail.",
    why: "`useAsyncData` turns a rejected handler into `error` and `status: 'error'`, and keeps the page's `data` honest. A catch that returns `[]` or `null` makes the handler succeed, so `error` stays empty, `status` is `success`, and the page renders an empty result that looks like real data. The failure never reaches an error boundary, a retry, or the server log.",
    recommendedReplacement:
      "Remove the catch so the handler rejects, or throw `createError({ statusCode, message })` from it. Read `error` in the template to render the failure.",
    examples: [
      {
        title: "Let the handler reject and read the error",
        language: "ts",
        invalid: `const { data } = await useAsyncData("posts", async () => {
  try {
    return await $fetch("/api/posts")
  } catch {
    return []
  }
})`,
        valid: `const { data, error } = await useAsyncData("posts", () => $fetch("/api/posts"))`,
      },
    ],
    category: "fetching",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "structural-review",
    docsUrl: "https://nuxt.com/docs/4.x/api/composables/use-async-data#return-values",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    if (!fileMayCallAsyncData(ctx)) return;
    return {
      CallExpression(node) {
        const call = getAsyncDataCall(ctx, node);
        if (!call?.handler) return;
        for (const { handler, operations, result } of swallowedCatches(ctx, call.handler)) {
          const names = operations
            .slice(0, 3)
            .map((operation) => `\`${operationLabel(ctx, operation)}\``);
          report(
            ctx,
            handler,
            RULE_ID,
            "warn",
            "fetching",
            `This ${call.name}() handler catches a failure of ${names.join(", ")} and returns \`${result}\`, so \`error\` stays empty and \`status\` is \`success\` with data that did not load.`,
            "Remove the catch so the handler rejects and `error` is set, or throw createError({ statusCode, message }) after handling what you can.",
          );
        }
      },
    };
  },
});
