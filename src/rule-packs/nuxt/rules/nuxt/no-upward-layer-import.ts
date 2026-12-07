import { staticString } from "../../../../core/ast.js";
import { isAbsolute, relative, resolve } from "pathe";
import type { RuleContext } from "../../../../core/index.js";
import { isInside } from "../../../../core/project-paths.js";
import { importCandidates } from "../../../../core/internal/workspace-dependencies.js";
import { diagnostics } from "../../diagnostics.js";
import { createRule, toPosixPath } from "./shared.js";
import {
  importSource,
  importVisitor,
  layerFor,
  projectLayers,
  resolveSpecifier,
  sideOf,
  TEST_FILE,
  type ImportNode,
  type LayerDirs,
} from "./import-boundaries.js";

const RULE_ID = "nuxt/layers/no-upward-import";

export const noUpwardLayerImport = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not import the app or a higher-priority layer from a base layer",
    category: "architecture",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/guide/going-further/layers",
    cacheScope: "none",
    requires: { script: true, nuxt: true, crossFile: true },
  },
  async create(ctx) {
    if (ctx.file.sourceKind === "module" || TEST_FILE.test(toPosixPath(ctx.file.relativePath)))
      return;
    const layers = projectLayers(ctx);
    const file = toPosixPath(ctx.file.path);
    const importerLayer = layerFor(ctx, file, layers);
    const priorities = manifestPriorities(ctx);
    const importerRank = rank(ctx, importerLayer, priorities);
    if (!importerRank) return;
    const importer = {
      file,
      layer: importerLayer,
      layers,
      side: sideOf(file, importerLayer) ?? "app",
    } as const;
    const graph = await ctx.inventory.importGraph();
    const edges = graph.importsOf(ctx.file.path);

    return importVisitor((node) => {
      if (isTypeOnlyDeclaration(node)) return;
      const source = importSource(node);
      const specifier = source && staticString(source);
      if (!source || !specifier) return;
      if (!priorities && !specifier.startsWith("./") && !specifier.startsWith("../")) return;
      const edge = edges.find(
        (candidate) =>
          candidate.specifier === specifier && candidate.kind !== "auto-import" && candidate.to,
      );
      if (!edge?.to) return;
      const target = toPosixPath(edge.to);
      // The graph resolves aliases for the project; Nuxt resolves them from the importing layer.
      const expected = resolveSpecifier(ctx, specifier, importer);
      if (!expected || !importCandidates(expected).includes(target)) return;
      // layerFor falls back to the app layer; that only holds for files that belong to the project.
      if (
        !isInside(target, ctx.project.root) &&
        !layers.some((layer) => isInside(target, layer.root))
      )
        return;
      const targetLayer = layerFor(ctx, target, layers);
      if (targetLayer.root === importerLayer.root) return;
      const targetRank = rank(ctx, targetLayer, priorities);
      if (targetRank === undefined || targetRank >= importerRank) return;
      const fromManifest = priorities?.has(importerLayer.root) && priorities.has(targetLayer.root);
      const where = (layer: LayerDirs) =>
        layer.root === toPosixPath(ctx.project.root)
          ? "the app"
          : `the layer ${toPosixPath(relative(ctx.project.root, layer.root))}`;
      ctx.report(
        diagnostics.NUXT0113({
          why: `${specifier} resolves to ${toPosixPath(relative(ctx.project.root, target))} in ${where(targetLayer)}, which overrides ${where(importerLayer)}. The base layer stops working on its own: it needs whichever project extends it to provide that file.`,
          fix: "Move what the base layer needs into the base layer and let the app import it from there, or take it as a prop, a config option or a component slot the app fills. Rely on Nuxt layer overrides (same path, higher priority) when the app should replace a file.",
        }),
        {
          ruleId: RULE_ID,
          severity: ctx.severity,
          category: "architecture",
          file: ctx.file.path,
          range: ctx.range(source),
          confidence: fromManifest ? "proven" : "heuristic-high",
        },
      );
    });
  },
});

/** Layer priorities from a current manifest, keyed by absolute root. */
function manifestPriorities(ctx: RuleContext): Map<string, number> | undefined {
  const nuxt = ctx.project.nuxt;
  if (!nuxt?.manifest?.hasManifest || !nuxt.manifest.isCurrent) return;
  const root = toPosixPath(ctx.project.root);
  return new Map(nuxt.layers.map((layer) => [absolute(root, layer.root), layer.priority]));
}

function absolute(root: string, path: string) {
  return toPosixPath(isAbsolute(path) ? path : resolve(root, path));
}

/** Lower numbers override higher ones. A current manifest lists every layer; without one, `layers/*` folders only rank below the app. */
function rank(
  ctx: RuleContext,
  layer: LayerDirs,
  priorities: Map<string, number> | undefined,
): number | undefined {
  const root = toPosixPath(ctx.project.root);
  if (layer.root === root) return 0;
  if (priorities) return priorities.get(layer.root);
  return toPosixPath(relative(root, layer.root)).startsWith("layers/") ? 1 : undefined;
}

/** Only a declaration-level `type` always erases: `import { type X }` can survive as a side-effect import under `verbatimModuleSyntax`. */
function isTypeOnlyDeclaration(node: ImportNode) {
  if (node.type === "ImportExpression") return false;
  return (node.type === "ImportDeclaration" ? node.importKind : node.exportKind) === "type";
}
