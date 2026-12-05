import { propertyKey, type Node } from "../../../../core/ast.js";
import { startTagEnd, TemplateNodeType } from "../../../../core/rule-authoring.js";
import { createRule } from "./shared.js";
import { diagnostics } from "../../diagnostics.js";

const RULE_ID = "vue/template/html-button-has-type";

function mayBindType(expression: Node | null): boolean {
  if (expression?.type !== "ObjectExpression") return true;
  return expression.properties.some((property) => {
    if (property.type === "SpreadElement") return true;
    const { key } = property;
    // Vue names a number key too: `{ 1: x }` binds the attribute `1`.
    const name = key.type === "Literal" ? String(key.value) : propertyKey(key, property.computed);
    return (
      name === undefined ||
      name === ".type" ||
      /^\^?type$/i.test(name) ||
      (name === "__proto__" &&
        !property.computed &&
        !property.shorthand &&
        !property.method &&
        property.kind === "init")
    );
  });
}

export const htmlButtonHasType = createRule({
  meta: {
    id: RULE_ID,
    title: "Require explicit button type inside forms",
    description:
      "Require native buttons inside a <form> to declare type so they do not submit it by accident.",
    why: 'A native button without type is type="submit". Inside a <form> a click submits the form and reloads the page or fires its submit handler. Outside a form the default does nothing, so Doctor reports only buttons with a <form> ancestor in the same template. A button in a component that another file renders inside a form is not seen.',
    recommendedReplacement:
      'Add type="button", type="submit", or type="reset" to native buttons inside forms.',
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
    return {
      template: {
        element(node) {
          if (node.tag === "form") formDepth++;
          if (node.tag !== "button" || formDepth === 0) return;
          if (
            ctx.helpers.hasVueAttribute(node, "type") ||
            ctx.helpers.hasVueDirective(node, "bind", "type") ||
            node.props.some(
              (prop) =>
                prop.type === TemplateNodeType.DIRECTIVE &&
                prop.name === "bind" &&
                !prop.arg &&
                mayBindType(prop.exp ? ctx.helpers.parseTemplateExpression(prop.exp) : null),
            )
          )
            return;

          const start = node.loc.start.offset;
          const insertAt = start + "<button".length;
          ctx.report(
            diagnostics.VUE0022({
              why: 'This button is inside a <form> and has no type, so it defaults to type="submit" and a click submits the form.',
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
        },
        "element:exit"(node) {
          if (node.tag === "form") formDepth--;
        },
      },
    };
  },
});
