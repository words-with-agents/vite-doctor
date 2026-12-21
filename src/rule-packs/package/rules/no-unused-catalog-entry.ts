import { createRule } from "../../../core/index.js";
import { isRecord } from "../../../core/internal/utils.js";
import {
  catalogDependencies,
  catalogEntries,
  catalogEvidence,
  catalogOverride,
} from "../catalogs.js";
import { report } from "../diagnostics.js";
import { catalogName, inRunScope, packageWorkspace } from "../manifests.js";

const RULE_ID = "package/no-unused-catalog-entry";

function* scriptCatalogs(scripts: unknown) {
  if (!isRecord(scripts)) return;
  for (const script of Object.values(scripts)) {
    if (typeof script !== "string") continue;
    for (const command of script.split(/[;&|\n]/)) {
      const match = /^\s*(?:pnx|pnpx|pnpm\s+dlx)\s+(?:--package[= ])?["']?([^\s"']+)/.exec(command);
      if (!match) continue;
      const specifier = match[1];
      const at = specifier.indexOf("@", 1);
      if (at < 0) continue;
      const catalog = catalogName(specifier.slice(at + 1));
      if (catalog) yield { catalog, name: specifier.slice(0, at) };
    }
  }
}

export const noUnusedCatalogEntry = createRule({
  meta: {
    id: RULE_ID,
    title: "Remove unused pnpm catalog entries",
    description:
      "Find versions in pnpm-workspace.yaml that no workspace package references. Run at the workspace root.",
    why: "A stale catalog entry looks like a version the workspace still needs and can attract unnecessary updates.",
    recommendedReplacement: "Remove the unused entry or reference it in the package that needs it.",
    examples: [
      {
        title: "Keep only the dependency the app uses",
        language: "yaml",
        filename: "pnpm-workspace.yaml",
        files: { "package.json": '{ "dependencies": { "vue": "catalog:" } }' },
        invalid: "catalog:\n  vue: ^3\n  react: ^19\n",
        valid: "catalog:\n  vue: ^3\n",
      },
    ],
    category: "dependencies",
    severity: "warn",
    confidence: "manifest-backed",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0020"],
    execution: "manifest",
    cacheScope: "run",
    consumesEvidence: ["manifest"],
    docsUrl: "https://pnpm.io/catalogs",
  },
  create(ctx) {
    return {
      onProjectStart() {
        const { pnpm, root, packages } = packageWorkspace(ctx);
        if (!pnpm || root !== ctx.project.root) return;
        const used = new Map<string, Set<string>>();
        function use(catalog: string, name: string) {
          const names = used.get(catalog) ?? new Set<string>();
          names.add(name);
          used.set(catalog, names);
        }
        for (const { catalog, name } of catalogDependencies(ctx)) if (catalog) use(catalog, name);
        for (const item of packages) {
          if (!inRunScope(item)) continue;
          for (const { catalog, name } of scriptCatalogs(item.manifest.scripts)) use(catalog, name);
        }
        const settings = packages.find((item) => item.root === ".")?.manifest.pnpm;
        for (const overrides of [pnpm.overrides, isRecord(settings) && settings.overrides]) {
          if (!isRecord(overrides)) continue;
          for (const [selector, value] of Object.entries(overrides)) {
            const reference = catalogOverride(selector, value);
            if (reference) use(reference.catalog, reference.name);
          }
        }
        for (const { catalog, name, version, file, range } of catalogEntries(ctx)) {
          if (used.get(catalog)?.has(name)) continue;
          const why = `No workspace package references "${name}" (${version}) from catalog "${catalog}".`;
          report(
            ctx,
            undefined,
            RULE_ID,
            why,
            `Remove "${name}" from "${catalog}" if you no longer need it.`,
            catalogEvidence(file, range, why),
          );
        }
      },
    };
  },
});
