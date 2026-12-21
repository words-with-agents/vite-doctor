import { createRule } from "../../../core/index.js";
import { catalogDependencies, catalogEvidence } from "../catalogs.js";
import { report } from "../diagnostics.js";
import { catalogSpecifier, manifestEntryRange, packageWorkspace } from "../manifests.js";

const RULE_ID = "package/no-invalid-catalog";

export const noInvalidCatalog = createRule({
  meta: {
    id: RULE_ID,
    title: "Resolve pnpm catalog references",
    description:
      "Check each catalog: reference in dependencies, devDependencies, optionalDependencies and peerDependencies against pnpm-workspace.yaml.",
    why: "pnpm cannot install a dependency when its catalog lacks a version for that package.",
    recommendedReplacement:
      "Point the dependency at a catalog that defines it or add the missing version to pnpm-workspace.yaml.",
    examples: [
      {
        title: "Use the catalog that declares Vue",
        language: "json",
        filename: "package.json",
        files: { "pnpm-workspace.yaml": "catalogs:\n  ui:\n    vue: ^3.5.0\n" },
        invalid: '{ "dependencies": { "vue": "catalog:web" } }',
        valid: '{ "dependencies": { "vue": "catalog:ui" } }',
      },
    ],
    category: "dependencies",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0019"],
    execution: "manifest",
    cacheScope: "run",
    consumesEvidence: ["manifest"],
    docsUrl: "https://pnpm.io/catalogs",
  },
  create(ctx) {
    return {
      onProjectStart() {
        const workspace = packageWorkspace(ctx);
        for (const { item, field, name, specifier, catalog } of catalogDependencies(ctx)) {
          if (!catalog || catalogSpecifier(workspace, catalog, name) !== undefined) continue;
          const range = manifestEntryRange(ctx, item.file, item.text, field, name);
          const why = `${field}["${name}"] uses "${specifier}", but pnpm-workspace.yaml has no direct version for "${name}" in catalog "${catalog}".`;
          report(
            ctx,
            undefined,
            RULE_ID,
            why,
            `Define "${name}" in ${catalog === "default" ? "catalog" : "catalogs." + catalog} or use a catalog that declares it.`,
            catalogEvidence(item.file, range, why),
          );
        }
      },
    };
  },
});
