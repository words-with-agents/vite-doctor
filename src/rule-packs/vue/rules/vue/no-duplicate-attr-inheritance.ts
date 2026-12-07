import type {
  ComponentUsageGraph,
  RuleContext,
  TemplateElementNode,
} from "../../../../core/index.js";
import {
  createEslintVueRule,
  createRule,
  fallthroughRoots,
  offsetFromLineColumn,
} from "./shared.js";

const graphs = new WeakMap<object, ComponentUsageGraph>();

function rootAtMessage(message: { line: number; column: number }, ctx: RuleContext) {
  const offset = offsetFromLineColumn(ctx.file.text, message.line, message.column);
  const contains = (loc: TemplateElementNode["loc"]) =>
    loc.start.offset <= offset && offset < loc.end.offset;
  return fallthroughRoots(ctx.file.templateAst?.children ?? []).find(
    ({ element }) => contains(element.loc) && !element.props.some((prop) => contains(prop.loc)),
  );
}

// A component root passes the attrs on, and a renderless one drops them, so a component root
// counts only when Doctor reads it down to an element.
function rootReceivesAttrs(message: { line: number; column: number }, ctx: RuleContext) {
  const root = rootAtMessage(message, ctx);
  if (!root) return false;
  if (root.confidence === "proven") return true;
  const graph = graphs.get(ctx.file);
  return Boolean(
    graph &&
    rendersElementRoot(graph, usageTarget(graph, ctx.file.path, root.element.loc.start.offset)),
  );
}

function rendersElementRoot(
  graph: ComponentUsageGraph,
  file: string | undefined,
  seen = new Set<string>(),
): boolean {
  const node = file === undefined ? undefined : graph.components.get(file);
  if (!node || seen.has(node.file)) return false;
  const { inheritAttrs, rootNodes, roots } = node.facts;
  if (inheritAttrs !== true || rootNodes !== 1) return false;
  seen.add(node.file);
  return roots[0].branches.every(
    ({ kind, range }) =>
      kind === "element" ||
      (kind === "component" &&
        rendersElementRoot(graph, usageTarget(graph, node.file, range.start), seen)),
  );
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
  keepMessage: rootReceivesAttrs,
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
