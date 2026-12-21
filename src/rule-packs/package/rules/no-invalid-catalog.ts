import { catalogOverride, catalogOverrides, catalogSpecifier } from "pnpm-catalog/analysis";
import { isMap, isScalar } from "yaml";
import type { RuleContext } from "../../../core/primitives.js";
import { createRule } from "../../../core/index.js";
import { catalogDependencies, catalogEvidence, rootManifestOverrides } from "../catalogs.js";
import { report } from "../diagnostics.js";
import { manifestEntryRange, manifestPropertyRange, packageWorkspace } from "../manifests.js";

const RULE_ID = "package/no-invalid-catalog";

function* invalidReferences(ctx: RuleContext) {
  const workspace = packageWorkspace(ctx);
  for (const { item, field, name, specifier, catalog } of catalogDependencies(ctx)) {
    if (!catalog || catalogSpecifier(workspace.catalogs, catalog, name) !== undefined) continue;
    const range = manifestEntryRange(ctx, item.file, item.text, field, name);
    yield { field, selector: name, name, specifier, catalog, file: item.file, range };
  }
  const { pnpm, root } = workspace;
  if (!pnpm || root !== ctx.project.root) return;
  const manifest = rootManifestOverrides(workspace.packages);
  if (manifest) {
    const { file, text } = manifest.item;
    for (const ref of catalogOverrides(manifest.overrides)) {
      if (catalogSpecifier(workspace.catalogs, ref.catalog, ref.name) !== undefined) continue;
      const range = manifestPropertyRange(ctx, file, text, ["pnpm", "overrides", ref.selector]);
      if (range) yield { field: "pnpm.overrides", ...ref, file, range };
    }
  }
  const overrides = pnpm.document.get("overrides", true);
  if (!isMap(overrides)) return;
  for (const { key, value } of overrides.items) {
    if (!isScalar(key) || !key.range || !isScalar(value) || !value.range) continue;
    const ref = catalogOverride(String(key.value), value.value);
    if (!ref || catalogSpecifier(workspace.catalogs, ref.catalog, ref.name) !== undefined) continue;
    const range = ctx.helpers.rangeFromOffsets(pnpm.file, pnpm.text, key.range[0], value.range[1]);
    yield { field: "overrides", ...ref, file: pnpm.file, range };
  }
}

export const noInvalidCatalog = createRule({
  meta: {
    id: RULE_ID,
    title: "Resolve pnpm catalog references",
    description:
      "Check catalog: references in package dependencies and workspace overrides against pnpm-workspace.yaml.",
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
        for (const { field, selector, name, specifier, catalog, file, range } of invalidReferences(
          ctx,
        )) {
          const why = `${field}["${selector}"] uses "${specifier}", but pnpm-workspace.yaml has no direct version for "${name}" in catalog "${catalog}".`;
          report(
            ctx,
            undefined,
            RULE_ID,
            why,
            `Define "${name}" in ${catalog === "default" ? "catalog" : "catalogs." + catalog} or use a catalog that declares it.`,
            catalogEvidence(file, range, why),
          );
        }
      },
    };
  },
});
