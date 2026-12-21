import { validRange } from "semver";
import { createRule } from "../../../core/index.js";
import { catalogDependencies, catalogEvidence } from "../catalogs.js";
import { report } from "../diagnostics.js";
import { catalogSpecifier, manifestPropertyRange, packageWorkspace } from "../manifests.js";

const RULE_ID = "package/prefer-named-catalogs";

export const preferNamedCatalogs = createRule({
  meta: {
    id: RULE_ID,
    title: "Use named pnpm catalogs",
    description:
      "Prefer named catalogs for semver ranges and default catalog references in dependencies and devDependencies.",
    why: "A named catalog groups dependencies by purpose and gives packages one place to update each shared range.",
    recommendedReplacement:
      "Use a named catalog with the same specifier. Doctor can replace the value when exactly one catalog matches.",
    examples: [
      {
        title: "Take Vue from the UI catalog",
        language: "json",
        filename: "package.json",
        files: { "pnpm-workspace.yaml": "catalogs:\n  ui:\n    vue: ^3.5.0\n" },
        invalid: '{ "dependencies": { "vue": "^3.5.0" } }',
        valid: '{ "dependencies": { "vue": "catalog:ui" } }',
      },
    ],
    category: "dependencies",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: "safe",
    diagnosticCodes: ["PKG0022"],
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
          if (field !== "dependencies" && field !== "devDependencies") continue;
          if (catalog && catalog !== "default") continue;
          const version = catalog ? catalogSpecifier(workspace, catalog, name) : specifier;
          if (!version || !validRange(version)) continue;
          const range = manifestPropertyRange(ctx, item.file, item.text, [field, name], "value");
          if (!range) continue;
          const matches = [...workspace.catalogs].filter(
            ([key, entries]) => key && key !== "default" && entries[name] === version,
          );
          const target = matches.length === 1 ? `catalog:${matches[0][0]}` : undefined;
          const why = `${field}["${name}"] uses "${specifier}" outside a named catalog.`;
          report(
            ctx,
            undefined,
            RULE_ID,
            why,
            target
              ? `Use "${target}" to keep "${version}".`
              : `Choose a named catalog for "${name}" at "${version}" in pnpm-workspace.yaml.`,
            {
              ...catalogEvidence(item.file, range, why),
              fix: target
                ? { kind: "safe", edits: [{ range, text: JSON.stringify(target) }] }
                : undefined,
            },
          );
        }
      },
    };
  },
});
