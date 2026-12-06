import { memberName, type Node } from "../../../core/ast.js";
import { parameterIdentifier } from "./caller-sets.js";
import { bindingWritten, expression, type LocalEvidence } from "./local-evidence.js";
import type { FunctionNode } from "./shared.js";

/** A parameter of a function, or a field of it, that an expression reads. */
export interface ParameterSubject {
  index: number;
  name: string;
  /** The fields read from the parameter, outermost first: `input.a.b` gives `["a", "b"]`. */
  path: readonly string[];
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
      return { index, name: target.node.name, path };
    }
    if (target.kind !== "const" || !target.init || target.init.end > current.start)
      return undefined;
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
