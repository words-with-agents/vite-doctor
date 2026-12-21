import { createNestedAutoImportRule } from "./nested-auto-imports.js";

export const noNestedAutoimportAssumption = createNestedAutoImportRule({
  kind: "imports",
  meta: {
    id: "nuxt/composables/no-nested-autoimport-assumption",
    title: "Nested composables are not auto-imported by default",
    category: "imports",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl:
      "https://nuxt.com/docs/4.x/guide/directory-structure/app/composables#how-files-are-scanned",
  },
  why: "A composable from this file is used without an import. Nested composable files are outside the default Nuxt scan.",
  fix: "Import the composable explicitly, re-export it from a top-level composables file, or configure imports.dirs.",
});
