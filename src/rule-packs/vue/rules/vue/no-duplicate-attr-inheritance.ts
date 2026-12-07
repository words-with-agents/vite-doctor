import type { RuleContext, TemplateElementNode } from "../../../../core/index.js";
import { createEslintVueRule, fallthroughRoots, offsetFromLineColumn } from "./shared.js";

function rootAtMessage(message: { line: number; column: number }, ctx: RuleContext) {
  const offset = offsetFromLineColumn(ctx.file.text, message.line, message.column);
  const contains = (loc: TemplateElementNode["loc"]) =>
    loc.start.offset <= offset && offset < loc.end.offset;
  return fallthroughRoots(ctx.file.templateAst?.children ?? []).find(
    ({ element }) => contains(element.loc) && !element.props.some((prop) => contains(prop.loc)),
  );
}

export const noDuplicateAttrInheritance = createEslintVueRule({
  doctorId: "vue/attrs/no-duplicate-attr-inheritance",
  eslintId: "vue/no-duplicate-attr-inheritance",
  // eslint-plugin-vue skips multi-root templates by default (`checkMultiRootNodes: false`); they do
  // not inherit attrs, so binding `$attrs` there is required. Vue merges fallthrough attrs into a
  // root that already binds `$attrs` without doubling handlers, so only inner elements are defects.
  keepMessage: (message, ctx) => Boolean(rootAtMessage(message, ctx)),
  messageConfidence: (message, ctx) => rootAtMessage(message, ctx)?.confidence,
  meta: {
    id: "vue/attrs/no-duplicate-attr-inheritance",
    title: "Disable inheritAttrs when binding $attrs",
    category: "attrs",
    severity: "warn",
    confidence: "proven",
    docsUrl: "https://vuejs.org/guide/components/attrs.html#disabling-attribute-inheritance",
    requires: { template: true, vue: true },
  },
});
