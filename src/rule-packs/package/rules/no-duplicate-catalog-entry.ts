import { createRule } from "../../../core/index.js";
import { catalogEntries, catalogEvidence } from "../catalogs.js";
import { report } from "../diagnostics.js";

const RULE_ID = "package/no-duplicate-catalog-entry";

export const noDuplicateCatalogEntry = createRule({
  meta: {
    id: RULE_ID,
    title: "Share identical pnpm catalog entries",
    description:
      "Find the same package and specifier in multiple catalogs at the workspace root. Different versions may coexist.",
    why: "Updating only one copy can leave consumers on different versions.",
    recommendedReplacement:
      "Move consumers to one catalog and remove the extra entry if the versions should stay in sync.",
    examples: [
      {
        title: "Share Vue across packages",
        language: "yaml",
        filename: "pnpm-workspace.yaml",
        invalid: "catalogs:\n  ui: {vue: ^3}\n  web: {vue: ^3}\n",
        valid: "catalogs:\n  ui: {vue: ^3}\n",
      },
    ],
    category: "dependencies",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0021"],
    execution: "manifest",
    cacheScope: "run",
    consumesEvidence: ["manifest"],
    docsUrl: "https://pnpm.io/catalogs",
  },
  create(ctx) {
    return {
      onProjectStart() {
        const first = new Map<string, string>();
        for (const { catalog, name, version, file, range } of catalogEntries(ctx)) {
          const key = `${name}@${version}`;
          const previous = first.get(key);
          if (!previous) {
            first.set(key, catalog);
            continue;
          }
          const why = `Catalogs "${previous}" and "${catalog}" both declare "${name}" as "${version}".`;
          report(
            ctx,
            undefined,
            RULE_ID,
            why,
            `Point consumers at one catalog before removing the extra "${name}" entry.`,
            catalogEvidence(file, range, why),
          );
        }
      },
    };
  },
});
