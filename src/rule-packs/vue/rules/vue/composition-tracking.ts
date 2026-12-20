import {
  coercedPropertyKey,
  moduleExportName,
  scopeNode,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import type { ScopeVariable } from "../../../../core/internal/script-scope.js";
import type { IndexedScript } from "./vue-api.js";

const COMPOSITION_SOURCES = new Set([
  "vue",
  "@vue/composition-api",
  "@nuxtjs/composition-api",
  "#imports",
]);

type Scope = IndexedScript["scopeManager"]["scopes"][number];

export interface TrackedCall {
  call: NodeOf<"CallExpression">;
  /** The Vue API name the call's callee resolves to, even when imported under another local name. */
  name: string;
}

/** The static name of an object property or member access, such as `a` for `{ a: 1 }` and `x["a"]`. */
export function staticName(node: Node): string | undefined {
  if (node.type === "Property") return coercedPropertyKey(node.key, node.computed);
  if (node.type === "MemberExpression") return coercedPropertyKey(node.property, node.computed);
  return undefined;
}

/** The variable `identifier` refers to, found from the innermost scope that holds it. */
export function findVariable(
  script: IndexedScript,
  identifier: NodeOf<"Identifier">,
): ScopeVariable | undefined {
  let scope: Scope | null = script.scopeManager.globalScope;
  let inner = scope?.childScopes.find((child) => contains(child.block.range, identifier.start));
  while (inner) {
    scope = inner;
    inner = scope.childScopes.find((child) => contains(child.block.range, identifier.start));
  }
  for (; scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
}

function contains(range: readonly [number, number], offset: number): boolean {
  return range[0] <= offset && offset < range[1];
}

/** Wrappers that hand their operand's value on, as in `(cond ? ref : other)()`. */
function passesThrough(node: Node, parent: Node): boolean {
  switch (parent.type) {
    case "ConditionalExpression":
      return parent.consequent === node || parent.alternate === node;
    case "LogicalExpression":
    case "ChainExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
    case "TSNonNullExpression":
    case "TSInstantiationExpression":
      return true;
    case "SequenceExpression":
      return parent.expressions.at(-1) === node;
    default:
      return false;
  }
}

/**
 * The calls to the Vue APIs `names` that are imported from Vue (or Nuxt's `#imports`), whether by
 * name, through a namespace import, or after being copied into another variable. Undeclared
 * auto-imports are not tracked.
 */
export function trackCompositionCalls(
  script: IndexedScript,
  names: ReadonlySet<string>,
): TrackedCall[] {
  const calls: TrackedCall[] = [];
  const visiting: ScopeVariable[] = [];

  // `api` is the name the followed value is: a Vue API function, or `undefined` for the module.
  const followVariable = (variable: ScopeVariable | undefined, api: string | undefined) => {
    if (!variable || visiting.includes(variable)) return;
    visiting.push(variable);
    for (const reference of variable.references)
      if (reference.isRead()) followReference(scopeNode(reference.identifier), api);
    visiting.pop();
  };

  const followReference = (start: Node, api: string | undefined) => {
    let node = start;
    let parent = script.parent(node);
    while (parent && passesThrough(node, parent)) {
      node = parent;
      parent = script.parent(node);
    }
    if (!parent) return;
    switch (parent.type) {
      case "MemberExpression": {
        if (api !== undefined || parent.object !== node) return;
        const key = coercedPropertyKey(parent.property, parent.computed);
        if (key !== undefined && names.has(key)) followReference(parent, key);
        return;
      }
      case "CallExpression":
        if (api !== undefined && parent.callee === node) calls.push({ call: parent, name: api });
        return;
      case "AssignmentExpression":
        if (parent.right !== node) return;
        followPattern(parent.left, api);
        followReference(parent, api);
        return;
      case "AssignmentPattern":
        if (parent.right === node) followPattern(parent.left, api);
        return;
      case "VariableDeclarator":
        if (parent.init === node) followPattern(parent.id, api);
        return;
      default:
        return;
    }
  };

  const followPattern = (pattern: Node, api: string | undefined) => {
    switch (pattern.type) {
      case "Identifier":
        followVariable(findVariable(script, pattern), api);
        return;
      case "ObjectPattern":
        if (api !== undefined) return;
        for (const property of pattern.properties) {
          if (property.type !== "Property") continue;
          const key = coercedPropertyKey(property.key, property.computed);
          if (key !== undefined && names.has(key)) followPattern(property.value, key);
        }
        return;
      case "AssignmentPattern":
        followPattern(pattern.left, api);
        return;
      default:
        return;
    }
  };

  for (const statement of script.ast.body) {
    if (statement.type !== "ImportDeclaration" || !COMPOSITION_SOURCES.has(statement.source.value))
      continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier") {
        const imported = moduleExportName(specifier.imported);
        if (names.has(imported)) followVariable(findVariable(script, specifier.local), imported);
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        followVariable(findVariable(script, specifier.local), undefined);
      }
    }
  }
  return calls;
}
