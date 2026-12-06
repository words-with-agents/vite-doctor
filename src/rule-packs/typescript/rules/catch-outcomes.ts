import { TYPE_AND_PARENS, unwrapExpression, type Node, type NodeOf } from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import type { LocalEvidence } from "./local-evidence.js";
import { scriptComments } from "./shared.js";

/** Whether a comment sits inside the catch clause or trails it on its last line. */
export function hasCatchReason(ctx: RuleContext, handler: NodeOf<"CatchClause">): boolean {
  const lineEnd = ctx.file.text.indexOf("\n", handler.end);
  const limit = lineEnd === -1 ? ctx.file.text.length : lineEnd;
  return scriptComments(ctx).some(
    (comment) => comment.start >= handler.start && comment.start <= limit,
  );
}

type Safe = (node: Node) => boolean;

/**
 * Whether evaluating `block` cannot throw, from syntax alone. A property read can throw on a
 * nullish value, a call runs unknown code, and `==`, `+` and template holes coerce with
 * `valueOf`. So the proof allows only literals, function values, `!`, `typeof`, `void`, `===`,
 * logical operators and conditionals over them, and names that a declaration earlier in the same
 * function has already initialized.
 */
export function cannotThrow(
  ctx: RuleContext,
  evidence: LocalEvidence,
  block: NodeOf<"BlockStatement">,
): boolean {
  const initialized = (node: NodeOf<"Identifier">, writable: boolean): boolean => {
    if (node.name === "undefined" && !writable && !ctx.helpers.hasLocalBinding(node)) return true;
    const binding = evidence.binding(node);
    if (!binding || binding.owner !== evidence.owner(node)) return false;
    if (writable ? !["let", "var", "parameter"].includes(binding.kind) : binding.kind === "other")
      return false;
    if (binding.kind === "ambiguous") return false;
    if (binding.kind === "parameter") return true;
    return (binding.init ?? binding.node).end <= node.start;
  };

  const expression: Safe = (input) => {
    const node = unwrapExpression(input, TYPE_AND_PARENS);
    switch (node.type) {
      case "Literal":
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return true;
      case "TemplateLiteral":
        return node.expressions.length === 0;
      case "Identifier":
        return initialized(node, false);
      case "UnaryExpression":
        if (node.operator === "-") return node.argument.type === "Literal";
        return ["!", "typeof", "void"].includes(node.operator) && expression(node.argument);
      case "LogicalExpression":
        return expression(node.left) && expression(node.right);
      case "BinaryExpression":
        return (
          (node.operator === "===" || node.operator === "!==") &&
          expression(node.left) &&
          expression(node.right)
        );
      case "ConditionalExpression":
        return expression(node.test) && expression(node.consequent) && expression(node.alternate);
      case "ArrayExpression":
        return node.elements.every(
          (element) =>
            element === null || (element.type !== "SpreadElement" && expression(element)),
        );
      case "ObjectExpression":
        return node.properties.every(
          (property) =>
            property.type === "Property" &&
            !property.computed &&
            property.kind === "init" &&
            expression(property.value),
        );
      case "AssignmentExpression":
        return (
          node.operator === "=" &&
          node.left.type === "Identifier" &&
          initialized(node.left, true) &&
          expression(node.right)
        );
      default:
        return false;
    }
  };

  const statement: Safe = (node) => {
    switch (node.type) {
      case "EmptyStatement":
      case "BreakStatement":
      case "ContinueStatement":
      case "FunctionDeclaration":
      case "TSTypeAliasDeclaration":
      case "TSInterfaceDeclaration":
        return true;
      case "BlockStatement":
        return node.body.every(statement);
      case "ExpressionStatement":
        return expression(node.expression);
      case "ReturnStatement":
        return !node.argument || expression(node.argument);
      case "IfStatement":
        return (
          expression(node.test) &&
          statement(node.consequent) &&
          (!node.alternate || statement(node.alternate))
        );
      case "VariableDeclaration":
        return (
          node.kind !== "using" &&
          node.kind !== "await using" &&
          node.declarations.every(
            (declaration) =>
              declaration.id.type === "Identifier" &&
              (!declaration.init || expression(declaration.init)),
          )
        );
      default:
        return false;
    }
  };

  return statement(block);
}
