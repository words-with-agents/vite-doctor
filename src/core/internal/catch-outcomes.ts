import {
  isFunctionNode,
  TYPE_AND_PARENS,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../ast.js";
import type { RuleContext } from "../primitives.js";

type Catch = NodeOf<"CatchClause">;

/** Calls, `new`, dynamic imports and awaited values in a block, not looking into nested functions. */
export function throwingOperations(block: Node): Node[] {
  const operations: Node[] = [];
  walk(block, (node) => {
    if (node !== block && isFunctionNode(node)) return false;
    if (
      node.type === "CallExpression" ||
      node.type === "NewExpression" ||
      node.type === "ImportExpression" ||
      node.type === "TaggedTemplateExpression"
    )
      operations.push(node);
    else if (
      node.type === "AwaitExpression" &&
      unwrapExpression(node.argument, TYPE_AND_PARENS).type !== "CallExpression"
    )
      operations.push(node);
  });
  return operations;
}

export function operationLabel(ctx: RuleContext, operation: Node): string {
  const target =
    operation.type === "CallExpression"
      ? operation.callee
      : operation.type === "NewExpression"
        ? operation
        : operation.type === "TaggedTemplateExpression"
          ? operation.tag
          : operation;
  const text = ctx.file.text.slice(target.start, target.end).replace(/\s+/g, " ");
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}

function isConstant(ctx: RuleContext, input: Node | null | undefined): boolean {
  if (!input) return false;
  const node = unwrapExpression(input, TYPE_AND_PARENS);
  switch (node.type) {
    case "Literal":
      return true;
    case "TemplateLiteral":
      return node.expressions.length === 0;
    case "Identifier":
      return node.name === "undefined" && !ctx.helpers.hasLocalBinding(node);
    case "UnaryExpression":
      return node.operator !== "delete" && isConstant(ctx, node.argument);
    case "ArrayExpression":
      return node.elements.every(
        (element) =>
          element === null || (element.type !== "SpreadElement" && isConstant(ctx, element)),
      );
    case "ObjectExpression":
      return node.properties.every(
        (property) =>
          property.type === "Property" &&
          !property.computed &&
          property.kind === "init" &&
          !property.method &&
          isConstant(ctx, property.value),
      );
    default:
      return false;
  }
}

/**
 * What a catch whose only statement is `return <constant>` hands back, as written. `return;` gives
 * `undefined`. A catch that does anything else, such as logging or reading the error, gives none.
 */
export function constantCatchResult(ctx: RuleContext, handler: Catch): string | undefined {
  const { body } = handler.body;
  if (body.length !== 1) return undefined;
  const [statement] = body;
  if (statement.type !== "ReturnStatement") return undefined;
  if (!statement.argument) return "undefined";
  if (!isConstant(ctx, statement.argument)) return undefined;
  return ctx.file.text
    .slice(statement.argument.start, statement.argument.end)
    .replace(/\s+/g, " ")
    .slice(0, 40);
}
