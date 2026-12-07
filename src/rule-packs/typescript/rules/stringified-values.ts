import {
  isFunctionNode,
  memberName,
  TYPE_PARENS_CHAIN_AWAIT,
  unwrapExpression,
  walk,
  type Node,
} from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import { deserializerObjectName, memberPropertyName } from "./json-globals.js";
import { expression, type LocalEvidence } from "./local-evidence.js";

const COLLECTIONS = new Set(["Map", "Set"]);
const READS = new Set(["get", "has", "delete", "clear", "keys"]);
type Proofs = Map<Node, "active" | "proven">;

/** Whether `value` is a string this module built with `JSON.stringify`, so parsing it reads back data the program wrote. */
export function isStringifiedValue(
  ctx: RuleContext,
  evidence: LocalEvidence,
  value: Node | null | undefined,
): boolean {
  return proveStringified(ctx, evidence, value, new Map());
}

function proveStringified(
  ctx: RuleContext,
  evidence: LocalEvidence,
  value: Node | null | undefined,
  proofs: Proofs,
): boolean {
  const node = unwrapExpression(value, TYPE_PARENS_CHAIN_AWAIT);
  if (!node) return false;
  const known = proofs.get(node);
  if (known) return known === "proven";
  proofs.set(node, "active");
  const proven = checkStringified(ctx, evidence, node, proofs);
  if (proven) proofs.set(node, "proven");
  else proofs.delete(node);
  return proven;
}

function checkStringified(
  ctx: RuleContext,
  evidence: LocalEvidence,
  node: Node,
  proofs: Proofs,
): boolean {
  if (node.type === "CallExpression") {
    return isStringifyCall(ctx, node) || returnsStringified(ctx, evidence, node, proofs);
  }
  const target = evidence.binding(node);
  if (!target || target.written || target.kind !== "const") return false;
  if (target.init) return proveStringified(ctx, evidence, target.init, proofs);
  const loop = evidence.parent(
    evidence.parent(evidence.parent(target.node) ?? target.node) ?? target.node,
  );
  return (
    loop?.type === "ForOfStatement" &&
    iteratesStringifiedKeys(
      ctx,
      evidence,
      unwrapExpression(loop.right, TYPE_PARENS_CHAIN_AWAIT),
      proofs,
    )
  );
}

function isStringifyCall(ctx: RuleContext, node: Node): boolean {
  return (
    node.type === "CallExpression" &&
    node.callee.type === "MemberExpression" &&
    deserializerObjectName(ctx, node.callee.object) === "JSON" &&
    memberPropertyName(node.callee) === "stringify"
  );
}

function returnsStringified(
  ctx: RuleContext,
  evidence: LocalEvidence,
  call: Node,
  proofs: Proofs,
): boolean {
  if (call.type !== "CallExpression") return false;
  const target = evidence.binding(call.callee);
  if (!target || target.written || evidence.bindingWrites(target).length) return false;
  const declared = evidence.parent(target.node);
  const serializer =
    declared?.type === "FunctionDeclaration" && declared.id === target.node
      ? declared
      : declared?.type === "VariableDeclarator" && declared.id === target.node
        ? expression(target.init)
        : null;
  if (!isFunctionNode(serializer) || serializer.async || serializer.generator || !serializer.body)
    return false;
  if (serializer.body.type !== "BlockStatement")
    return proveStringified(ctx, evidence, serializer.body, proofs);
  const returned: (Node | null)[] = [];
  walk(serializer.body, (child) => {
    if (isFunctionNode(child)) return false;
    if (child.type === "ReturnStatement") returned.push(child.argument);
  });
  return (
    returned.length > 0 && returned.every((item) => proveStringified(ctx, evidence, item, proofs))
  );
}

/** `for (const key of map.keys())` or `of set`, where every key put into that collection is stringified. */
function iteratesStringifiedKeys(
  ctx: RuleContext,
  evidence: LocalEvidence,
  iterated: Node,
  proofs: Proofs,
): boolean {
  let collection: Node = iterated;
  if (
    iterated.type === "CallExpression" &&
    iterated.callee.type === "MemberExpression" &&
    memberName(iterated.callee) === "keys" &&
    !iterated.arguments.length
  )
    collection = iterated.callee.object;
  const target = evidence.binding(collection);
  const created = expression(target?.init, true);
  if (
    !target ||
    target.kind !== "const" ||
    target.written ||
    evidence.memberWritten(collection) ||
    isExported(evidence, target.node) ||
    created?.type !== "NewExpression" ||
    created.callee.type !== "Identifier" ||
    !COLLECTIONS.has(created.callee.name) ||
    ctx.helpers.hasLocalBinding(created.callee)
  )
    return false;
  const isMap = created.callee.name === "Map";
  if (isMap !== (iterated !== collection)) return false;
  if (
    created.arguments.length &&
    !seedKeysStringified(ctx, evidence, created.arguments[0], isMap, proofs)
  )
    return false;
  return evidence.references(target.node).every((reference) => {
    const access = evidence.parent(reference);
    if (access?.type === "ForOfStatement" && access.right === reference) return !isMap;
    if (access?.type !== "MemberExpression" || access.object !== reference) return false;
    const method = memberName(access);
    const call = evidence.parent(access);
    if (call?.type !== "CallExpression" || call.callee !== access) return false;
    if (method && READS.has(method)) return true;
    return (
      method === (isMap ? "set" : "add") &&
      evidence.parent(call)?.type === "ExpressionStatement" &&
      proveStringified(ctx, evidence, call.arguments[0], proofs)
    );
  });
}

/** `new Map(rows.map((row) => [JSON.stringify(row.k), row.h]))`: every seeded key is stringified. */
function seedKeysStringified(
  ctx: RuleContext,
  evidence: LocalEvidence,
  seed: Node,
  isMap: boolean,
  proofs: Proofs,
): boolean {
  const call = unwrapExpression(seed, TYPE_PARENS_CHAIN_AWAIT);
  if (call.type !== "CallExpression" || call.callee.type !== "MemberExpression") return false;
  if (memberName(call.callee) !== "map" || !evidence.isArray(call.callee.object)) return false;
  const mapper = expression(call.arguments.at(0), true);
  if (mapper?.type !== "ArrowFunctionExpression" || mapper.body.type === "BlockStatement")
    return false;
  const entry = unwrapExpression(mapper.body, TYPE_PARENS_CHAIN_AWAIT);
  const key = isMap ? (entry.type === "ArrayExpression" ? entry.elements[0] : null) : entry;
  return proveStringified(ctx, evidence, key, proofs);
}

function isExported(evidence: LocalEvidence, identifier: Node): boolean {
  const declarator = evidence.parent(identifier);
  const declaration = declarator && evidence.parent(declarator);
  const exported = declaration && evidence.parent(declaration);
  return exported?.type === "ExportNamedDeclaration";
}
