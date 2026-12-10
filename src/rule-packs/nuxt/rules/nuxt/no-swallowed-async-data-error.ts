import { scopeNode, TYPE_PARENS_CHAIN, unwrapExpression, type Node } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import { operationLabel, swallowedCatches } from "../../../../core/internal/catch-outcomes.js";
import { fileMayCallAsyncData, getAsyncDataHandler } from "./async-data.js";
import { importReferences } from "./async-data/imports.js";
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
        const name = asyncDataBinding(ctx, node.callee);
        const callback = name && getAsyncDataHandler(name, node);
        if (!callback) return;
        for (const { handler, operations, result } of swallowedCatches(ctx, callback)) {
          const names = operations
            .slice(0, 3)
            .map((operation) => `\`${operationLabel(ctx, operation)}\``);
          report(
            ctx,
            handler,
            RULE_ID,
            "warn",
            "fetching",
            `This ${name}() handler catches a failure of ${names.join(", ")} and returns \`${result}\` instead of rejecting, so Nuxt does not receive this failure as an async-data error.`,
            "Remove the catch so the handler rejects and `error` is set, or throw createError({ statusCode, message }) after handling what you can.",
          );
        }
      },
    };
  },
});

const ASYNC_DATA_NAMES = new Set(["useAsyncData", "useLazyAsyncData"]);
const NUXT_ASYNC_DATA_SOURCE =
  /^(?:#imports|(?:#app|nuxt\/(?:dist\/)?app)(?:\/composables(?:\/asyncData(?:\.js)?)?)?)$/;

function asyncDataBinding(ctx: RuleContext, callee: Node): string | undefined {
  const references = importReferences(ctx);
  const seen = new Set<number>();
  let identifier: Node | undefined = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  while (identifier?.type === "Identifier" && !seen.has(identifier.start)) {
    seen.add(identifier.start);
    const reference = references.get(identifier.start);
    if (!reference) return;
    if (!reference.resolved) {
      if (ctx.project.nuxt?.autoImportEnabled !== false && ASYNC_DATA_NAMES.has(identifier.name))
        return identifier.name;
      return;
    }
    const [definition] = reference.resolved.defs;
    if (reference.resolved.defs.length !== 1) return;
    if (definition.type === "ImportBinding") {
      const { node, parent } = definition;
      if (
        node.type !== "ImportSpecifier" ||
        node.importKind === "type" ||
        parent.type !== "ImportDeclaration" ||
        parent.importKind === "type" ||
        !NUXT_ASYNC_DATA_SOURCE.test(parent.source.value)
      )
        return;
      const name = node.imported.type === "Identifier" ? node.imported.name : node.imported.value;
      return ASYNC_DATA_NAMES.has(name) ? name : undefined;
    }
    if (
      definition.type !== "Variable" ||
      definition.parent.kind !== "const" ||
      definition.node.id.type !== "Identifier"
    )
      return;
    identifier = unwrapExpression(scopeNode(definition.node.init), TYPE_PARENS_CHAIN);
  }
}
