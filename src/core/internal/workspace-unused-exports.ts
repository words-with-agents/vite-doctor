import type { ImportGraph, WorkspaceGraph } from "../primitives.js";
import { pushDiagnostic } from "./diagnostics.js";
import { exportUsageInventory } from "./export-usage.js";
import type { ScanSession } from "./scan-session.js";
import {
  isLikelyForeignFrameworkFile,
  isLikelyTestOrConfig,
  isTypeSurfaceFile,
  type PackageDependencyFacts,
} from "./workspace-dependencies.js";

type Report = (diagnostic: Parameters<typeof pushDiagnostic>[1]) => void;

/**
 * Reports named value exports of reachable files that no file imports, re-exports or calls. A
 * binding stays silent for every reason the export usage index leaves open, and for files that a
 * host loads by convention: package entries, framework directories, config files and declarations.
 */
export function reportUnusedExports(
  session: ScanSession,
  graph: WorkspaceGraph,
  importGraph: ImportGraph,
  live: ReadonlySet<number>,
  packageDeps: PackageDependencyFacts,
  report: Report,
): void {
  const usage = exportUsageInventory(session, importGraph);
  const roots = new Set(graph.virtualRoots.map((root) => root.fileId));
  for (const fact of session.facts) {
    if (
      !live.has(fact.fileId) ||
      roots.has(fact.fileId) ||
      !/\.[cm]?[jt]sx?$/.test(fact.path) ||
      isLikelyTestOrConfig(fact.relativePath) ||
      isLikelyForeignFrameworkFile(session, fact.relativePath, packageDeps) ||
      isTypeSurfaceFile(fact.relativePath)
    )
      continue;
    for (const item of fact.exports) {
      if (item.kind !== "value" || item.source || item.name === "default" || item.name === "*")
        continue;
      const uses = usage.of(fact.path, item.name);
      if (uses.open.length || uses.calls.length) continue;
      if (uses.importers.some((importer) => importer.kind !== "re-export")) continue;
      const barrels = [...new Set(uses.reExports.map((entry) => entry.file))];
      report({
        ruleId: "workspace/dead-code/unused-export-binding",
        severity: "info",
        category: "dead-code",
        message: `Export "${item.name}" is not imported or called by any file of the run.`,
        suggestion: `Remove export "${item.name}"; delete the declaration too if nothing in ${fact.relativePath} uses it.`,
        file: fact.path,
        range: item.range,
        ...(barrels.length && {
          related: barrels.map((file) => ({ file, message: `Re-exports "${item.name}"` })),
        }),
        confidence: "manifest-backed",
        evidence: [
          {
            kind: "graph",
            summary:
              "The export usage index lists no importer or call, and no open reason: the file is not a published entry, no auto-import or dynamic import can reach it, and no unreadable importer names it.",
          },
        ],
        analysisPhase: "graph",
      });
    }
  }
}
