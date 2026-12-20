import type {
  ComponentNode,
  ComponentSlotHost,
  ComponentUsageGraph,
  RuleContext,
  SourceRange,
  TemplateElementNode,
  TemplateParentNode,
} from "../../../../core/index.js";
import type { NodeOf } from "../../../../core/ast.js";
import { bindingVnodeKey } from "../../../../core/internal/component-facts-bindings.js";
import { listenerKey } from "../../../../core/internal/component-facts-template.js";
import {
  findTemplateAttribute,
  findTemplateDirective,
  hasTemplateRenderGuard,
  slotHasSingleVNode,
  templateDirectiveBindings,
  templateExpressionReferences,
  TemplateNodeType,
  transitionDefaultChild,
} from "../../../../core/rule-authoring.js";
import { diagnostics } from "../../diagnostics.js";
import { findProperty, setupMacroCalls, vueObjects } from "./component-objects.js";
import { createRule, FORWARDING_ROOT_TAGS, fallthroughRoots, isEmitListener } from "./shared.js";
import { indexedScript } from "./vue-api.js";

const RULE_ID = "vue/attrs/no-duplicate-attr-inheritance";

const graphs = new WeakMap<object, ComponentUsageGraph>();

interface SlotContent {
  name: string;
  singleVNode: boolean;
}

function rootAtOffset(offset: number, ctx: RuleContext) {
  const contains = (loc: TemplateElementNode["loc"]) =>
    loc.start.offset <= offset && offset < loc.end.offset;
  return fallthroughRoots(ctx.file.templateAst?.children ?? []).find(
    ({ element }) => contains(element.loc) && !element.props.some((prop) => contains(prop.loc)),
  );
}

// A multi-root template does not inherit attrs, so binding `$attrs` there is required, and Vue
// merges fallthrough attrs into a root that binds `$attrs` without doubling handlers: only inner
// elements are defects. A component root passes the attrs on, and a renderless one drops them, so
// a component root counts only when Doctor reads it down to an element.
function duplicatesAttrs(offset: number, ctx: RuleContext) {
  const root = rootAtOffset(offset, ctx);
  if (!root) return false;
  if (bindsOnForwardedChild(root.element, offset, ctx.file.facts?.component?.emits)) return false;
  if (root.confidence === "proven") return true;
  const graph = graphs.get(ctx.file);
  if (!graph) return false;
  const file = ctx.file.path;
  const target = usageTarget(graph, file, root.element.loc.start.offset);
  const slot = slotAtOffset(root.element, offset);
  return (
    slot !== undefined &&
    rendersElementRoot(graph, target, {
      name: slot,
      singleVNode: slotHasSingleVNode(root.element, slot),
    }) &&
    bindingRendersInSlot(graph, file, root.element, offset)
  );
}

// A root <Transition> or <KeepAlive> hands its fallthrough attrs to its one child, so a child that
// binds $attrs itself receives them once unless it merges additional listeners.
function bindsOnForwardedChild(
  root: TemplateElementNode,
  offset: number,
  declaredEmits: readonly string[] | undefined,
) {
  if (
    root.tagType !== 1 ||
    !FORWARDING_ROOT_TAGS.has(root.tag) ||
    findTemplateAttribute(root, "is")?.value?.content.startsWith("vue:")
  )
    return false;
  const children = root.children.filter(
    (child) =>
      child.type === TemplateNodeType.ELEMENT ||
      (child.type === TemplateNodeType.TEXT && child.content.trim()),
  );
  const [child] = children;
  if (
    children.length !== 1 ||
    child.type !== TemplateNodeType.ELEMENT ||
    child.tagType === 3 ||
    findTemplateDirective(child, "for")
  )
    return false;

  const binding = child.props.find(
    ({ loc }) => loc.start.offset <= offset && offset < loc.end.offset,
  );
  if (!binding) return false;

  const emits = new Set(declaredEmits);
  return !child.props.some((prop) => {
    if (prop === binding) return false;
    let key: string;
    if (prop.type === TemplateNodeType.ATTRIBUTE) {
      key = prop.name;
    } else {
      if (prop.name !== "on" && prop.name !== "bind") return false;
      if (!prop.arg?.isStatic) return true;
      const modifiers = prop.modifiers.map(({ content }) => content);
      key =
        prop.name === "on"
          ? listenerKey(prop.arg.content, modifiers, child.tagType === 0)
          : bindingVnodeKey(prop.arg.content, modifiers);
    }
    return /^on[^a-z]/.test(key) && !isEmitListener(emits, key);
  });
}

function rendersElementRoot(
  graph: ComponentUsageGraph,
  file: string | undefined,
  slot: SlotContent | undefined,
  ancestors: ReadonlySet<string> = new Set(),
): boolean {
  const node = file === undefined ? undefined : graph.components.get(file);
  if (!node || ancestors.has(node.file)) return false;
  const { inheritAttrs, rootNodes, roots } = node.facts;
  if (inheritAttrs !== true || rootNodes !== 1) return false;
  const next = new Set(ancestors).add(node.file);
  return roots[0].branches.every(
    ({ kind, range }) =>
      (kind === "element" ||
        (kind === "component" &&
          rendersElementRoot(
            graph,
            usageTarget(graph, node.file, range.start),
            undefined,
            next,
          ))) &&
      (slot === undefined || branchRendersSlot(graph, node, range, slot, next)),
  );
}

function branchRendersSlot(
  graph: ComponentUsageGraph,
  node: ComponentNode,
  branch: SourceRange,
  slot: SlotContent,
  ancestors: ReadonlySet<string>,
): boolean {
  return node.facts.slotOutlets.some(
    (outlet) =>
      outlet.name === slot.name &&
      outlet.range.start >= branch.start &&
      outlet.range.end <= branch.end &&
      (!outlet.conditional || outlet.unguardedInRoot) &&
      !outlet.inFor &&
      (outlet.builtInHosts.length === 0 ||
        (outlet.builtInHostsForwardSlot === true && slot.singleVNode)) &&
      slotHostsRender(graph, node, outlet.host, ancestors),
  );
}

function slotHostsRender(
  graph: ComponentUsageGraph,
  node: ComponentNode,
  host: ComponentSlotHost | undefined,
  ancestors: ReadonlySet<string>,
): boolean {
  if (!host) return true;
  const edge = node.renders.at(host.usage);
  return (
    edge !== undefined &&
    host.slot !== null &&
    rendersSlot(
      graph,
      edge.target,
      { name: host.slot, singleVNode: host.singleVNode === true },
      ancestors,
    ) &&
    slotHostsRender(graph, node, edge.usage.host, ancestors)
  );
}

function rendersSlot(
  graph: ComponentUsageGraph,
  file: string | undefined,
  slot: SlotContent,
  ancestors: ReadonlySet<string> = new Set(),
): boolean {
  const node = file === undefined ? undefined : graph.components.get(file);
  if (!node || ancestors.has(node.file)) return false;
  const next = new Set(ancestors).add(node.file);
  return node.facts.roots.some(({ branches }) =>
    branches.every(({ range }) => branchRendersSlot(graph, node, range, slot, next)),
  );
}

function childAtOffset(element: TemplateElementNode, offset: number) {
  return element.children.find(
    (child): child is TemplateElementNode =>
      child.type === TemplateNodeType.ELEMENT &&
      child.loc.start.offset <= offset &&
      offset < child.loc.end.offset,
  );
}

function slotAtOffset(element: TemplateElementNode, offset: number) {
  const child = childAtOffset(element, offset);
  const slot =
    (child?.tagType === 3 ? findTemplateDirective(child, "slot") : undefined) ??
    findTemplateDirective(element, "slot");
  if (!slot?.arg) return "default";
  return slot.arg.isStatic ? slot.arg.content : undefined;
}

function bindingRendersInSlot(
  graph: ComponentUsageGraph,
  file: string,
  root: TemplateElementNode,
  offset: number,
): boolean {
  let element = childAtOffset(root, offset);
  while (element) {
    if (hasTemplateRenderGuard(element)) return false;
    if (element.props.some(({ loc }) => loc.start.offset <= offset && offset < loc.end.offset))
      return true;
    if (element.tagType === 2) return false;
    const child = childAtOffset(element, offset);
    if (element.tagType === 1 && (!child || transitionDefaultChild(element) !== child)) {
      const slot = slotAtOffset(element, offset);
      if (
        slot === undefined ||
        !rendersSlot(graph, usageTarget(graph, file, element.loc.start.offset), {
          name: slot,
          singleVNode: slotHasSingleVNode(element, slot),
        })
      )
        return false;
    }
    element = child;
  }
  return false;
}

function usageTarget(graph: ComponentUsageGraph, file: string, elementStart: number) {
  return graph.components
    .get(file)
    ?.renders.find(({ usage }) => usage.range.start === elementStart + 1)?.target;
}

export const noDuplicateAttrInheritance = createRule({
  meta: {
    id: RULE_ID,
    title: "Disable inheritAttrs when binding $attrs",
    category: "attrs",
    severity: "warn",
    confidence: "proven",
    docsUrl: "https://vuejs.org/guide/components/attrs.html#disabling-attribute-inheritance",
    cacheScope: "none",
    requires: { template: true, vue: true, crossFile: true },
  },
  async create(ctx) {
    const roots = fallthroughRoots(ctx.file.templateAst?.children ?? []);
    if (roots.some(({ confidence }) => confidence !== "proven"))
      graphs.set(ctx.file, await ctx.inventory.componentUsage());
    const parents = new WeakMap<TemplateElementNode, TemplateParentNode>();
    let inherits: boolean | undefined;
    return {
      template: {
        element(node, parent) {
          parents.set(node, parent);
          for (const prop of node.props) {
            if (
              prop.type !== TemplateNodeType.DIRECTIVE ||
              prop.name !== "bind" ||
              prop.arg ||
              !prop.exp
            )
              continue;
            const expression = ctx.helpers.parseTemplateExpression(prop.exp);
            const attrs =
              expression &&
              templateExpressionReferences(expression).find(({ id }) => id.name === "$attrs")?.id;
            if (!attrs || shadowsAttrs(node, parents) || !duplicatesAttrs(attrs.start, ctx))
              continue;
            inherits ??= inheritsAttrs(ctx);
            if (!inherits) return;
            ctx.report(
              diagnostics.VUE0030({
                why: 'With `inheritAttrs` left on, Vue applies fallthrough attrs to the component root as well as to the inner element that binds `v-bind="$attrs"`. Classes and ids land on two elements, and bubbling listeners such as `@click` run twice: once on the inner element and again on the root.',
                fix: 'Add `defineOptions({ inheritAttrs: false })` (or `inheritAttrs: false` in the component options) so attrs reach only the element that binds `v-bind="$attrs"`.',
              }),
              { ruleId: RULE_ID, file: ctx.file.path, range: ctx.range(attrs), fix: null },
            );
          }
        },
      },
    };
  },
});

// A `$attrs` that a `v-for` or `v-slot` declares is that variable, not the component's attrs.
function shadowsAttrs(
  element: TemplateElementNode,
  parents: WeakMap<TemplateElementNode, TemplateParentNode>,
): boolean {
  for (
    let node: TemplateParentNode | undefined = element;
    node?.type === TemplateNodeType.ELEMENT;
    node = parents.get(node)
  )
    for (const prop of node.props)
      if (
        prop.type === TemplateNodeType.DIRECTIVE &&
        templateDirectiveBindings(prop).includes("$attrs")
      )
        return true;
  return false;
}

/** Whether the last `inheritAttrs` literal in the component options or `defineOptions` is not false. */
function inheritsAttrs(ctx: RuleContext): boolean {
  const script = indexedScript(ctx);
  if (!script) return true;
  const settings: { at: number; value: boolean }[] = [];
  const read = (at: number, options: NodeOf<"ObjectExpression">) => {
    const value = findProperty(options, "inheritAttrs")?.value;
    if (value?.type === "Literal") settings.push({ at, value: Boolean(value.value) });
  };
  for (const object of vueObjects(ctx, script)) read(object.end, object);
  for (const call of setupMacroCalls(ctx, script, "defineOptions")) {
    const options = call.arguments.at(0);
    if (options?.type === "ObjectExpression") read(call.start, options);
  }
  return settings.sort((a, b) => a.at - b.at).at(-1)?.value ?? true;
}
