import { memberName, type Node, type NodeOf } from "../../../core/ast.js";
import { parameterIdentifier } from "./caller-sets.js";
import { expression, type LocalEvidence } from "./local-evidence.js";
import type { FunctionNode } from "./shared.js";

type Identifier = NodeOf<"Identifier">;

/** A parameter of a function, or a field of it, that an expression reads. */
export interface ParameterSubject {
  index: number;
  name: string;
  /** The fields read from the parameter, outermost first: `input.a.b` gives `["a", "b"]`. */
  path: readonly string[];
  /** The parameter's own binding and every `const` that only renames it, for `isUntouchedBefore`. */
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
    if (!target || target.kind === "ambiguous" || target.written) return undefined;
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
  const callee = expression(call.callee, true);
  const method = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  if (callee.type !== "MemberExpression" || (method !== "call" && method !== "apply"))
    return undefined;
  const toString = expression(callee.object, true);
  const prototype =
    toString.type === "MemberExpression" ? expression(toString.object, true) : undefined;
  if (
    toString.type !== "MemberExpression" ||
    memberName(toString) !== "toString" ||
    prototype?.type !== "MemberExpression" ||
    memberName(prototype) !== "prototype" ||
    !isGlobalName(prototype.object, "Object", evidence)
  )
    return undefined;
  const subject = call.arguments.at(0);
  return subject && subject.type !== "SpreadElement" ? subject : undefined;
}

const COMPARISONS = new Set(["===", "!==", "==", "!=", "in"]);

/**
 * Whether nothing before `before` can have changed the fields of the object a subject reads:
 * every earlier use of the parameter or its renames only reads a field, renames it, compares it,
 * or takes its `typeof`. A call that receives the object could add a field of another kind.
 */
export function isUntouchedBefore(
  subject: ParameterSubject,
  before: number,
  evidence: LocalEvidence,
): boolean {
  const renames = new Set<Node>(subject.bindings);
  return subject.bindings.every((binding) => {
    if (evidence.memberWritten(binding)) return false;
    return evidence.references(binding).every((reference) => {
      if (reference.start >= before) return true;
      let node: Node = reference;
      let parent = evidence.parent(node);
      while (
        parent &&
        (parent.type === "ParenthesizedExpression" ||
          parent.type === "TSAsExpression" ||
          parent.type === "TSNonNullExpression" ||
          parent.type === "TSSatisfiesExpression" ||
          parent.type === "ChainExpression")
      ) {
        node = parent;
        parent = evidence.parent(node);
      }
      if (parent?.type === "CallExpression") return tagProbeSubject(parent, evidence) === node;
      if (parent?.type === "MemberExpression") return parent.object === node;
      if (parent?.type === "VariableDeclarator")
        return parent.init === node && renames.has(parent.id);
      if (parent?.type === "UnaryExpression")
        return parent.operator === "typeof" || parent.operator === "!";
      return parent?.type === "BinaryExpression" && COMPARISONS.has(parent.operator);
    });
  });
}
