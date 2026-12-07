import {
  memberName,
  TYPE_PARENS_CHAIN_AWAIT,
  unwrapExpression,
  type Node,
} from "../../../core/ast.js";
import { expression, type Binding, type LocalEvidence } from "./local-evidence.js";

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
      checksQuote(evidence, parent.test, target)
    )
      return true;
    if (
      parent.type === "LogicalExpression" &&
      parent.operator === "&&" &&
      parent.right === child &&
      checksQuote(evidence, parent.left, target)
    )
      return true;
    if (
      parent.type === "ConditionalExpression" &&
      parent.consequent === child &&
      checksQuote(evidence, parent.test, target)
    )
      return true;
  }
  return false;
}

/** `x[0] === '"'`, `x.startsWith('"')`, or a const `q = x[0]` compared the same way, as a conjunct of `test`. */
function checksQuote(evidence: LocalEvidence, test: Node, target: Binding): boolean {
  const node = unwrapExpression(test, TYPE_PARENS_CHAIN_AWAIT);
  if (node.type === "LogicalExpression" && node.operator === "&&")
    return checksQuote(evidence, node.left, target) || checksQuote(evidence, node.right, target);
  if (node.type === "CallExpression")
    return (
      node.arguments.length === 1 &&
      isDoubleQuote(node.arguments[0]) &&
      memberName(node.callee) === "startsWith" &&
      node.callee.type === "MemberExpression" &&
      evidence.binding(node.callee.object) === target
    );
  if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "=="))
    return false;
  const [value, quote] = isDoubleQuote(node.right)
    ? [node.left, node.right]
    : [node.right, node.left];
  return isDoubleQuote(quote) && isFirstCharacterOf(evidence, value, target);
}

function isFirstCharacterOf(evidence: LocalEvidence, value: Node, target: Binding): boolean {
  let node = expression(value);
  const seen = new Set<Binding>();
  while (node.type === "Identifier") {
    const alias = evidence.binding(node);
    if (alias?.kind !== "const" || alias.written || !alias.init || seen.has(alias)) return false;
    seen.add(alias);
    node = expression(alias.init);
  }
  if (node.type === "MemberExpression")
    return node.computed && isZero(node.property) && evidence.binding(node.object) === target;
  return (
    node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    FIRST_CHARACTER.has(memberName(node.callee) ?? "") &&
    evidence.binding(node.callee.object) === target &&
    isZero(node.arguments[0])
  );
}

function isDoubleQuote(node: Node | undefined) {
  return node?.type === "Literal" && node.value === '"';
}

function isZero(node: Node | undefined) {
  return node?.type === "Literal" && node.value === 0;
}
