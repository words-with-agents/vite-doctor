import type {
  ComponentNode,
  ComponentSlotHost,
  ComponentUsageGraph,
  RuleContext,
  SourceRange,
  TemplateElementNode,
} from "../../../../core/index.js";
import { bindingVnodeKey } from "../../../../core/internal/component-facts-bindings.js";
import { listenerKey } from "../../../../core/internal/component-facts-template.js";
import {
  findTemplateAttribute,
  findTemplateDirective,
  hasTemplateRenderGuard,
  slotHasSingleVNode,
  TemplateNodeType,
  transitionDefaultChild,
} from "../../../../core/rule-authoring.js";
import {
  createEslintVueRule,
  createRule,
  FORWARDING_ROOT_TAGS,
  fallthroughRoots,
  isEmitListener,
  offsetFromLineColumn,
} from "./shared.js";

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

// A component root passes the attrs on, and a renderless one drops them, so a component root
// counts only when Doctor reads it down to an element.
function duplicatesAttrs(message: { line: number; column: number }, ctx: RuleContext) {
  const offset = offsetFromLineColumn(ctx.file.text, message.line, message.column);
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

const rule = createEslintVueRule({
  doctorId: "vue/attrs/no-duplicate-attr-inheritance",
  eslintId: "vue/no-duplicate-attr-inheritance",
  // eslint-plugin-vue skips multi-root templates by default (`checkMultiRootNodes: false`); they do
  // not inherit attrs, so binding `$attrs` there is required. Vue merges fallthrough attrs into a
  // root that already binds `$attrs` without doubling handlers, so only inner elements are defects.
  keepMessage: duplicatesAttrs,
  meta: {
    id: "vue/attrs/no-duplicate-attr-inheritance",
    title: "Disable inheritAttrs when binding $attrs",
    category: "attrs",
    severity: "warn",
    confidence: "proven",
    docsUrl: "https://vuejs.org/guide/components/attrs.html#disabling-attribute-inheritance",
    cacheScope: "none",
    requires: { template: true, vue: true, crossFile: true },
  },
});

export const noDuplicateAttrInheritance = createRule({
  meta: rule.meta,
  async create(ctx) {
    const roots = fallthroughRoots(ctx.file.templateAst?.children ?? []);
    if (roots.some(({ confidence }) => confidence !== "proven"))
      graphs.set(ctx.file, await ctx.inventory.componentUsage());
    return rule.create(ctx);
  },
});
