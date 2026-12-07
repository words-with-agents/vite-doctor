import { propertyKey, type Node } from "../../../../core/ast.js";
import type { TemplateElementNode } from "../../../../core/index.js";
import {
  findTemplateAttribute,
  startTagEnd,
  TemplateNodeType,
} from "../../../../core/rule-authoring.js";
import { createRule } from "./shared.js";
import { diagnostics } from "../../diagnostics.js";

const RULE_ID = "vue/template/html-button-has-type";

function objectMayBindAttribute(expression: Node | null, attribute: string): boolean {
  if (expression?.type !== "ObjectExpression") return true;
  return expression.properties.some((property) => {
    if (property.type === "SpreadElement") return true;
    const { key } = property;
    // Vue names a number key too: `{ 1: x }` binds the attribute `1`.
    const name = key.type === "Literal" ? String(key.value) : propertyKey(key, property.computed);
    return (
      name === undefined ||
      name === `.${attribute}` ||
      name.replace(/^\^/, "").toLowerCase() === attribute ||
      (name === "__proto__" &&
        !property.computed &&
        !property.shorthand &&
        !property.method &&
        property.kind === "init")
    );
  });
}

const clickGuards = new Set(["self", "ctrl", "shift", "alt", "meta", "exact", "left"]);

function hasUnconditionalClickPrevention(node: TemplateElementNode): boolean {
  return node.props.some((prop) => {
    if (
      prop.type !== TemplateNodeType.DIRECTIVE ||
      prop.name !== "on" ||
      !prop.arg?.isStatic ||
      prop.arg.content !== "click"
    )
      return false;

    let preventsClick = false;
    for (const { content } of prop.modifiers) {
      if (content === "prevent") preventsClick = true;
      else if (content === "stop" || content === "capture") continue;
      else if (!preventsClick || !clickGuards.has(content)) return false;
    }
    return preventsClick;
  });
}

export const htmlButtonHasType = createRule({
  meta: {
    id: RULE_ID,
    title: "Require explicit button type for form-associated buttons",
    description:
      "Require native buttons associated with a form to declare type so they do not submit it by accident.",
    why: "A native button without an explicit type can submit its form on click. Doctor looks for a form ancestor or a matching literal form reference in the same template. It does not infer ancestry across a Teleport that may move the button, or resolve dynamic form references or cross-file ownership.",
    recommendedReplacement:
      'Add type="button", type="submit", or type="reset" to native buttons associated with a form.',
    examples: [
      {
        title: "Use explicit button type",
        language: "vue",
        invalid:
          '<template>\n  <form @submit.prevent="send">\n    <button @click="cancel">Cancel</button>\n  </form>\n</template>',
        valid:
          '<template>\n  <form @submit.prevent="send">\n    <button type="button" @click="cancel">Cancel</button>\n  </form>\n</template>',
      },
    ],
    category: "template",
    severity: "warn",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button#type",
    requires: { template: true, vue: true },
  },
  create(ctx) {
    let formDepth = 0;
    const teleportedDepths: number[] = [];
    const formIds = new Set<string>();
    const candidates: { node: TemplateElementNode; formId?: string }[] = [];

    function mayBindAttribute(node: TemplateElementNode, attribute: string) {
      return node.props.some((prop) => {
        if (prop.type !== TemplateNodeType.DIRECTIVE || prop.name !== "bind") return false;
        if (prop.arg) return !prop.arg.isStatic || prop.arg.content.toLowerCase() === attribute;
        return objectMayBindAttribute(
          prop.exp ? ctx.helpers.parseTemplateExpression(prop.exp) : null,
          attribute,
        );
      });
    }

    function mayTeleport(node: TemplateElementNode) {
      return (
        node.tagType === 1 &&
        (node.tag === "Teleport" || node.tag === "teleport") &&
        (!findTemplateAttribute(node, "disabled") || mayBindAttribute(node, "disabled"))
      );
    }

    return {
      template: {
        element(node) {
          if (mayTeleport(node)) {
            teleportedDepths.push(formDepth);
            formDepth = 0;
          }
          if (node.tagType !== 0 || node.ns !== 0) return;
          if (node.tag === "form") {
            formDepth++;
            const id = findTemplateAttribute(node, "id")?.value?.content;
            if (id && !mayBindAttribute(node, "id")) formIds.add(id);
          }
          if (node.tag !== "button") return;
          const form = findTemplateAttribute(node, "form");
          const formId = form?.value?.content;
          if ((form ? !formId : formDepth === 0) || mayBindAttribute(node, "form")) return;
          if (ctx.helpers.hasVueAttribute(node, "type") || mayBindAttribute(node, "type")) return;
          if (hasUnconditionalClickPrevention(node)) return;

          candidates.push({ node, formId });
        },
        "element:exit"(node) {
          if (node.tag === "form" && node.tagType === 0 && node.ns === 0) formDepth--;
          if (mayTeleport(node)) formDepth = teleportedDepths.pop() ?? 0;
        },
        "root:exit"() {
          for (const { node, formId } of candidates) {
            if (formId && !formIds.has(formId)) continue;
            const start = node.loc.start.offset;
            const insertAt = start + "<button".length;
            ctx.report(
              diagnostics.VUE0022({
                why: formId
                  ? "This button references a form in the same template and has no type, so clicking it can submit that form."
                  : "This button is inside a <form> and has no type, so clicking it can submit the form.",
                fix: 'Add type="button" unless this button intentionally submits the form.',
              }),
              {
                ruleId: RULE_ID,
                severity: "warn",
                category: "template",
                file: ctx.file.path,
                range: ctx.range(start, startTagEnd(node, ctx.file.text)),
                fix: {
                  kind: "suggestion",
                  edits: [{ range: { start: insertAt, end: insertAt }, text: ' type="button"' }],
                },
              },
            );
          }
        },
      },
    };
  },
});
