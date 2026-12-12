import { diagnosticSummary } from "../app/utils/guides.js";
import { addTemplate, addTypeTemplate, defineNuxtModule } from "@nuxt/kit";
import { getDiagnosticDocuments, getRuleDocuments } from "../rules/source.js";

// The sidebar and search need every rule and diagnostic. Shipping them as a
// build-time module keeps them in one cached client chunk instead of
// serializing the same entries into every prerendered page payload.
export default defineNuxtModule({
  meta: { name: "rules-navigation" },
  setup() {
    addTemplate({
      filename: "rules-navigation-entries.mjs",
      getContents: () => {
        const rules = getRuleDocuments().map((rule) => ({
          path: rule.path,
          title: rule.title || rule.id,
          navigation: { title: rule.navigationTitle },
          ruleId: rule.id,
          category: rule.category,
          framework: rule.framework,
        }));
        const diagnostics = getDiagnosticDocuments().map(diagnosticSummary);
        return `export const rules = ${JSON.stringify(rules)};\nexport const diagnostics = ${JSON.stringify(diagnostics)};\n`;
      },
    });
    addTypeTemplate({
      filename: "types/rules-navigation-entries.d.ts",
      getContents: () =>
        [
          'declare module "#build/rules-navigation-entries.mjs" {',
          '  import type { RuleNavigationEntry } from "~/utils/rules-navigation";',
          '  import type { DiagnosticSummary } from "~/utils/guides";',
          "  export const rules: RuleNavigationEntry[];",
          "  export const diagnostics: DiagnosticSummary[];",
          "}",
        ].join("\n"),
    });
  },
});
