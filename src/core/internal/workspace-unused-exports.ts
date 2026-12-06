import { importedName, moduleExportName, staticString } from "../ast.js";
import type { ImportGraph, WorkspaceGraph } from "../primitives.js";
import { pushDiagnostic } from "./diagnostics.js";
import { exportUsageInventory } from "./export-usage.js";
import { walkAstFacts } from "./facts.js";
import type { ScanSession } from "./scan-session.js";
import {
  isLikelyForeignFrameworkFile,
  isLikelyTestOrConfig,
  isTypeSurfaceFile,
  type PackageDependencyFacts,
} from "./workspace-dependencies.js";
import type { GraphIndex } from "./workspace-graph-index.js";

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
  index: GraphIndex,
  live: ReadonlySet<number>,
  packageDeps: PackageDependencyFacts,
  report: Report,
): void {
  const usage = exportUsageInventory(session, importGraph);
  const typeConsumers = collectTypeConsumers(session, index);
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
      const types = typeConsumers.get(fact.fileId);
      if (types?.has(item.name) || types?.has(allBindings)) continue;
      const uses = usage.of(fact.path, item.name);
      if (uses.open.length || uses.calls.length || uses.importers.length || uses.reExports.length)
        continue;
      report({
        ruleId: "workspace/dead-code/unused-export-binding",
        severity: "info",
        category: "dead-code",
        message: `Export "${item.name}" is not imported or called by any file of the run.`,
        suggestion: `Remove export "${item.name}"; delete the declaration too if nothing in ${fact.relativePath} uses it.`,
        file: fact.path,
        range: item.range,
        confidence: "manifest-backed",
        evidence: [
          {
            kind: "graph",
            summary:
              "No known import, re-export, call or type reference needs this export, and the export usage index lists no open reason.",
          },
        ],
        analysisPhase: "graph",
      });
    }
  }
}

const allBindings = Symbol();

/** Type references need the export to remain declared, even when they cannot make runtime calls. */
function collectTypeConsumers(session: ScanSession, index: GraphIndex) {
  const consumers = new Map<number, Set<string | typeof allBindings>>();
  for (const fact of session.facts) {
    const ast = session.handlesByPath.get(fact.path)?.scriptAst;
    const record = (specifier: string, name: string | typeof allBindings) => {
      const target = index.resolveImport(fact, specifier);
      if (target === undefined) return;
      const names = consumers.get(target) ?? new Set<string | typeof allBindings>();
      consumers.set(target, names.add(name));
    };
    walkAstFacts(ast, (node) => {
      if (node.type === "ImportDeclaration") {
        for (const binding of node.specifiers) {
          if (binding.type === "ImportSpecifier") {
            if (node.importKind === "type" || binding.importKind === "type")
              record(node.source.value, importedName(binding));
          } else if (node.importKind === "type" && binding.type === "ImportNamespaceSpecifier") {
            record(node.source.value, allBindings);
          }
        }
      } else if (node.type === "ExportNamedDeclaration" && node.source) {
        for (const binding of node.specifiers) {
          if (node.exportKind === "type" || binding.exportKind === "type")
            record(node.source.value, moduleExportName(binding.local));
        }
      } else if (node.type === "ExportAllDeclaration" && node.exportKind === "type") {
        record(node.source.value, allBindings);
      } else if (node.type === "TSImportType") {
        const source = staticString(node.source);
        if (source === undefined) return;
        let name = node.qualifier;
        while (name?.type === "TSQualifiedName") name = name.left;
        record(source, name?.name ?? allBindings);
      }
    });
  }
  return consumers;
}
