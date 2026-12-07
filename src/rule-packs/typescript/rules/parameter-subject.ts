import { isFunctionNode, memberName, walk, type Node, type NodeOf } from "../../../core/ast.js";
import { parameterIdentifier } from "./caller-sets.js";
import { bindingWritten, expression, type LocalEvidence } from "./local-evidence.js";
import type { FunctionNode } from "./shared.js";

type Identifier = NodeOf<"Identifier">;

/** A parameter of a function, or a field of it, that an expression reads. */
export interface ParameterSubject {
  index: number;
  name: string;
  /** The fields read from the parameter, outermost first: `input.a.b` gives `["a", "b"]`. */
  path: readonly string[];
  /** The parameter's own binding and every `const` through which the subject is read. */
  bindings: readonly Identifier[];
}

/**
 * The parameter of `fn` that `node` reads, through `as`, `!`, parentheses and `const` renames, and
 * the static fields read from it. Undefined for anything else, and for a parameter that is written.
 */
export function parameterSubject(
  node: Node,
  fn: FunctionNode,
  evidence: LocalEvidence,
): ParameterSubject | undefined {
  const path: string[] = [];
  const bindings: Identifier[] = [];
  let current = expression(node, true);
  for (;;) {
    while (current.type === "MemberExpression") {
      const name = memberName(current);
      if (name === undefined) return undefined;
      path.unshift(name);
      current = expression(current.object, true);
    }
    if (current.type !== "Identifier") return undefined;
    const target = evidence.binding(current);
    if (!target || target.kind === "ambiguous" || bindingWritten(evidence, target))
      return undefined;
    if (target.kind === "parameter") {
      const index = fn.params.findIndex(
        (parameter) => parameterIdentifier(parameter) === target.node,
      );
      if (index < 0 || target.owner !== fn || target.node.name === "this") return undefined;
      bindings.push(target.node);
      return { index, name: target.node.name, path, bindings };
    }
    if (target.kind !== "const" || !target.init || target.init.end > current.start)
      return undefined;
    bindings.push(target.node);
    current = expression(target.init, true);
  }
}

/** Whether `node` is the global `name`, not a binding the file declares. */
export function isGlobalName(
  node: Node | undefined,
  name: string,
  evidence: LocalEvidence,
): boolean {
  const value = node && expression(node, true);
  return value?.type === "Identifier" && value.name === name && !evidence.binding(value);
}

/** The value `Object.prototype.toString.call(value)` or `.apply(value, [])` names, if `call` is one. */
export function tagProbeSubject(
  call: NodeOf<"CallExpression">,
  evidence: LocalEvidence,
): Node | undefined {
  if (call.optional) return undefined;
  const callee = expression(call.callee, true);
  const method = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  if (
    callee.type !== "MemberExpression" ||
    callee.optional ||
    (method !== "call" && method !== "apply")
  )
    return undefined;
  const toString = expression(callee.object, true);
  const prototype =
    toString.type === "MemberExpression" ? expression(toString.object, true) : undefined;
  if (
    toString.type !== "MemberExpression" ||
    toString.optional ||
    memberName(toString) !== "toString" ||
    prototype?.type !== "MemberExpression" ||
    prototype.optional ||
    memberName(prototype) !== "prototype" ||
    !isGlobalName(prototype.object, "Object", evidence)
  )
    return undefined;
  const subject = call.arguments.at(0);
  if (!subject || subject.type === "SpreadElement") return undefined;
  if (call.arguments.length === 1) return subject;
  if (method !== "apply" || call.arguments.length !== 2) return undefined;
  const array = expression(call.arguments[1], true);
  return array.type === "ArrayExpression" && array.elements.length === 0 ? subject : undefined;
}

/** Whether the function or one of its lexical arrow scopes might read its implicit arguments. */
export function readsOwnArguments(fn: FunctionNode): boolean {
  if (fn.type === "ArrowFunctionExpression") return false;
  let found = false;
  walk(fn, (node, parent) => {
    if (found || (node !== fn && isFunctionNode(node) && node.type !== "ArrowFunctionExpression"))
      return false;
    if (
      node.type === "Identifier" &&
      node.name === "arguments" &&
      !(parent?.type === "MemberExpression" && parent.property === node && !parent.computed)
    )
      found = true;
  });
  return found;
}

/**
 * Follow member reads to their use: a field can escape or be written just like the whole object.
 * Source order alone cannot exclude writes in loops or in a closure called before the probe.
 */
export function isReadOnlySubject(subject: ParameterSubject, evidence: LocalEvidence): boolean {
  const renames = new Set<Node>(subject.bindings);
  return subject.bindings.every((binding) => {
    if (evidence.memberWritten(binding)) return false;
    return evidence.references(binding).every((reference) => {
      let node: Node = reference;
      let parent = evidence.parent(node);
      while (
        parent &&
        (expression(parent, true) === expression(node, true) ||
          (parent.type === "MemberExpression" &&
            parent.object === node &&
            memberName(parent) !== undefined))
      ) {
        node = parent;
        parent = evidence.parent(node);
      }
      if (parent?.type === "CallExpression") return tagProbeSubject(parent, evidence) === node;
      if (parent?.type === "VariableDeclarator")
        return parent.init === node && renames.has(parent.id);
      if (parent?.type === "UnaryExpression")
        return parent.operator === "typeof" || parent.operator === "!";
      return (
        parent?.type === "BinaryExpression" &&
        (parent.operator === "===" ||
          parent.operator === "!==" ||
          (parent.operator === "in" && parent.right === node))
      );
    });
  });
}
