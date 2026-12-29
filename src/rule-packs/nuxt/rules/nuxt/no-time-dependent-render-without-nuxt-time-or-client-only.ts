import { resolve } from "pathe";
import type {
  ComponentUsageFact,
  ComponentUsageGraph,
  RuleContext,
  TemplateElementNode,
} from "../../../../core/index.js";
import { pascalCase, tagCandidates } from "../../../../core/internal/component-facts.js";
import { TemplateNodeType, walkTemplate } from "../../../../core/rule-authoring.js";
import { componentMounts } from "./component-mounts.js";
import { initiallyInactiveTemplateBranches } from "./execution-evidence.js";
import { nuxtAppSources } from "./file-classification.js";
import {
  createRule,
  isClientOnlyPath,
  isLikelyRenderedTimeExpression,
  isNewDate,
  isNuxtRuntimeFile,
  report,
  rendersOnServer,
  walkScriptLocal,
} from "./shared.js";
import {
  coercedPropertyKey,
  isFunctionNode,
  isNullish,
  parentOf,
  TYPE_AND_PARENS,
  unwrapExpression,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";

export const noTimeDependentRenderWithoutNuxtTimeOrClientOnly = createRule({
  meta: {
    id: "nuxt/hydration/no-time-dependent-render-without-nuxttime-or-clientonly",
    title: "Use NuxtTime or ClientOnly for time-dependent rendering",
    category: "hydration",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl:
      "https://nuxt.com/docs/4.x/guide/best-practices/hydration#dynamic-content-based-on-time",
    requires: { script: true, nuxt: true, crossFile: true },
    cacheScope: "none",
    prefilter: { names: ["Date", "Math"] },
  },
  async create(ctx) {
    if (
      !isNuxtRuntimeFile(ctx) ||
      isClientOnlyPath(ctx.file.relativePath) ||
      ctx.helpers.isNuxtServerFile(ctx.file.relativePath) ||
      !rendersOnServer(ctx) ||
      !hasCandidateTimeCall(ctx)
    )
      return;
    const mounts = ctx.file.relativePath.endsWith(".vue")
      ? componentMounts(ctx, await ctx.inventory.componentUsage())
      : undefined;
    if (mounts && (mounts.clientOnly(ctx.file.path) || rendersOnlyAsIsland(ctx, mounts))) return;
    let inactive: ReadonlySet<TemplateElementNode> | undefined;
    const visit = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      const name = ctx.helpers.getCalleeName(node);
      if (name !== "Date.now" && name !== "Math.random" && !isNewDate(node)) return;
      if (isInsideUseStateInitializer(ctx, node) || ctx.helpers.isTypeOnlyContext(node)) return;
      const asyncData = asyncDataTimeContext(ctx, node);
      if (asyncData === "ignore") return;
      inactive ??= initiallyInactiveTemplateBranches(ctx, portaledSlots(ctx, mounts));
      if (!isLikelyRenderedTimeExpression(ctx, node, inactive, asyncData)) return;
      report(
        ctx,
        node,
        "nuxt/hydration/no-time-dependent-render-without-nuxttime-or-clientonly",
        "Time-dependent values rendered during SSR can differ by the time the client hydrates.",
        "Use <NuxtTime>, useState() with a stable value, or <ClientOnly> for client-only time output.",
      );
    };
    return { CallExpression: visit, NewExpression: visit };
  },
});

function hasCandidateTimeCall(ctx: RuleContext): boolean {
  let found = false;
  walkScriptLocal(ctx.file.scriptAst, (node) => {
    if (found) return;
    if (node.type !== "CallExpression" && node.type !== "NewExpression") return;
    const name = ctx.helpers.getCalleeName(node);
    if (name === "Date.now" || name === "Math.random" || isNewDate(node)) found = true;
  });
  return found;
}

function isInsideUseStateInitializer(ctx: RuleContext, node: Node): boolean {
  let parent = parentOf(node);
  while (parent) {
    if (parent.type === "CallExpression" && ctx.helpers.isCall(parent, "useState")) {
      const initializer = parent.arguments.at(1);
      return Boolean(initializer && node.start >= initializer.start && node.end <= initializer.end);
    }
    parent = parentOf(parent);
  }
  return false;
}

// Delegate keys to NUXT0028; handlers and transforms can reuse the payload during hydration.
function asyncDataTimeContext(
  ctx: RuleContext,
  node: Node,
): "ignore" | { call: NodeOf<"CallExpression">; callback: FunctionNode } | undefined {
  for (
    let child: Node = node, parent = parentOf(node);
    parent;
    child = parent, parent = parentOf(parent)
  ) {
    if (
      parent.type !== "CallExpression" ||
      !(
        ctx.helpers.isCall(parent, "useAsyncData") || ctx.helpers.isCall(parent, "useLazyAsyncData")
      )
    )
      continue;
    const index = parent.arguments.indexOf(child as (typeof parent.arguments)[number]);
    if (index === -1) continue;
    const first = unwrapExpression(parent.arguments.at(0), TYPE_AND_PARENS);
    const second = unwrapExpression(parent.arguments.at(1), TYPE_AND_PARENS);
    const third = unwrapExpression(parent.arguments.at(2), TYPE_AND_PARENS);
    if (first?.type === "SpreadElement" || second?.type === "SpreadElement") return;
    const handlerIndex = !isFunctionNode(first) || isFunctionNode(second) || third ? 1 : 0;
    if (handlerIndex === 1 && index === 0 && second) return "ignore";
    const options = handlerIndex === 1 ? third : second;
    const callback =
      index === handlerIndex
        ? handlerIndex === 1
          ? second
          : first
        : index === handlerIndex + 1 && options?.type === "ObjectExpression"
          ? containingAsyncDataTransform(node, options)
          : undefined;
    if (!preservesAsyncDataPayload(ctx, options)) return;
    if (callback === "ignore") return "ignore";
    if (!isFunctionNode(callback)) return;
    if (options?.type === "ObjectExpression" && !startsAsyncDataOnServer(options)) return "ignore";
    return { call: parent, callback };
  }
}

function containingAsyncDataTransform(
  node: Node,
  options: NodeOf<"ObjectExpression">,
): FunctionNode | "ignore" | undefined {
  for (
    let child: Node = node, parent = parentOf(node);
    parent && parent !== options;
    child = parent, parent = parentOf(parent)
  ) {
    if (parentOf(parent) !== options) continue;
    if (
      parent.type === "Property" &&
      parent.kind === "init" &&
      child === parent.value &&
      coercedPropertyKey(parent.key, parent.computed, TYPE_AND_PARENS) === "transform"
    ) {
      const callback = unwrapExpression(parent.value, TYPE_AND_PARENS);
      if (isFunctionNode(callback))
        return lastAsyncDataOption(options, "transform") === parent ? callback : "ignore";
    }
    return;
  }
}

function lastAsyncDataOption(options: NodeOf<"ObjectExpression">, name: string) {
  for (const property of options.properties.toReversed())
    if (
      property.type === "Property" &&
      coercedPropertyKey(property.key, property.computed, TYPE_AND_PARENS) === name
    )
      return property;
}

function startsAsyncDataOnServer(options: NodeOf<"ObjectExpression">): boolean {
  return ["server", "immediate"].every((name) => {
    const property = lastAsyncDataOption(options, name);
    if (property?.kind !== "init") return true;
    const value = unwrapExpression(property.value, TYPE_AND_PARENS);
    return value.type !== "Literal" || value.value !== false;
  });
}

function preservesAsyncDataPayload(ctx: RuleContext, options: Node | undefined): boolean {
  const isGlobal = (identifier: Node) => !ctx.helpers.hasLocalBinding(identifier);
  if (!options || isNullish(options, isGlobal)) return true;
  if (options.type !== "ObjectExpression") return false;
  return options.properties.every((property) => {
    if (property.type === "SpreadElement") return false;
    const name = coercedPropertyKey(property.key, property.computed, TYPE_AND_PARENS);
    if (name === undefined || name === "__proto__") return false;
    if (name !== "getCachedData" && name !== "serialize") return true;
    if (property.kind !== "init") return false;
    const value = unwrapExpression(property.value, TYPE_AND_PARENS);
    return (
      isNullish(value, isGlobal) ||
      (name === "serialize" && value.type === "Literal" && value.value === true)
    );
  });
}

function rendersOnlyAsIsland(ctx: RuleContext, mounts: ReturnType<typeof componentMounts>) {
  const file = ctx.file.path;
  if (!file.endsWith(".server.vue")) return false;
  const target = mounts.graph.components.get(file);
  if (!target || target.hasUntrackedImporter || mounts.hasUnknownMount(file)) return false;
  const manifest = ctx.project.nuxt?.manifest;
  if (!manifest?.componentIslands || !manifest.resolvedComponents) return false;
  return islandOnlyFiles(ctx, mounts.graph, manifest.resolvedComponents).has(file);
}

const islandsByGraph = new WeakMap<
  ComponentUsageGraph,
  WeakMap<Registrations, ReadonlySet<string>>
>();

function islandOnlyFiles(
  ctx: RuleContext,
  graph: ComponentUsageGraph,
  registrations: Registrations,
) {
  let byRegistrations = islandsByGraph.get(graph);
  if (!byRegistrations) islandsByGraph.set(graph, (byRegistrations = new WeakMap()));
  let files = byRegistrations.get(registrations);
  if (!files) {
    files = collectIslandOnlyFiles(ctx.project.root, graph, registrations);
    byRegistrations.set(registrations, files);
  }
  return files;
}

function collectIslandOnlyFiles(
  root: string,
  graph: ComponentUsageGraph,
  registrations: Registrations,
): ReadonlySet<string> {
  const mounted = new Set<string>();
  const mountedElsewhere = new Set<string>();
  const unresolvedNames = new Set<string>();
  for (const component of graph.components.values()) {
    for (const edge of component.dynamicRenders ?? [])
      (edge.nuxtMode === "server" ? mounted : mountedElsewhere).add(edge.target);
    for (const edge of component.renders) {
      if (edge.unresolvedNuxtName) unresolvedNames.add(edge.unresolvedNuxtName);
      if (!edge.target) continue;
      const island = edge.resolvedBy === "nuxt-components" && edge.nuxtMode === "server";
      (island ? mounted : mountedElsewhere).add(edge.target);
    }
  }
  const files = new Set<string>();
  for (const { name, file } of registrations) {
    const path = resolve(root, file);
    if (unresolvedNames.has(pascalCase(name))) mountedElsewhere.add(path);
    if (mounted.has(path)) files.add(path);
  }
  for (const file of mountedElsewhere) files.delete(file);
  return files;
}

function mayOverridePortal(usage: ComponentUsageFact) {
  return (
    usage.spreads.length > 0 ||
    usage.bindings.some(({ name }) => name === "portal") ||
    usage.attributes.some(({ name }) => name === "portal")
  );
}

const UI_COMPONENT =
  /(?:^|\/)@nuxt\/ui\/(?:dist\/|src\/)?runtime\/components\/(App|Theme|Slideover)\.vue$/;
const UI_PROVIDER_EXPORT = /^@nuxt\/ui\/components\/(App|Theme)\.vue$/;

type Registrations = readonly { name: string; file: string }[];
type UiPortals = { kinds: ReadonlyMap<string, string | undefined>; mayBeOverridden: boolean };

const uiPortalsByGraph = new WeakMap<ComponentUsageGraph, WeakMap<Registrations, UiPortals>>();

function uiPortals(graph: ComponentUsageGraph, registrations: Registrations): UiPortals {
  let byRegistrations = uiPortalsByGraph.get(graph);
  if (!byRegistrations) uiPortalsByGraph.set(graph, (byRegistrations = new WeakMap()));
  let portals = byRegistrations.get(registrations);
  if (!portals) {
    const kinds = uiComponentKinds(registrations);
    portals = { kinds, mayBeOverridden: portalMayBeOverridden(graph, kinds) };
    byRegistrations.set(registrations, portals);
  }
  return portals;
}

function uiComponentKinds(registrations: Registrations) {
  const kinds = new Map<string, string | undefined>();
  for (const { name, file } of registrations) {
    const key = pascalCase(name);
    // A name registered twice is ambiguous.
    kinds.set(key, kinds.has(key) ? undefined : file.match(UI_COMPONENT)?.[1]);
  }
  return kinds;
}

function portalMayBeOverridden(graph: ComponentUsageGraph, kinds: UiPortals["kinds"]) {
  for (const component of graph.components.values()) {
    if (
      component.renders.some(({ unresolvedNuxtName, usage }) => {
        const tags = tagCandidates(usage.tag);
        const binding = component.facts.imports.find(({ local }) => tags.includes(local));
        const name = binding?.source === "#components" ? binding.imported : pascalCase(usage.tag);
        const kind =
          binding && binding.source !== "#components"
            ? (binding.source.match(UI_PROVIDER_EXPORT)?.[1] ??
              binding.source.match(UI_COMPONENT)?.[1])
            : kinds.get(name.replace(/^Lazy(?=[A-Z])/, ""));
        return (
          kind === "Theme" ||
          unresolvedNuxtName === "UTheme" ||
          ((kind === "App" || unresolvedNuxtName === "UApp") && mayOverridePortal(usage))
        );
      })
    )
      return true;
  }
  return false;
}

function portaledSlots(ctx: RuleContext, mounts: ReturnType<typeof componentMounts> | undefined) {
  const slots = new Set<TemplateElementNode>();
  const root = ctx.file.templateAst;
  const nuxt = ctx.project.nuxt;
  const registrations = nuxt?.manifest?.resolvedComponents;
  const ui = nuxt?.modules?.find(({ name }) => name === "@nuxt/ui");
  if (!root || !mounts || !registrations || !ui?.version?.startsWith("4.")) return slots;
  for (const { root, srcDir } of nuxtAppSources(ctx)) {
    for (const directory of new Set([root, srcDir])) {
      if (
        ctx.fs
          .readDir(directory)
          ?.some(
            ({ name }) =>
              name.startsWith("app.config.") &&
              /\b(?:slideover|portal)\b/.test(ctx.fs.readText(`${directory}/${name}`) ?? ""),
          )
      )
        return slots;
    }
  }
  const { kinds, mayBeOverridden } = uiPortals(mounts.graph, registrations);
  if (mayBeOverridden) return slots;
  const component = mounts.graph.components.get(ctx.file.path);
  if (!component) return slots;
  walkTemplate(root, (node) => {
    if (node.type !== TemplateNodeType.ELEMENT) return;
    const edge = mounts.usage(ctx.file.path, node.loc.start.offset);
    if (!edge || mayOverridePortal(edge.usage)) return;
    const tags = tagCandidates(node.tag);
    const binding = component.facts.imports.find(({ local }) => tags.includes(local));
    if (
      (binding && binding.source !== "#components") ||
      tags.some((tag) => edge.usage.scope.includes(tag)) ||
      (!binding && tags.some((tag) => component.facts.localComponents?.includes(tag))) ||
      (!binding &&
        nuxt.componentTransformExclude?.some((pattern) => {
          pattern.lastIndex = 0;
          return pattern.test(ctx.file.path);
        })) ||
      kinds.get((binding?.imported ?? pascalCase(node.tag)).replace(/^Lazy(?=[A-Z])/, "")) !==
        "Slideover"
    )
      return;
    // Reka's portal mounts its content after hydration when Nuxt UI's portal is enabled.
    for (const child of node.children) {
      if (
        child.type !== TemplateNodeType.ELEMENT ||
        child.tag !== "template" ||
        child.props.length !== 1
      )
        continue;
      const slot = child.props.at(0);
      if (
        slot?.type === TemplateNodeType.DIRECTIVE &&
        slot.name === "slot" &&
        slot.arg?.isStatic &&
        slot.arg.content === "content"
      )
        slots.add(child);
    }
  });
  return slots;
}
