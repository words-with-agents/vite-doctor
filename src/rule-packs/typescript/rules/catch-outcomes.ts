import {
  isFunctionNode,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import type { LocalEvidence } from "./local-evidence.js";
import { scriptComments } from "./shared.js";

/** Whether a comment sits inside the catch clause or trails it on its last line. */
export function hasCatchReason(ctx: RuleContext, handler: NodeOf<"CatchClause">): boolean {
  const { text } = ctx.file;
  const trailingWhitespace = /[^\S\r\n\u2028\u2029]*/y;
  trailingWhitespace.lastIndex = handler.end;
  trailingWhitespace.test(text);
  const trailingStart = trailingWhitespace.lastIndex;
  return scriptComments(ctx).some(
    (comment) =>
      (comment.start >= handler.start && comment.end <= handler.end) ||
      comment.start === trailingStart,
  );
}

type Safe = (node: Node) => boolean;

function declarationRunsBefore(
  evidence: LocalEvidence,
  identifier: NodeOf<"Identifier">,
  reference: NodeOf<"Identifier">,
): boolean {
  const declarator = evidence.parent(identifier);
  if (declarator?.type !== "VariableDeclarator" || declarator.id !== identifier) return false;
  const declaration = evidence.parent(declarator);
  if (declaration?.type !== "VariableDeclaration" || declaration.declare) return false;
  const wrapper = evidence.parent(declaration);
  const statement = wrapper?.type === "ExportNamedDeclaration" ? wrapper : declaration;
  const container = evidence.parent(statement);
  const siblings =
    container?.type === "SwitchCase"
      ? container.consequent
      : container?.type === "BlockStatement" ||
          container?.type === "Program" ||
          container?.type === "StaticBlock" ||
          container?.type === "TSModuleBlock"
        ? container.body
        : undefined;
  if (!siblings || declaration.end > reference.start) return false;

  for (let child: Node = reference, parent = evidence.parent(child); parent;) {
    if (parent === container) return siblings.some((sibling) => sibling === child);
    child = parent;
    parent = evidence.parent(child);
  }
  return false;
}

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
  for (let ancestor = evidence.parent(block); ancestor; ancestor = evidence.parent(ancestor)) {
    if (ancestor.type === "WithStatement") return false;
  }

  const owner = evidence.owner(block);
  const asyncGenerator = isFunctionNode(owner) && owner.async && owner.generator;
  const inFunctionBody =
    isFunctionNode(owner) &&
    owner.body !== null &&
    owner.body.start <= block.start &&
    block.end <= owner.body.end;
  const initialized = (node: NodeOf<"Identifier">, writable: boolean): boolean => {
    if (node.name === "undefined" && !writable && !ctx.helpers.hasLocalBinding(node)) return true;
    const binding = evidence.binding(node);
    if (!binding || binding.owner !== evidence.owner(node)) return false;
    if (binding.kind === "parameter") return inFunctionBody;
    if (binding.kind !== "let" && binding.kind !== "var" && (writable || binding.kind !== "const"))
      return false;
    return declarationRunsBefore(evidence, binding.node, node);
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
      case "UnaryExpression": {
        if (node.operator === "-")
          return node.argument.type === "Literal" && !("regex" in node.argument);
        return ["!", "typeof", "void"].includes(node.operator) && expression(node.argument);
      }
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
      case "ReturnStatement": {
        if (!node.argument) return true;
        if (!asyncGenerator) return expression(node.argument);
        const value = unwrapExpression(node.argument, TYPE_AND_PARENS);
        return (
          (value.type === "Literal" && !("regex" in value)) ||
          (value.type === "TemplateLiteral" && value.expressions.length === 0)
        );
      }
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
