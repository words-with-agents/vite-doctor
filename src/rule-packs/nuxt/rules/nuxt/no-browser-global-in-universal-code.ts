import { relative, resolve } from "pathe";
import {
  BROWSER_GLOBALS,
  createRule,
  nearestFunctionOrProgram,
  rendersOnServer,
  replacementForBrowserGlobal,
  report,
} from "./shared.js";
import type { ComponentUsageGraph, RuleContext } from "../../../../core/index.js";
import { createNuxtRuntimeEvidence } from "./evidence.js";
import {
  rendersOnlyInClientOnlyPages,
  requiresNuxtSsrProof,
  ssrImportPath,
} from "./browser-global-callers.js";
import { hasClientPluginRegistrations, isClientOnlyPath } from "./client-only-files.js";
import {
  belongsToNestedClientOnlyApp,
  isNuxtRuntimeFile,
  isNuxtSsrEntryPath,
} from "./file-classification.js";
import { blockRange, inRange, moduleScriptRange } from "./module-scope-state.js";
import { parentOf, type Node } from "../../../../core/ast.js";

function isModuleScopeRead(ctx: RuleContext, node: Node) {
  if (nearestFunctionOrProgram(node)?.type !== "Program" || !inRange(node, moduleScriptRange(ctx)))
    return false;
  for (
    let child = node, parent = parentOf(node);
    parent;
    child = parent, parent = parentOf(parent)
  ) {
    if (
      (parent.type === "PropertyDefinition" || parent.type === "AccessorProperty") &&
      !parent.static &&
      parent.value === child
    )
      return false;
  }
  return true;
}

function hasSsrRenderPath(ctx: RuleContext, graph: ComponentUsageGraph) {
  const pending = new Set([resolve(ctx.project.root, ctx.file.path)]);
  for (const component of pending) {
    if (isClientOnlyPath(component)) continue;
    if (isNuxtSsrEntryPath(ctx, component)) return true;
    for (const usage of graph.components.get(component)?.callers ?? []) {
      if (!usage.clientOnlySlot && !usage.unknownSsrSlot && usage.nuxtMode !== "client")
        pending.add(usage.from);
    }
  }
  return false;
}

export const noBrowserGlobalInUniversalCode = createRule({
  meta: {
    id: "nuxt/hydration/no-browser-global-in-universal-code",
    title: "Avoid browser globals in universal code",
    category: "hydration",
    severity: "error",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl:
      "https://nuxt.com/docs/4.x/guide/best-practices/hydration#browser-only-apis-in-server-context",
    reportScope: "project",
    cacheScope: "none",
    requires: { script: true, nuxt: true, crossFile: true },
  },
  async create(ctx) {
    const renders = rendersOnServer(ctx);
    if (!renders && (!belongsToNestedClientOnlyApp(ctx) || !isNuxtRuntimeFile(ctx))) return;
    const needsGraph = !renders || requiresNuxtSsrProof(ctx) || hasClientPluginRegistrations(ctx);
    const graph = needsGraph ? await ctx.inventory.importGraph() : undefined;
    const externalImports = renders ? undefined : ssrImportPath(ctx, ctx.file.path, graph);
    const rendersComponent =
      !renders && ctx.file.isVueSfc && hasSsrRenderPath(ctx, await ctx.inventory.componentUsage());
    if (!renders && !externalImports && !rendersComponent) return;
    const setup = blockRange(ctx, "scriptSetup");
    const clientOnlySetup = setup && (await rendersOnlyInClientOnlyPages(ctx)) ? setup : null;
    const evidence = createNuxtRuntimeEvidence(ctx, graph);
    return {
      Identifier(node) {
        if (!BROWSER_GLOBALS.has(node.name)) return;
        if (inRange(node, clientOnlySetup)) return;
        const moduleScope = isModuleScopeRead(ctx, node);
        if (!renders && ctx.file.isVueSfc && !rendersComponent && !moduleScope) return;
        const proof = evidence.universalBrowserGlobalEvidence(node);
        if (!proof) return;
        const { caller, imports } = proof;
        const related = [
          ...(caller ? [caller, ...(caller.via ?? [])] : []).map((site) => ({
            file: site.file,
            range: site.range,
            message: `SSR call to ${site.callee}()`,
          })),
          ...(
            imports ??
            (ctx.file.isVueSfc && !moduleScope ? undefined : externalImports) ??
            []
          ).map((edge) => ({
            file: edge.from,
            range: edge.range,
            message: `SSR dependency on ${edge.specifier}`,
          })),
        ];
        report(
          ctx,
          node,
          "nuxt/hydration/no-browser-global-in-universal-code",
          evidence.universalBrowserGlobalSeverity(node),
          "hydration",
          caller
            ? `${node.name} is browser-only, and ${relative(ctx.project.root, caller.file)}:${caller.line} calls ${caller.callee}() while Nuxt renders on the server.`
            : `${node.name} is browser-only and this file can run during SSR.`,
          replacementForBrowserGlobal(node, moduleScope),
          undefined,
          related.length ? related : undefined,
        );
      },
    };
  },
});
