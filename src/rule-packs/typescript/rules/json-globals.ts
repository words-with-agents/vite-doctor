import type { RuleContext } from "../../../core/index.js";
import type { Node, NodeOf } from "../../../core/ast.js";

export const globalObjectNames = new Set(["globalThis", "window"]);
const deserializerObjectNames = new Set(["JSON", "localStorage", "sessionStorage"]);

export function deserializerObjectName(ctx: RuleContext, node: Node): string | null {
  if (node.type === "Identifier") {
    if (!deserializerObjectNames.has(node.name)) return null;
    return ctx.helpers.hasLocalBinding(node) ? null : node.name;
  }
  if (node.type !== "MemberExpression") return null;
  if (node.object.type !== "Identifier" || !globalObjectNames.has(node.object.name)) return null;
  if (ctx.helpers.hasLocalBinding(node.object)) return null;
  const propertyName = memberPropertyName(node);
  return propertyName && deserializerObjectNames.has(propertyName) ? propertyName : null;
}

// Not memberName: this also reads `this.#name` and never a template-literal key.
export function memberPropertyName(node: NodeOf<"MemberExpression">): string | null {
  const name = node.computed
    ? node.property.type === "Literal"
      ? node.property.value
      : undefined
    : node.property.name;
  return typeof name === "string" ? name : null;
}
