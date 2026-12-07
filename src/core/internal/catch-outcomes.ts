import {
  isFunctionNode,
  TYPE_AND_PARENS,
  TYPE_PARENS_CHAIN,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../ast.js";
import type { RuleContext } from "../primitives.js";

type Catch = NodeOf<"CatchClause">;

function isOperation(node: Node): boolean {
  return (
    node.type === "CallExpression" ||
    node.type === "NewExpression" ||
    node.type === "ImportExpression" ||
    node.type === "TaggedTemplateExpression"
  );
}

/** Syntactic operations in the block, excluding deferred code and inner protected tries. */
export function throwingOperations(block: Node): Node[] {
  const operations: Node[] = [];
  walk(block, (node, parent) => {
    if (node !== block && isFunctionNode(node)) return false;
    if (parent?.type === "TryStatement" && parent.handler && parent.block === node) return false;
    if (
      (parent?.type === "PropertyDefinition" || parent?.type === "AccessorProperty") &&
      !parent.static &&
      parent.value === node
    )
      return false;
    if (
      isOperation(node) ||
      (node.type === "AwaitExpression" &&
        !isOperation(unwrapExpression(node.argument, TYPE_PARENS_CHAIN)))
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
    case "UnaryExpression": {
      if (node.operator === "!" || node.operator === "typeof" || node.operator === "void")
        return isConstant(ctx, node.argument);
      if (node.operator === "delete") return false;
      const operand = unwrapExpression(node.argument, TYPE_AND_PARENS);
      return (
        operand.type === "Literal" &&
        !("regex" in operand) &&
        (node.operator !== "+" || !("bigint" in operand))
      );
    }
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
 * `undefined`. A catch that does anything else, such as destructuring the error or logging, gives none.
 */
export function constantCatchResult(ctx: RuleContext, handler: Catch): string | undefined {
  if (handler.param && handler.param.type !== "Identifier") return undefined;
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
