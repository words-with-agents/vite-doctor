import type { TSType } from "oxc-parser";
import { memberName, type Node, type NodeOf } from "../../../core/ast.js";
import type { LocalEvidence } from "./local-evidence.js";

type Member = NodeOf<"MemberExpression">;
type Probe = { field: string; node: Node };

/**
 * Whether an assertion to an all-optional or `Partial<...>` type is only read through guards: the
 * value goes into a variable, and every field read is compared, probed with `typeof`,
 * `Array.isArray`, `Object.hasOwn` or `in`, or sits behind such a probe. The claim then states
 * nothing the code relies on.
 */
export function isGuardedOptionalClaim(
  evidence: LocalEvidence,
  claim: TSType,
  assertion: Node,
): boolean {
  if (!isAllOptional(claim)) return false;
  let holder = evidence.parent(assertion);
  while (holder?.type === "ParenthesizedExpression") holder = evidence.parent(holder);
  if (holder?.type !== "VariableDeclarator" || holder.id.type !== "Identifier") return false;
  const target = evidence.binding(holder.id);
  if (!target || target.written || evidence.memberWritten(holder.id)) return false;
  const references = evidence.references(holder.id);
  if (!references.length) return false;

  const probes: Probe[] = [];
  const reads: { field: string; node: Member }[] = [];
  for (const reference of references) {
    const parent = evidence.parent(reference);
    if (parent?.type === "MemberExpression" && parent.object === reference) {
      const field = memberName(parent);
      if (field === undefined) return false;
      reads.push({ field, node: parent });
      continue;
    }
    const probe = membershipProbe(evidence, reference);
    if (!probe) return false;
    probes.push(probe);
  }
  for (const { field, node } of reads) {
    const probe = valueProbe(evidence, node);
    if (probe) probes.push({ field, node: probe });
  }
  return reads.every(({ field, node }) => isGuardedRead(evidence, probes, field, node));
}

function isAllOptional(claim: TSType): boolean {
  const members = claim.type === "TSUnionType" ? claim.types : [claim];
  const objects = members.filter(
    (member) => member.type !== "TSNullKeyword" && member.type !== "TSUndefinedKeyword",
  );
  const [object] = objects;
  if (objects.length !== 1) return false;
  if (object.type === "TSTypeReference")
    return object.typeName.type === "Identifier" && object.typeName.name === "Partial";
  return (
    object.type === "TSTypeLiteral" &&
    object.members.length > 0 &&
    object.members.every((member) => member.type === "TSPropertySignature" && member.optional)
  );
}

/** `"field" in value` and `Object.hasOwn(value, "field")`. */
function membershipProbe(evidence: LocalEvidence, reference: Node): Probe | undefined {
  const parent = evidence.parent(reference);
  if (
    parent?.type === "BinaryExpression" &&
    parent.operator === "in" &&
    parent.right === reference &&
    parent.left.type === "Literal" &&
    typeof parent.left.value === "string"
  )
    return { field: parent.left.value, node: parent };
  if (
    parent?.type === "CallExpression" &&
    parent.arguments[0] === reference &&
    parent.callee.type === "MemberExpression" &&
    parent.callee.object.type === "Identifier" &&
    parent.callee.object.name === "Object" &&
    memberName(parent.callee) === "hasOwn" &&
    parent.arguments[1]?.type === "Literal" &&
    typeof parent.arguments[1].value === "string"
  )
    return { field: parent.arguments[1].value, node: parent };
  return undefined;
}

/** The `typeof value.field` or `Array.isArray(value.field)` that contains this read, if any. */
function valueProbe(evidence: LocalEvidence, read: Member): Node | undefined {
  let node: Node = read;
  let parent = evidence.parent(node);
  while (parent?.type === "ChainExpression") [node, parent] = [parent, evidence.parent(parent)];
  if (parent?.type === "UnaryExpression" && parent.operator === "typeof") return parent;
  if (
    parent?.type === "CallExpression" &&
    parent.arguments[0] === node &&
    parent.callee.type === "MemberExpression" &&
    parent.callee.object.type === "Identifier" &&
    parent.callee.object.name === "Array" &&
    memberName(parent.callee) === "isArray"
  )
    return parent;
  return undefined;
}

function isGuardedRead(
  evidence: LocalEvidence,
  probes: readonly Probe[],
  field: string,
  read: Member,
): boolean {
  if (probes.some((probe) => probe.field === field && contains(probe.node, read))) return true;
  let node: Node = read;
  let parent = evidence.parent(node);
  while (parent?.type === "ChainExpression") [node, parent] = [parent, evidence.parent(parent)];
  if (parent?.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(parent.operator))
    return true;
  const guards = probes.filter((probe) => probe.field === field && probe.node.end <= read.start);
  if (!guards.length) return false;
  const guarding = (test: Node) => guards.some((guard) => contains(test, guard.node));
  for (
    let child: Node = read, up = evidence.parent(child);
    up;
    child = up, up = evidence.parent(up)
  ) {
    if (up.type === "IfStatement" && guarding(up.test) && up.consequent === child) return true;
    if (up.type === "ConditionalExpression" && guarding(up.test) && up.consequent === child)
      return true;
    if (
      up.type === "LogicalExpression" &&
      up.right === child &&
      guarding(up.left) &&
      (up.operator === "&&" || up.operator === "||")
    )
      return true;
    if (up.type === "BlockStatement" || up.type === "Program") {
      const earlier = up.body.some(
        (statement) =>
          statement.end <= read.start &&
          statement.type === "IfStatement" &&
          guarding(statement.test) &&
          exits(statement.consequent),
      );
      if (earlier) return true;
    }
  }
  return false;
}

function exits(statement: Node): boolean {
  const last = statement.type === "BlockStatement" ? statement.body.at(-1) : statement;
  return (
    last?.type === "ReturnStatement" ||
    last?.type === "ThrowStatement" ||
    last?.type === "ContinueStatement" ||
    last?.type === "BreakStatement"
  );
}

function contains(outer: Node, inner: Node): boolean {
  return outer.start <= inner.start && inner.end <= outer.end;
}
