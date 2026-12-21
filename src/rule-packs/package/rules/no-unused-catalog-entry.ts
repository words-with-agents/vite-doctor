import { createRule } from "../../../core/index.js";
import { isRecord } from "../../../core/internal/utils.js";
import { catalogDependencies, catalogEntries, catalogEvidence } from "../catalogs.js";
import { report } from "../diagnostics.js";
import { catalogName, packageWorkspace } from "../manifests.js";

const RULE_ID = "package/no-unused-catalog-entry";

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
        const settings = packages.find((item) => item.root === ".")?.manifest.pnpm;
        for (const overrides of [pnpm.overrides, isRecord(settings) && settings.overrides]) {
          if (!isRecord(overrides)) continue;
          for (const [selector, value] of Object.entries(overrides)) {
            if (typeof value !== "string") continue;
            const catalog = catalogName(value);
            if (!catalog) continue;
            // A selector may include a parent and a version range, e.g. parent>@org/d@>=2.
            const dependency = selector.split(/(?<!@)>(?=[@a-zA-Z_])/).at(-1)!;
            const at = dependency.indexOf("@", 1);
            use(catalog, at < 0 ? dependency : dependency.slice(0, at));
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
