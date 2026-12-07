import { dirname, relative, resolve } from "pathe";
import { builtinModules } from "node:module";
import { createRule, type RuleContext } from "../../../core/index.js";
import { isRecord } from "../../../core/internal/utils.js";
import { diagnostics } from "../diagnostics.js";

const RULE_ID = "package/no-migrated-import";
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
const BUILTINS = new Set(builtinModules);

function packageName(specifier: string): string {
  const parts = specifier.replace(/^node:/, "").split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function readManifest(ctx: RuleContext, directory: string): Record<string, unknown> | undefined {
  const text = ctx.fs.readText(resolve(directory, "package.json"));
  if (text === undefined) return undefined;
  try {
    const manifest: unknown = JSON.parse(text);
    return isRecord(manifest) ? manifest : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `name` resolves from `file`: a built-in, a declared dependency, or an installed package. */
function resolvesFrom(ctx: RuleContext, file: string, name: string): boolean {
  if (BUILTINS.has(name)) return true;
  const root = ctx.project.root;
  for (let directory = dirname(file); ; directory = dirname(directory)) {
    if (ctx.fs.exists(resolve(directory, "node_modules", name, "package.json"))) return true;
    const manifest = readManifest(ctx, directory);
    if (DEPENDENCY_FIELDS.some((field) => isRecord(manifest?.[field]) && name in manifest[field]))
      return true;
    if (directory === root || dirname(directory) === directory) return false;
  }
}

/** An installed `to` that depends on `from` may re-export it, so importing `from` is not stale. */
function mayReexport(ctx: RuleContext, file: string, to: string, from: string): boolean {
  const root = ctx.project.root;
  for (let directory = dirname(file); ; directory = dirname(directory)) {
    const manifest = readManifest(ctx, resolve(directory, "node_modules", packageName(to)));
    if (manifest)
      return ["dependencies", "peerDependencies"].some(
        (field) => isRecord(manifest[field]) && packageName(from) in manifest[field],
      );
    if (directory === root || dirname(directory) === directory) return false;
  }
}

export const noMigratedImport = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not add imports of a module the project is migrating off",
    category: "architecture",
    severity: "info",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    diagnosticCodes: ["PKG0018"],
    execution: "workspace",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["graph"],
    cacheScope: "none",
    cost: "small",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const history = await ctx.inventory.importMigrations();
        if (!history?.migrations.length) return;
        const root = ctx.project.root;
        const graph = await ctx.inventory.importGraph();
        const newImporters = new Map<string, Map<string, Set<string>>>();
        const reported = new Set<string>();
        for (const edge of graph.edges) {
          if (edge.kind !== "import" || edge.typeOnly || edge.inlineTypeOnly || !edge.range)
            continue;
          const migration = history.migrations.find(({ from }) => from === edge.specifier);
          if (!migration) continue;
          let importers = newImporters.get(migration.from);
          if (!importers) {
            importers = await history.newImporters(migration.from);
            newImporters.set(migration.from, importers);
          }
          const key = `${edge.from}\0${migration.from}`;
          const names = importers.get(edge.from);
          // A name the swaps never moved may not exist in the new module, so its advice would break the import.
          if (!names || reported.has(key) || [...names].some((name) => !migration.names.has(name)))
            continue;
          if (!resolvesFrom(ctx, edge.from, packageName(migration.from))) continue;
          if (mayReexport(ctx, edge.from, migration.to, migration.from)) continue;
          reported.add(key);
          const evidence = `${migration.files.length} files swapped it in ${migration.commits.length} commits (${migration.commits.slice(0, 3).join(", ")}), and no commit since the first swap gave it a new importer.`;
          ctx.report(
            diagnostics.PKG0018({
              why: `${relative(root, edge.from)} newly imports "${migration.from}", which recent commits replaced with "${migration.to}": ${evidence}`,
              fix: `Import the same names from "${migration.to}" instead. If the migration was dropped, ignore this report.`,
              sources: [`${edge.from}:${edge.range.line}:${edge.range.column}`],
            }),
            {
              ruleId: RULE_ID,
              severity: ctx.severity,
              category: "architecture",
              file: edge.from,
              range: edge.range,
              confidence: "heuristic-medium",
              evidence: [
                {
                  kind: "graph",
                  file: edge.from,
                  range: edge.range,
                  summary: `Git history, last 300 commits: ${migration.files.join(", ")} swapped "${migration.from}" for "${migration.to}" (${migration.commits.join(", ")}).`,
                },
              ],
            },
          );
        }
      },
    };
  },
});
