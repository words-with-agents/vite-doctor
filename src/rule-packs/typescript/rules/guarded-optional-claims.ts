import type { TSType } from "oxc-parser";
import {
  CHAIN,
  isFunctionNode,
  memberName,
  PARENS,
  propertyName,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import type { LocalEvidence } from "./local-evidence.js";

type Member = NodeOf<"MemberExpression">;
type Primitive = "string" | "number" | "boolean";
const PROBE_WRAPPERS = new Set([...PARENS, ...CHAIN]);

export function isGuardedOptionalClaim(
  evidence: LocalEvidence,
  claim: TSType,
  assertion: Node,
): boolean {
  const fields = optionalFields(evidence, claim);
  if (!fields) return false;
  const [value, holder] = outerProbe(evidence, assertion);
  if (
    holder?.type !== "VariableDeclarator" ||
    holder.id.type !== "Identifier" ||
    holder.init !== value
  )
    return false;
  const declaration = evidence.parent(holder);
  if (
    declaration?.type !== "VariableDeclaration" ||
    (declaration.kind !== "const" && declaration.kind !== "let") ||
    evidence.parent(declaration)?.type === "ExportNamedDeclaration"
  )
    return false;
  const target = evidence.binding(holder.id);
  if (!target || target.written || evidence.memberWritten(holder.id)) return false;

  const references = new Set<Node>(evidence.references(holder.id));
  const reads = new Map<Member, string>();
  for (const reference of references) {
    if (reference.start < holder.end) return false;
    const [receiver, parent] = outerProbe(evidence, reference);
    if (parent?.type === "MemberExpression" && parent.object === receiver) {
      const field = memberName(parent);
      if (field === undefined || !fields.has(field)) return false;
      reads.set(parent, field);
    } else if (!isReceiverProbe(evidence, receiver, parent)) {
      return false;
    }
  }

  function proves(condition: Node, truthy: boolean, field: string | undefined): boolean {
    const test = unwrapExpression(condition, PARENS);
    if (test.type === "UnaryExpression" && test.operator === "!")
      return proves(test.argument, !truthy, field);
    if (test.type === "LogicalExpression" && test.operator === (truthy ? "&&" : "||"))
      return proves(test.left, truthy, field) || proves(test.right, truthy, field);
    if (field === undefined) {
      if (truthy && references.has(test)) return true;
      if (nullComparison(test, (node) => references.has(node)) === truthy) return true;
    }
    if (test.type !== "BinaryExpression" || test.operator !== (truthy ? "===" : "!=="))
      return false;
    return matches(test.left, test.right, field) || matches(test.right, test.left, field);
  }

  function matches(operand: Node, literal: Node, field: string | undefined): boolean {
    const expression = unwrapExpression(operand, PROBE_WRAPPERS);
    const typeOf = expression.type === "UnaryExpression" && expression.operator === "typeof";
    const read = typeOf ? unwrapExpression(expression.argument, PROBE_WRAPPERS) : expression;
    const name = read.type === "MemberExpression" ? reads.get(read) : undefined;
    const expected = name === undefined ? undefined : fields?.get(name);
    if (!expected || (field !== undefined && name !== field)) return false;
    const actual = primitiveLiteral(literal);
    return typeOf ? actual?.value === expected : actual?.kind === expected;
  }

  return (
    reads.size > 0 &&
    [...reads].every(([read, field]) => {
      const guarded = (name?: string) =>
        hasGuard(evidence, read, (test, truthy) => proves(test, truthy, name));
      if (!read.optional && !guarded()) return false;
      const [value, parent] = outerProbe(evidence, read);
      return (
        (parent?.type === "UnaryExpression" && parent.operator === "typeof") ||
        strictLiteralProbe(value, parent) ||
        guarded(field)
      );
    })
  );
}

function optionalFields(evidence: LocalEvidence, claim: TSType) {
  const members = claim.type === "TSUnionType" ? claim.types : [claim];
  const objects = members.filter(
    (member) => member.type !== "TSNullKeyword" && member.type !== "TSUndefinedKeyword",
  );
  if (objects.length !== 1) return undefined;
  const [object] = objects;
  const partial = object.type === "TSTypeReference" && evidence.globalType(object, "Partial");
  const target = partial ? object.typeArguments?.params[0] : object;
  if (target?.type !== "TSTypeLiteral" || !target.members.length) return undefined;
  const fields = new Map<string, Primitive | undefined>();
  for (const member of target.members) {
    if (member.type !== "TSPropertySignature" || (!partial && !member.optional)) return undefined;
    const name = propertyName(member);
    if (name === undefined || fields.has(name)) return undefined;
    const type = member.typeAnnotation?.typeAnnotation.type;
    fields.set(
      name,
      type === "TSStringKeyword"
        ? "string"
        : type === "TSNumberKeyword"
          ? "number"
          : type === "TSBooleanKeyword"
            ? "boolean"
            : undefined,
    );
  }
  return fields;
}

function outerProbe(evidence: LocalEvidence, node: Node): [Node, Node | undefined] {
  let parent = evidence.parent(node);
  while (parent?.type === "ParenthesizedExpression" || parent?.type === "ChainExpression")
    [node, parent] = [parent, evidence.parent(parent)];
  return [node, parent];
}

function primitiveLiteral(node: Node) {
  const literal = unwrapExpression(node, PARENS);
  if (literal.type !== "Literal") return undefined;
  const kind = typeof literal.value;
  if (kind === "string" || kind === "number" || kind === "boolean")
    return { kind, value: literal.value };
  return undefined;
}

function strictLiteralProbe(value: Node, parent: Node | undefined): boolean {
  if (parent?.type !== "BinaryExpression" || !["===", "!=="].includes(parent.operator))
    return false;
  return !!primitiveLiteral(parent.left === value ? parent.right : parent.left);
}

function nullComparison(test: Node, receiver: (node: Node) => boolean): boolean | undefined {
  if (test.type !== "BinaryExpression" || (test.operator !== "==" && test.operator !== "!="))
    return undefined;
  const left = unwrapExpression(test.left, PARENS);
  const right = unwrapExpression(test.right, PARENS);
  if (
    (left.type === "Literal" && left.value === null && receiver(right)) ||
    (right.type === "Literal" && right.value === null && receiver(left))
  )
    return test.operator === "!=";
  return undefined;
}

function isReceiverProbe(evidence: LocalEvidence, value: Node, parent: Node | undefined): boolean {
  if (!parent) return false;
  return (
    (parent.type === "UnaryExpression" && ["!", "typeof"].includes(parent.operator)) ||
    ((parent.type === "IfStatement" || parent.type === "ConditionalExpression") &&
      parent.test === value) ||
    (parent.type === "LogicalExpression" &&
      parent.operator === "&&" &&
      parent.left === value &&
      discardsFalsyResult(evidence, parent)) ||
    nullComparison(parent, (node) => node === unwrapExpression(value, PARENS)) !== undefined
  );
}

function discardsFalsyResult(evidence: LocalEvidence, expression: Node): boolean {
  for (;;) {
    const [value, parent] = outerProbe(evidence, expression);
    if (!parent) return false;
    switch (parent.type) {
      case "UnaryExpression":
        return parent.operator === "!" || parent.operator === "void";
      case "ExpressionStatement":
        return true;
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
        return parent.test === value;
      case "ForStatement":
        return parent.test === value || parent.init === value || parent.update === value;
      case "ConditionalExpression":
        if (parent.test === value) return true;
        break;
      case "LogicalExpression":
        if (parent.operator === "||" && parent.left === value) return true;
        break;
      case "SequenceExpression":
        if (parent.expressions.at(-1) !== value) return true;
        break;
      default:
        return false;
    }
    expression = parent;
  }
}

function hasGuard(
  evidence: LocalEvidence,
  use: Node,
  proves: (test: Node, truthy: boolean) => boolean,
): boolean {
  for (let child = use, parent = evidence.parent(child); parent;) {
    if (isFunctionNode(parent) || parent.type === "PropertyDefinition") return false;
    if (
      (parent.type === "IfStatement" || parent.type === "ConditionalExpression") &&
      (parent.consequent === child || parent.alternate === child) &&
      proves(parent.test, parent.consequent === child)
    )
      return true;
    if (
      parent.type === "LogicalExpression" &&
      parent.right === child &&
      (parent.operator === "&&" || parent.operator === "||") &&
      proves(parent.left, parent.operator === "&&")
    )
      return true;
    if (parent.type === "BlockStatement" || parent.type === "Program") {
      for (const statement of parent.body) {
        if (statement === child) break;
        if (statement.type !== "IfStatement") continue;
        if (exits(statement.consequent) && proves(statement.test, false)) return true;
        if (exits(statement.alternate) && proves(statement.test, true)) return true;
      }
    }
    child = parent;
    parent = evidence.parent(child);
  }
  return false;
}

function exits(node: Node | null | undefined): boolean {
  if (node?.type === "BlockStatement") return exits(node.body.at(-1));
  return node?.type === "ReturnStatement" || node?.type === "ThrowStatement";
}
