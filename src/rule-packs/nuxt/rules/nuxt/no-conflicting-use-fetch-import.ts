import { createRule } from "./shared.js";
import { diagnostics } from "../../diagnostics.js";

export const noConflictingUseFetchImport = createRule({
  meta: {
    id: "nuxt/imports/no-conflicting-usefetch-import",
    title: "Do not shadow Nuxt useFetch",
    category: "imports",
    severity: "error",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/api/composables/use-fetch#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    return {
      ImportDeclaration(node) {
        if (
          node.source.value === "#imports" ||
          node.source.value === "#app" ||
          node.source.value.startsWith("#app/") ||
          node.source.value === "nuxt/app" ||
          node.source.value.startsWith("nuxt/app/")
        )
          return;
        for (const specifier of node.specifiers) {
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "useFetch" &&
            specifier.local.name === "useFetch"
          ) {
            ctx.report(
              diagnostics.NUXT0035({
                why: "This imports useFetch from a non-Nuxt source and shadows Nuxt's auto-imported SSR-aware useFetch().",
                fix: "Delete the import if you want Nuxt's useFetch(), or alias it under another name (for example useFetch as useVueUseFetch).",
              }),
              {
                ruleId: "nuxt/imports/no-conflicting-usefetch-import",
                severity: "error",
                category: "imports",
                file: ctx.file.path,
                range: ctx.range(specifier),
              },
            );
          }
        }
      },
    };
  },
});
