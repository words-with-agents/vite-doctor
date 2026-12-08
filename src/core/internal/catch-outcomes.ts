import {
  isFunctionNode,
  TYPE_AND_PARENS,
  TYPE_PARENS_CHAIN,
  unwrapExpression,
  walk,
  type FunctionNode,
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

export interface SwallowedCatch {
  handler: Catch;
  /** The calls in the try, which can fail. */
  operations: Node[];
  /** What the function hands back instead of the failure, as written. */
  result: string;
  /** Set when the catch returns `null` or `undefined`, which frameworks often treat as "no value". */
  nullish: "null" | "undefined" | undefined;
}

/** Skip finalizers with an explicit transfer rather than prove the catch return survives them. */
function finalizerMayOverride(finalizer: Node): boolean {
  const transfers: Node[] = [];
  walk(finalizer, (current) => {
    if (transfers.length || isFunctionNode(current)) return false;
    if (
      current.type === "ReturnStatement" ||
      current.type === "ThrowStatement" ||
      current.type === "BreakStatement" ||
      current.type === "ContinueStatement"
    )
      transfers.push(current);
  });
  return transfers.length > 0;
}

function nullishResult(handler: Catch): SwallowedCatch["nullish"] {
  const [statement] = handler.body.body;
  if (statement.type !== "ReturnStatement") return undefined;
  const value = unwrapExpression(statement.argument, TYPE_AND_PARENS);
  if (!value) return "undefined";
  if (value.type === "Literal" && value.value === null) return "null";
  if (
    (value.type === "Identifier" && value.name === "undefined") ||
    (value.type === "UnaryExpression" && value.operator === "void")
  )
    return "undefined";
  return undefined;
}

/**
 * The catches in `fn`, not counting its nested functions, whose only statement returns a constant
 * while the try runs something that can fail.
 */
export function swallowedCatches(ctx: RuleContext, fn: FunctionNode): SwallowedCatch[] {
  const found: SwallowedCatch[] = [];
  if (!fn.body) return found;
  const overridingFinalizers = new WeakSet<Node>();
  const overridden = new WeakSet<Node>();
  walk(fn.body, (node, parent) => {
    if (isFunctionNode(node)) return false;
    if (
      parent &&
      (overridden.has(parent) ||
        (parent.type === "TryStatement" &&
          parent.finalizer !== node &&
          overridingFinalizers.has(parent)))
    ) {
      overridden.add(node);
      return;
    }
    if (node.type === "TryStatement" && node.finalizer && finalizerMayOverride(node.finalizer)) {
      overridingFinalizers.add(node);
      return;
    }
    if (node.type !== "TryStatement" || !node.handler) return;
    const result = constantCatchResult(ctx, node.handler);
    if (result === undefined) return;
    const operations = throwingOperations(node.block);
    if (operations.length)
      found.push({
        handler: node.handler,
        operations,
        result,
        nullish: nullishResult(node.handler),
      });
  });
  return found;
}
