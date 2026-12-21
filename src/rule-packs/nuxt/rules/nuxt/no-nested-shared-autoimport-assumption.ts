import { createNestedAutoImportRule } from "./nested-auto-imports.js";

export const noNestedSharedAutoimportAssumption = createNestedAutoImportRule({
  kind: "shared",
  meta: {
    id: "nuxt/shared/no-nested-shared-autoimport-assumption",
    title: "Only shared utils and types are auto-imported",
    category: "imports",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/directory-structure/shared#usage",
  },
  why: "An export from this file is used without an import. Nested files in shared/utils and shared/types are outside the default Nuxt scan.",
  fix: "Import the export explicitly or re-export it from a top-level shared/utils or shared/types file.",
});
