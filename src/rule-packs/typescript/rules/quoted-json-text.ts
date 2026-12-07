import {
  memberName,
  TYPE_PARENS_CHAIN_AWAIT,
  unwrapExpression,
  type Node,
} from "../../../core/ast.js";
import { expression, type LocalEvidence } from "./local-evidence.js";

const FIRST_CHARACTER = new Set(["charAt", "at"]);

/**
 * Whether JSON text starts with a double quote, which parses to a string or throws: a literal or
 * template that opens with `"`, or a const checked against `"` by the branch that parses it.
 */
export function startsWithDoubleQuote(evidence: LocalEvidence, text: Node | null | undefined) {
  const node = unwrapExpression(text, TYPE_PARENS_CHAIN_AWAIT);
  if (node?.type === "Literal") return typeof node.value === "string" && node.value.startsWith('"');
  if (node?.type === "TemplateLiteral")
    return node.quasis[0]?.value.cooked?.startsWith('"') ?? false;
  const target = evidence.binding(node);
  if (!target || target.kind !== "const" || target.written || !node) return false;
  for (
    let child: Node = node, parent = evidence.parent(child);
    parent;
    child = parent, parent = evidence.parent(child)
  ) {
    if (
      parent.type === "IfStatement" &&
      parent.consequent === child &&
      checksQuote(evidence, parent.test, target.node.name)
    )
      return true;
    if (
      parent.type === "LogicalExpression" &&
      parent.operator === "&&" &&
      parent.right === child &&
      checksQuote(evidence, parent.left, target.node.name)
    )
      return true;
    if (
      parent.type === "ConditionalExpression" &&
      parent.consequent === child &&
      checksQuote(evidence, parent.test, target.node.name)
    )
      return true;
  }
  return false;
}

/** `x[0] === '"'`, `x.startsWith('"')`, or a const `q = x[0]` compared the same way, as a conjunct of `test`. */
function checksQuote(evidence: LocalEvidence, test: Node, name: string): boolean {
  const node = unwrapExpression(test, TYPE_PARENS_CHAIN_AWAIT);
  if (node.type === "LogicalExpression" && node.operator === "&&")
    return checksQuote(evidence, node.left, name) || checksQuote(evidence, node.right, name);
  if (node.type === "CallExpression")
    return (
      node.arguments.length === 1 &&
      isDoubleQuote(node.arguments[0]) &&
      memberName(node.callee) === "startsWith" &&
      node.callee.type === "MemberExpression" &&
      isIdentifier(node.callee.object, name)
    );
  if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "=="))
    return false;
  const [value, quote] = isDoubleQuote(node.right)
    ? [node.left, node.right]
    : [node.right, node.left];
  return isDoubleQuote(quote) && isFirstCharacterOf(evidence, value, name);
}

function isFirstCharacterOf(evidence: LocalEvidence, value: Node, name: string): boolean {
  const node = expression(value);
  if (node.type === "Identifier") {
    const alias = evidence.binding(node);
    return (
      alias?.kind === "const" &&
      !alias.written &&
      !!alias.init &&
      isFirstCharacterOf(evidence, alias.init, name)
    );
  }
  if (node.type === "MemberExpression")
    return isIdentifier(node.object, name) && isZero(node.property) && node.computed;
  return (
    node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    FIRST_CHARACTER.has(memberName(node.callee) ?? "") &&
    isIdentifier(node.callee.object, name) &&
    isZero(node.arguments[0])
  );
}

function isIdentifier(node: Node, name: string) {
  const value = expression(node);
  return value.type === "Identifier" && value.name === name;
}

function isDoubleQuote(node: Node | undefined) {
  return node?.type === "Literal" && node.value === '"';
}

function isZero(node: Node | undefined) {
  return node?.type === "Literal" && node.value === 0;
}
