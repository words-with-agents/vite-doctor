import type { AccessorProperty, MethodDefinition, PropertyDefinition } from "oxc-parser";
import { ruleReporter, createRule } from "../../../core/index.js";
import { nitroDiagnosticRegistry } from "../diagnostics.js";
import { parentOf, type Node } from "../../../core/ast.js";

export { createRule };
export {
  nearestFunctionOrProgram,
  sourceForNode,
  walkScriptLocal,
} from "../../../core/rule-authoring.js";
export { isNitroRouteFile, isNitroServerFile } from "../../../core/internal/server-files.js";

export const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "navigator",
  "location",
  "ResizeObserver",
  "IntersectionObserver",
]);

export const report = ruleReporter(nitroDiagnosticRegistry);

/** Class members whose key names a member, not a value: abstract accessors are left out. */
function isClassMember(
  node: Node | null | undefined,
): node is PropertyDefinition | MethodDefinition | AccessorProperty {
  switch (node?.type) {
    case "PropertyDefinition":
    case "MethodDefinition":
    case "AccessorProperty":
    case "TSAbstractPropertyDefinition":
    case "TSAbstractMethodDefinition":
      return true;
    default:
      return false;
  }
}

export function isObjectPropertyKey(node: Node) {
  const parent = node.parent ?? parentOf(node);
  if (
    parent?.type === "Property" &&
    (parent.key === node || parent.value === node) &&
    !parent.computed
  ) {
    const container = parent.parent ?? parentOf(parent);
    if (parent.shorthand && container?.type === "ObjectPattern") return true;
    return parent.key === node && !parent.shorthand;
  }
  return (
    (isClassMember(parent) && parent.key === node && !parent.computed) ||
    (parent?.type === "MemberExpression" && parent.property === node && !parent.computed)
  );
}
