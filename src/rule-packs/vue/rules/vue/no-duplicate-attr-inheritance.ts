import { createEslintVueRule, inheritingRoot, offsetFromLineColumn } from "./shared.js";

const FORWARDING_BUILT_INS = new Set(["transition", "transitiongroup", "keepalive"]);

export const noDuplicateAttrInheritance = createEslintVueRule({
  doctorId: "vue/attrs/no-duplicate-attr-inheritance",
  eslintId: "vue/no-duplicate-attr-inheritance",
  // eslint-plugin-vue skips multi-root templates by default (`checkMultiRootNodes: false`); they do
  // not inherit attrs, so binding `$attrs` there is required. Vue merges fallthrough attrs into a
  // root that already binds `$attrs` without doubling handlers, so only inner elements are defects.
  // A fragment root (`<slot>`, `v-for`, a `<template v-if>` with several children) or a Teleport takes no attrs to double.
  keepMessage: (message, ctx) => {
    const offset = offsetFromLineColumn(ctx.file.text, message.line, message.column);
    const roots = inheritingRoot(ctx.file.templateAst?.children ?? []);
    return Boolean(
      roots?.length &&
      !roots.some((root) =>
        root.props.some((prop) => prop.loc.start.offset <= offset && offset < prop.loc.end.offset),
      ),
    );
  },
  // A component root forwards fallthrough attrs only if it renders an element, and a renderless
  // provider such as reka-ui's TooltipProvider renders none. Doctor does not read that component.
  messageConfidence: (_message, ctx) => {
    const roots = inheritingRoot(ctx.file.templateAst?.children ?? []);
    return roots?.every(
      (root) =>
        root.tagType === 1 && !FORWARDING_BUILT_INS.has(root.tag.replaceAll("-", "").toLowerCase()),
    )
      ? "heuristic-medium"
      : undefined;
  },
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
