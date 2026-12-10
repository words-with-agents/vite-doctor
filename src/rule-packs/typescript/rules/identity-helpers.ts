import { isAbsolute, relative, resolve } from "pathe";
import {
  isFunctionNode,
  moduleExportName,
  PARENS,
  patternNames,
  scopeNode,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
} from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import {
  hostImportResolvers,
  type HostImportResolver,
} from "../../../core/internal/host-imports.js";
import {
  parseScriptScope,
  scopeDialect,
  type ScriptScope,
  type ScopeVariable,
} from "../../../core/internal/script-scope.js";
import type { FunctionNode } from "./shared.js";

const maxHops = 4;

export interface ResolvedFunction {
  file: string;
  node: FunctionNode;
}

export function widenedTo(fn: FunctionNode): "unknown" | "any" | undefined {
  if (fn.async || fn.generator || fn.typeParameters || fn.params.length !== 1) return undefined;
  const [param] = fn.params;
  if (param.type !== "Identifier") return undefined;
  const returned = unwrapExpression(
    returnedExpression(fn),
    fn.returnType ? TYPE_AND_PARENS : PARENS,
  );
  if (returned?.type !== "Identifier" || returned.name !== param.name) return undefined;
  const claimed = fn.returnType?.typeAnnotation ?? param.typeAnnotation?.typeAnnotation;
  if (claimed?.type === "TSAnyKeyword") return "any";
  return claimed?.type === "TSUnknownKeyword" ? "unknown" : undefined;
}

function returnedExpression(fn: FunctionNode): Node | undefined {
  const body = fn.body;
  if (!body) return undefined;
  if (body.type !== "BlockStatement") return body;
  if (body.body.length !== 1) return undefined;
  const [only] = body.body;
  return only.type === "ReturnStatement" ? (only.argument ?? undefined) : undefined;
}

export function identityHelperResolver(ctx: RuleContext) {
  const vite = ctx.project.runtimeEvidence?.vite;
  const resolveImport =
    vite && typeof vite === "object" ? hostImportResolvers.get(vite) : undefined;
  return (binding: ScopeVariable) =>
    resolveFunctionBinding(ctx, resolveImport, ctx.file.path, binding, maxHops);
}

async function resolveFunctionBinding(
  ctx: RuleContext,
  resolveImport: HostImportResolver | undefined,
  file: string,
  binding: ScopeVariable | undefined,
  hops: number,
): Promise<ResolvedFunction | undefined> {
  if (!binding || binding.defs.length !== 1) return undefined;
  if (binding.references.some((reference) => reference.isWrite() && !reference.init))
    return undefined;
  const [definition] = binding.defs;
  const node = scopeNode(definition.node);
  const parent = scopeNode(definition.parent);
  if (node.type === "FunctionDeclaration" && binding.scope.type !== "tsModule")
    return { file, node };
  if (
    parent?.type === "VariableDeclaration" &&
    parent.kind === "const" &&
    node.type === "VariableDeclarator" &&
    node.id.type === "Identifier" &&
    !node.id.typeAnnotation
  ) {
    const init = unwrapExpression(node.init, PARENS);
    return isFunctionNode(init) ? { file, node: init } : undefined;
  }
  if (!resolveImport || parent?.type !== "ImportDeclaration" || parent.importKind === "type")
    return undefined;
  if (node.type === "ImportDefaultSpecifier")
    return exportedFunction(ctx, resolveImport, file, parent.source.value, "default", hops);
  if (node.type === "ImportSpecifier" && node.importKind !== "type")
    return exportedFunction(
      ctx,
      resolveImport,
      file,
      parent.source.value,
      moduleExportName(node.imported),
      hops,
    );
  return undefined;
}

async function exportedFunction(
  ctx: RuleContext,
  resolveImport: HostImportResolver,
  importer: string,
  source: string,
  name: string,
  hops: number,
): Promise<ResolvedFunction | undefined> {
  if (hops <= 0) return undefined;
  const id = await resolveImport(source, importer).catch(() => undefined);
  if (!id || !isAbsolute(id) || /[?#\0]/.test(id) || !/\.(?:[cm]?ts|tsx)$/i.test(id))
    return undefined;
  const file = resolve(id);
  const path = relative(ctx.project.root, file);
  if (isAbsolute(path) || path.startsWith("../") || path.split("/").includes("node_modules"))
    return undefined;
  if (/\.d\.[cm]?ts$/i.test(file)) return undefined;
  const scope = readModule(ctx, file);
  if (!scope) return undefined;
  const bindings = scope.scopeManager.scopes.find((item) => item.type === "module")?.set;
  const localFunction = (local: string) =>
    resolveFunctionBinding(ctx, resolveImport, file, bindings?.get(local), hops - 1);
  const stars: string[] = [];
  for (const statement of scope.ast.body) {
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exported && moduleExportName(statement.exported) === name) return undefined;
      if (!statement.exported && statement.exportKind !== "type")
        stars.push(statement.source.value);
      continue;
    }
    if (statement.type === "ExportDefaultDeclaration" && name === "default") {
      const declaration = statement.declaration;
      if (declaration.type === "Identifier") return localFunction(declaration.name);
      if (declaration.type === "FunctionDeclaration" && declaration.id)
        return localFunction(declaration.id.name);
      return isFunctionNode(declaration) ? { file, node: declaration } : undefined;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    const declared = statement.declaration;
    if (declared?.type === "VariableDeclaration") {
      if (declared.declarations.some(({ id }) => patternNames(id).includes(name)))
        return localFunction(name);
    } else if (
      declared &&
      "id" in declared &&
      declared.id?.type === "Identifier" &&
      declared.id.name === name
    ) {
      return localFunction(name);
    }
    for (const specifier of statement.specifiers) {
      if (moduleExportName(specifier.exported) !== name) continue;
      if (statement.exportKind === "type" || specifier.exportKind === "type") return undefined;
      const local = moduleExportName(specifier.local);
      return statement.source
        ? exportedFunction(ctx, resolveImport, file, statement.source.value, local, hops - 1)
        : localFunction(local);
    }
  }
  return name !== "default" && stars.length === 1
    ? exportedFunction(ctx, resolveImport, file, stars[0], name, hops - 1)
    : undefined;
}

function readModule(ctx: RuleContext, file: string): ScriptScope | undefined {
  const key = `typescript:identity-helper-scope:${file}`;
  const cached = ctx.cache.get<ScriptScope | null>(key);
  if (cached !== undefined) return cached ?? undefined;
  const text = ctx.fs.readText(file);
  let scope: ScriptScope | null = null;
  if (text !== undefined) {
    try {
      scope = parseScriptScope(text, { dialect: scopeDialect(file), sourceType: "module" });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  ctx.cache.set(key, scope);
  return scope ?? undefined;
}
