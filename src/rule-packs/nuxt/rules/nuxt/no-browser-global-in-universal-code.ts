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
import { isLoadedByNuxtApp } from "./loaded-app-files.js";
import { blockRange, inRange, moduleScriptRange } from "./module-scope-state.js";
import {
  isFunctionNode,
  parentOf,
  walk,
  type FunctionNode,
  type Node,
} from "../../../../core/ast.js";
import { expression } from "../../../typescript/rules/local-evidence.js";
import { localEvidence } from "./browser-global-callers/syntax.js";
import { callerNuxt, readSource } from "./browser-global-callers/sources.js";
import { inactiveTemplateBranches } from "./execution-evidence/initial-values.js";

function evaluationScope(node: Node) {
  const scope = nearestFunctionOrProgram(node);
  for (let child = node, parent = parentOf(node); parent && child !== scope;) {
    if (
      (parent.type === "PropertyDefinition" || parent.type === "AccessorProperty") &&
      !parent.static &&
      parent.value === child
    )
      return null;
    child = parent;
    parent = parentOf(parent);
  }
  return scope;
}

function moduleEvaluation(ctx: RuleContext) {
  const script = moduleScriptRange(ctx);
  const program = ctx.file.scriptAst;
  let calls: Map<FunctionNode, Node[]> | undefined;
  return (node: Node) => {
    if (!program || !inRange(node, script)) return false;
    const pending = new Set([node]);
    for (const site of pending) {
      const scope = evaluationScope(site);
      if (!scope) continue;
      if (scope.type === "Program") return true;
      if (scope.generator) continue;
      if (!calls) {
        const index = new Map<FunctionNode, Node[]>();
        walk(program, (call) => {
          if (
            (call.type !== "CallExpression" && call.type !== "NewExpression") ||
            !inRange(call, script)
          )
            return;
          let callee: Node = expression(call.callee, true);
          if (callee.type === "Identifier") {
            const binding = localEvidence(program).binding(callee);
            if (!binding || binding.written) return;
            const target =
              binding.kind === "const" ? expression(binding.init, true) : parentOf(binding.node);
            if (!isFunctionNode(target)) return;
            callee = target;
          }
          if (!isFunctionNode(callee) || !inRange(callee, script)) return;
          if (
            ctx.helpers.isClientOnlyExecutionContext(call, ctx.file.text, {
              nuxt: ctx.project.nuxt,
              vueSfc: ctx.file.isVueSfc,
            })
          )
            return;
          const sites = index.get(callee) ?? [];
          sites.push(call);
          index.set(callee, sites);
        });
        calls = index;
      }
      for (const call of calls.get(scope) ?? []) pending.add(call);
    }
    return false;
  };
}

type RenderSite = { from: string; offset: number };

const dynamicCallersByGraph = new WeakMap<ComponentUsageGraph, Map<string, RenderSite[]>>();

function dynamicSsrCallers(graph: ComponentUsageGraph) {
  const cached = dynamicCallersByGraph.get(graph);
  if (cached) return cached;
  const callers = new Map<string, RenderSite[]>();
  for (const component of graph.components.values()) {
    for (const edge of component.dynamicRenders ?? []) {
      if (edge.clientOnlySlot || edge.unknownSsrSlot || edge.nuxtMode === "client") continue;
      const sites = callers.get(edge.target) ?? [];
      sites.push({ from: component.file, offset: edge.offset });
      callers.set(edge.target, sites);
    }
  }
  dynamicCallersByGraph.set(graph, callers);
  return callers;
}

function isInactiveRenderSite(ctx: RuleContext, from: string, offset: number) {
  const key = `nuxt:ssr-inactive-render-ranges:${from}`;
  let ranges = ctx.cache.get<ReadonlyArray<readonly [number, number]>>(key);
  if (!ranges) {
    const source = readSource(ctx, from);
    ranges = source
      ? [
          ...inactiveTemplateBranches({
            root: source.template,
            block: source.templateBlock,
            setup: source.scriptSetupOnly ? source.program : undefined,
            helpers: ctx.helpers,
            nuxt: callerNuxt(ctx, from),
          }),
        ].map(({ loc }) => [loc.start.offset, loc.end.offset] as const)
      : [];
    ctx.cache.set(key, ranges);
  }
  return ranges.some(([start, end]) => start <= offset && offset < end);
}

function hasSsrRenderPath(ctx: RuleContext, graph: ComponentUsageGraph) {
  const dynamicCallers = dynamicSsrCallers(graph);
  const pending = new Set([resolve(ctx.project.root, ctx.file.path)]);
  for (const component of pending) {
    if (isClientOnlyPath(component)) continue;
    if (isNuxtSsrEntryPath(ctx, component)) return true;
    for (const usage of graph.components.get(component)?.callers ?? []) {
      if (
        !usage.clientOnlySlot &&
        !usage.unknownSsrSlot &&
        usage.nuxtMode !== "client" &&
        !isInactiveRenderSite(ctx, usage.from, usage.usage.range.start - 1)
      )
        pending.add(usage.from);
    }
    for (const { from, offset } of dynamicCallers.get(component) ?? []) {
      if (!isInactiveRenderSite(ctx, from, offset)) pending.add(from);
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
    if (!(await isLoadedByNuxtApp(ctx))) return;
    const needsGraph = !renders || requiresNuxtSsrProof(ctx) || hasClientPluginRegistrations(ctx);
    const graph = needsGraph ? await ctx.inventory.importGraph() : undefined;
    const externalImports = renders ? undefined : ssrImportPath(ctx, ctx.file.path, graph);
    const rendersComponent =
      !renders && ctx.file.isVueSfc && hasSsrRenderPath(ctx, await ctx.inventory.componentUsage());
    if (!renders && !externalImports && !rendersComponent) return;
    const setup = blockRange(ctx, "scriptSetup");
    const clientOnlySetup = setup && (await rendersOnlyInClientOnlyPages(ctx)) ? setup : null;
    const evidence = createNuxtRuntimeEvidence(ctx, graph);
    const runsInModule = moduleEvaluation(ctx);
    return {
      Identifier(node) {
        if (!BROWSER_GLOBALS.has(node.name)) return;
        if (inRange(node, clientOnlySetup)) return;
        const needsModuleProof = !renders && ctx.file.isVueSfc && !rendersComponent;
        const proof = evidence.universalBrowserGlobalEvidence(node);
        if (!proof) return;
        const importTime = runsInModule(node);
        if (needsModuleProof && !importTime) return;
        const { caller, imports } = proof;
        const related = [
          ...(caller ? [caller, ...(caller.via ?? [])] : []).map((site) => ({
            file: site.file,
            range: site.range,
            message: `SSR call to ${site.callee}()`,
          })),
          ...(
            imports ??
            (!ctx.file.isVueSfc || importTime ? externalImports : undefined) ??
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
          caller
            ? `${node.name} is browser-only, and ${relative(ctx.project.root, caller.file)}:${caller.line} calls ${caller.callee}() while Nuxt renders on the server.`
            : `${node.name} is browser-only and this file can run during SSR.`,
          replacementForBrowserGlobal(node, importTime),
          {
            severity: evidence.universalBrowserGlobalSeverity(node),
            related: related.length ? related : undefined,
          },
        );
      },
    };
  },
});
