import type { TemplateElementNode } from "../../../../core/index.js";
import { sfcScriptBindings } from "../../../../core/internal/sfc.js";
import {
  findTemplateDirective,
  templateDirectiveBindings,
  templateExpressionReferences,
  TemplateNodeType,
} from "../../../../core/rule-authoring.js";
import { diagnostics } from "../../diagnostics.js";
import { createRule } from "./shared.js";

const RULE_ID = "vue/template/no-v-if-with-v-for";

// A `v-if` that ignores the loop variable still renders the whole list or nothing in Vue 3, so
// only the variant that reads the loop variable is a defect.
export const noVIfWithVFor = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not read v-for variables in v-if on the same element",
    category: "template",
    severity: "error",
    confidence: "proven",
    docsUrl: "https://vuejs.org/guide/essentials/list.html#v-for-with-v-if",
    requires: { template: true, vue: true },
  },
  create(ctx) {
    const ancestors: TemplateElementNode[] = [];
    let bindings: Set<string> | undefined;

    function visibleBeforeLoop(name: string) {
      for (const element of ancestors) {
        for (const prop of element.props) {
          if (
            prop.type === TemplateNodeType.DIRECTIVE &&
            (prop.name === "for" || prop.name === "slot") &&
            templateDirectiveBindings(prop).includes(name)
          )
            return true;
        }
      }
      bindings ??= new Set(
        Object.keys(sfcScriptBindings(ctx.file.path, ctx.file.text, ctx.fs) ?? {}),
      );
      return bindings.has(name);
    }

    return {
      template: {
        element(node) {
          ancestors.push(node);
        },
        "element:exit"(node) {
          ancestors.pop();
          const vFor = findTemplateDirective(node, "for");
          if (!vFor) return;
          const aliases = templateDirectiveBindings(vFor);
          for (const prop of node.props) {
            if (prop.type !== TemplateNodeType.DIRECTIVE || prop.name !== "if" || !prop.exp)
              continue;
            const test = ctx.helpers.parseTemplateExpression(prop.exp);
            if (
              !test ||
              !templateExpressionReferences(test).some(
                ({ id }) => aliases.includes(id.name) && !visibleBeforeLoop(id.name),
              )
            )
              continue;
            ctx.report(
              diagnostics.VUE0029({
                why: 'In Vue 3, `v-if` has higher precedence than `v-for` on the same element, so the condition runs before the loop and cannot see the loop variable. A condition such as `v-if="item.active"` reads an undefined `item` and throws during render or hides the whole list instead of filtering it.',
                fix: 'Loop over a filtered computed (`const activeItems = computed(() => items.value.filter((item) => item.active))`), or move `v-for` to a wrapping `<template v-for="item in items">` and keep `v-if` on the inner element.',
              }),
              { ruleId: RULE_ID, file: ctx.file.path, range: ctx.range(prop), fix: null },
            );
          }
        },
      },
    };
  },
});
