import {
  TYPE_PARENS_CHAIN,
  isFunctionNode,
  memberName,
  scopeNode,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../core/ast.js";
import type { ScriptScope } from "../../core/internal/script-scope.js";

const VITEST_SOURCE = /^(?:vitest|vite-plus\/test)$/;

export function binding(scope: ScriptScope, node: Node) {
  return scope.references.get(node)?.resolved ?? undefined;
}

function definition(scope: ScriptScope, node: Node) {
  const resolved = binding(scope, node);
  return resolved?.defs.length === 1 ? resolved.defs[0] : undefined;
}

export function importedBinding(scope: ScriptScope, node: Node) {
  const def = definition(scope, node);
  if (def?.type !== "ImportBinding") return;
  const declaration = scopeNode(def.parent);
  const specifier = scopeNode(def.node);
  if (declaration.type !== "ImportDeclaration" || declaration.importKind === "type") return;
  if (specifier.type === "ImportNamespaceSpecifier")
    return { source: declaration.source.value, namespace: true } as const;
  if (specifier.type === "ImportDefaultSpecifier")
    return { source: declaration.source.value, namespace: false, name: "default" } as const;
  if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") return;
  const name =
    specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;
  return { source: declaration.source.value, namespace: false, name } as const;
}

export function vitestApi(
  scope: ScriptScope,
  callee: Node,
  allowGlobal = true,
): string | undefined {
  const node = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  if (node.type === "Identifier") {
    const imported = importedBinding(scope, node);
    if (imported && !imported.namespace && VITEST_SOURCE.test(imported.source))
      return imported.name;
    if (allowGlobal && scope.references.get(node)?.resolved === null) return node.name;
  } else if (node.type === "MemberExpression") {
    const imported = importedBinding(scope, unwrapExpression(node.object, TYPE_PARENS_CHAIN));
    if (imported?.namespace && VITEST_SOURCE.test(imported.source)) return memberName(node);
  }
  return undefined;
}

export function constDeclaration(scope: ScriptScope, identifier: NodeOf<"Identifier">) {
  const def = definition(scope, identifier);
  if (def?.type !== "Variable" || def.parent.kind !== "const") return;
  return identifierDeclarator(scopeNode(def.node));
}

function identifierDeclarator(node: Node) {
  if (node.type === "VariableDeclarator" && node.id.type === "Identifier") return node;
}

export function resolveFunction(scope: ScriptScope, expression: Node | undefined) {
  const node = unwrapExpression(expression, TYPE_PARENS_CHAIN);
  if (isFunctionNode(node)) return node;
  if (node?.type !== "Identifier") return;
  const variable = binding(scope, node);
  if (variable?.defs.length !== 1 || variable.references.some((ref) => ref.isWrite() && !ref.init))
    return;
  const [def] = variable.defs;
  const declared = scopeNode(def.node);
  if (def.type === "FunctionName" && isFunctionNode(declared)) return declared;
  if (def.type !== "Variable") return;
  const declaration = identifierDeclarator(declared);
  const init = unwrapExpression(declaration?.init, TYPE_PARENS_CHAIN);
  if (isFunctionNode(init)) return init;
}
