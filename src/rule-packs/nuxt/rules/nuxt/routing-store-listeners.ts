import { basename, dirname, isAbsolute, relative, resolve } from "pathe";
import type { RuleContext } from "../../../../core/index.js";
import {
  isFunctionNode,
  memberName,
  moduleExportName,
  parentOf,
  patternNames,
  propertyName,
  scopeNode,
  TYPE_AND_PARENS,
  unwrapExpression,
  walk,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import {
  analyzeScript,
  perFile,
  scopeDialect,
  type ScopeReference,
  type ScopeVariable,
} from "../../../../core/internal/script-scope.js";
import { isStrictlyInside } from "../../../../core/project-paths.js";
import { nuxtAppSources } from "./file-classification.js";
import { sourceAutoImportScan } from "./nested-auto-import-scan.js";
import { routingReferences } from "./routing-bindings.js";

const SCRIPT_EXTENSION = /\.[cm]?[jt]sx?$/;
const STAR_EXPORT_EXTENSIONS = ["mts", "cts", "ts", "tsx", "mjs", "cjs", "js", "jsx"];
const PINIA =
  /^(?:.*\/node_modules\/)?(?:pinia(?:\/dist\/pinia\.[\w.]+)?|@pinia\/nuxt\/dist\/runtime\/composables)$/;
const VUEUSE = /^(?:.*\/node_modules\/)?@vueuse\/(?:core|shared)(?:\/dist\/index\.[cm]?[jt]s)?$/;
type ReferenceAt = (offset: number) => ScopeReference | undefined;
type StoreSource = { setup: Node; reference: ReferenceAt; parents?: Map<Node, Node> };
type SourceModule = {
  path: string;
  reference: ReferenceAt;
  exports: Map<string, Node | undefined>;
  parents: Map<Node, Node>;
  starSources: string[];
  defaultAliasKey?: string;
};
type BareModuleScan = { modules: SourceModule[]; sharedAliasDir?: string };

export function storeListener(
  ctx: RuleContext,
  callee: NodeOf<"MemberExpression">,
  soleArgument: boolean,
) {
  const method = memberName(callee);
  const receiver = unwrapExpression(callee.object, TYPE_AND_PARENS);
  if (!method || !/^on[A-Z]/.test(method) || receiver.type !== "Identifier") return;
  const references = routingReferences(ctx);
  const binding = references.get(receiver.start)?.resolved;
  const call = constInitializer(binding);
  if (call?.type !== "CallExpression" || call.callee.type !== "Identifier") return;
  const factory = references.get(call.callee.start);
  const named = /^use[A-Z]/.test(call.callee.name);
  if (!soleArgument || call.arguments.length || !unchangedReceiver(ctx, binding, receiver))
    return named ? { method, verified: false } : undefined;

  const local = constInitializer(factory?.resolved);
  const imported = namedImport(factory);
  const source = local
    ? { setup: local, reference: (offset: number) => references.get(offset) }
    : imported
      ? imported.source === "#imports"
        ? autoImportedStore(ctx, imported.name, false)
        : moduleStore(ctx, imported.source, imported.name, dirname(ctx.file.path))
      : factory && !factory.resolved && named
        ? autoImportedStore(ctx, call.callee.name, true)
        : undefined;
  const verified = source !== undefined && verifiesRegistration(ctx, source, method);
  return named || verified ? { method, verified } : undefined;
}

function unchangedReceiver(
  ctx: RuleContext,
  binding: ScopeVariable | null | undefined,
  receiver: Node,
) {
  const accesses = perFile(ctx, "nuxt:routing:receiver-accesses", () => {
    const parents = new Map<number, Node>();
    if (ctx.file.scriptAst)
      walk(ctx.file.scriptAst, (node, parent) => {
        if (node.type === "Identifier" && parent && !parents.has(node.start))
          parents.set(node.start, parent);
      });
    return parents;
  });
  return binding?.references.every((reference) => {
    if (reference.init) return true;
    if (reference.isWrite()) return false;
    const offset = reference.identifier.range[0];
    if (offset === receiver.start) return true;
    const member = accesses.get(offset);
    if (member?.type !== "MemberExpression" || member.object.start !== offset) return false;
    const use = parentOf(member);
    return (
      !use ||
      ![
        "AssignmentExpression",
        "AssignmentPattern",
        "UpdateExpression",
        "UnaryExpression",
        "ForInStatement",
        "ForOfStatement",
        "ObjectPattern",
        "ArrayPattern",
        "RestElement",
      ].includes(use.type)
    );
  });
}

function constInitializer(binding: ScopeVariable | null | undefined) {
  const def = binding?.defs[0];
  if (
    binding?.defs.length !== 1 ||
    def?.type !== "Variable" ||
    def.parent.kind !== "const" ||
    binding.references.some((reference) => reference.isWrite() && !reference.init)
  )
    return;
  const declaration = scopeNode(def.node);
  if (declaration.type === "VariableDeclarator" && declaration.id.type === "Identifier")
    return unwrapExpression(declaration.init, TYPE_AND_PARENS);
}

function namedImport(reference: ScopeReference | undefined) {
  const def = reference?.resolved?.defs[0];
  if (
    def?.type !== "ImportBinding" ||
    def.parent.type !== "ImportDeclaration" ||
    def.parent.importKind === "type"
  )
    return;
  const specifier = scopeNode(def.node);
  if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type")
    return { source: String(def.parent.source.value), name: moduleExportName(specifier.imported) };
}

function manifestEntry(ctx: RuleContext, name: string) {
  const nuxt = ctx.project.nuxt;
  if (!nuxt?.autoImportsAuthoritative) return;
  if (!nuxt.runtimeAutoImportEntries) return nuxt.autoImports.get(name);
  const matches = nuxt.runtimeAutoImportEntries.filter(
    (entry) => (entry.as ?? entry.name) === name,
  );
  if (matches.length === 1) return matches[0];
}

function autoImportedStore(ctx: RuleContext, name: string, implicit: boolean) {
  const nuxt = ctx.project.nuxt;
  if (!nuxt || (implicit && !nuxt.autoImportEnabled)) return;
  if (nuxt.autoImportsAuthoritative) {
    if (implicit && (nuxt.runtimeAutoImportHasResolver ?? nuxt.autoImportHasResolver)) return;
    const entry = manifestEntry(ctx, name);
    if (entry && !entry.type) return moduleStore(ctx, entry.from, entry.name, ctx.project.root);
    return;
  }
  if (nuxt.autoImportHasConfiguredResolver || /@(?:unimport|imports)-disable\b/.test(ctx.file.text))
    return;
  const scan = bareAutoImportModules(ctx);
  if (!scan || hasUnverifiedExport(ctx, scan, name)) return;
  const matches = scan.modules.filter((module) => module.exports.has(name));
  const setup = matches[0]?.exports.get(name);
  if (matches.length === 1 && setup) return { ...matches[0], setup };
}

function bareAutoImportModules(ctx: RuleContext) {
  const key = "nuxt:routing:bare-store-modules";
  const cached = ctx.cache.get<BareModuleScan | null>(key);
  if (cached !== undefined) return cached ?? undefined;
  const scan = scanBareModules(ctx);
  ctx.cache.set(key, scan ?? null);
  return scan;
}

function scanBareModules(ctx: RuleContext): BareModuleScan | undefined {
  const sources = nuxtAppSources(ctx);
  if (sources.length !== 1) return;
  const [app] = sources;
  const scan = sourceAutoImportScan(ctx, app.root, sources);
  if (!scan.appRegistryKnown || !scan.appScanEnabled || scan.appTransform.exclude.length) return;
  const modules: SourceModule[] = [];
  const paths = new Set<string>();
  for (const glob of scan.appIncludeGlobs) {
    if (!isStrictlyInside(glob, ctx.project.root)) return;
    for (const path of ctx.fs.glob(relative(app.root, glob), { cwd: app.root })) {
      if (paths.has(path) || !SCRIPT_EXTENSION.test(path) || !scan.appScans(path)) continue;
      paths.add(path);
      const module = readModule(ctx, path);
      if (!module) return;
      modules.push(module);
    }
  }
  return { modules, sharedAliasDir: scan.appSharedAliasDir };
}

function aliasKey(name: string) {
  return name.replace(/[-_.]/g, "").toLowerCase();
}

function hasUnverifiedExport(
  ctx: RuleContext,
  { modules, sharedAliasDir }: BareModuleScan,
  name: string,
) {
  const key = aliasKey(name);
  if (modules.some((module) => module.defaultAliasKey === key)) return true;
  const pending = modules.filter((module) => module.starSources.length > 0);
  const visited = new Set<string>();
  for (const module of pending) {
    for (const source of module.starSources) {
      const path = resolveStarSource(ctx, module.path, source, sharedAliasDir);
      if (!path) return true;
      if (visited.has(path)) continue;
      visited.add(path);
      const target = readModule(ctx, path);
      if (!target || target.exports.has(name) || target.defaultAliasKey === key) return true;
      if (target.starSources.length > 0) pending.push(target);
    }
  }
  return false;
}

function resolveStarSource(
  ctx: RuleContext,
  importer: string,
  source: string,
  sharedAliasDir: string | undefined,
) {
  const sharedPrefix = "#shared/";
  const path =
    source.startsWith("./") || source.startsWith("../")
      ? resolve(dirname(importer), source)
      : sharedAliasDir && source.startsWith(sharedPrefix)
        ? resolve(sharedAliasDir, source.slice(sharedPrefix.length))
        : undefined;
  if (!path || !isStrictlyInside(path, ctx.project.root)) return;
  const candidates = [
    path,
    ...STAR_EXPORT_EXTENSIONS.flatMap((ext) => [`${path}.${ext}`, `${path}/index.${ext}`]),
  ].filter((file) => ctx.fs.stat(file)?.isFile());
  if (candidates.length === 1 && SCRIPT_EXTENSION.test(candidates[0])) return candidates[0];
}

function moduleStore(ctx: RuleContext, source: string, name: string, base: string) {
  const path = isAbsolute(source)
    ? source
    : source.startsWith(".")
      ? resolve(base, source)
      : /^[~@]\//.test(source) && ctx.project.nuxt
        ? resolve(ctx.project.nuxt.appDir, source.slice(2))
        : /^(?:~~|@@)\//.test(source)
          ? resolve(ctx.project.root, source.slice(3))
          : undefined;
  if (!path || !isStrictlyInside(path, ctx.project.root)) return;
  const paths = SCRIPT_EXTENSION.test(path)
    ? [path]
    : [".ts", ".js", ".mts", ".mjs", "/index.ts", "/index.js"].map((suffix) => path + suffix);
  const candidates = paths.filter((file) => ctx.fs.stat(file)?.isFile());
  if (candidates.length !== 1) return;
  const module = readModule(ctx, candidates[0]);
  const setup = module?.exports.get(name);
  if (module && setup) return { ...module, setup };
}

function readModule(ctx: RuleContext, path: string): SourceModule | undefined {
  const key = `nuxt:routing:store-module:${path}`;
  const cached = ctx.cache.get<SourceModule | null>(key);
  if (cached !== undefined) return cached ?? undefined;
  const text = ctx.fs.readText(path);
  const scope = text && analyzeScript(text, scopeDialect(path));
  if (!scope) {
    ctx.cache.set(key, null);
    return;
  }
  const references = new Map<number, ScopeReference>();
  for (const reference of scope.references.values())
    references.set(reference.identifier.range[0], reference);
  const parents = new Map<Node, Node>();
  walk(scope.ast, (node, parent) => {
    if (parent) parents.set(node, parent);
  });
  const exports = new Map<string, Node | undefined>();
  const starSources: string[] = [];
  let hasDefault = false;
  for (const statement of scope.ast.body) {
    if (statement.type === "ExportDefaultDeclaration") hasDefault = true;
    if (statement.type === "ExportAllDeclaration" && statement.exportKind !== "type") {
      if (statement.exported) {
        const name = moduleExportName(statement.exported);
        if (name === "default") hasDefault = true;
        exports.set(name, undefined);
      } else {
        starSources.push(statement.source.value);
      }
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.exportKind === "type") continue;
      const name = moduleExportName(specifier.exported);
      if (name === "default") hasDefault = true;
      exports.set(name, undefined);
    }
    const declaration = statement.declaration;
    if (declaration?.type === "VariableDeclaration") {
      for (const item of declaration.declarations) {
        for (const name of patternNames(item.id)) {
          const init =
            declaration.kind === "const" && item.id.type === "Identifier" ? item.init : undefined;
          exports.set(name, init ?? undefined);
        }
      }
    } else if (
      declaration?.type === "FunctionDeclaration" ||
      declaration?.type === "ClassDeclaration" ||
      declaration?.type === "TSEnumDeclaration" ||
      declaration?.type === "TSImportEqualsDeclaration"
    ) {
      if (declaration.id) exports.set(declaration.id.name, undefined);
    } else if (declaration?.type === "TSModuleDeclaration") {
      let id: Node = declaration.id;
      while (id.type === "TSQualifiedName") id = id.left;
      if (id.type === "Identifier") exports.set(id.name, undefined);
    }
  }
  const stem = basename(path).replace(SCRIPT_EXTENSION, "");
  const defaultName = stem === "index" ? basename(dirname(path)).replace(/\.[^.]*$/, "") : stem;
  const module = {
    path,
    reference: (offset: number) => references.get(offset),
    exports,
    parents,
    starSources,
    defaultAliasKey: hasDefault ? aliasKey(defaultName) : undefined,
  };
  ctx.cache.set(key, module);
  return module;
}

function verifiesRegistration(ctx: RuleContext, source: StoreSource, method: string) {
  const { setup, reference, parents } = source;
  const parent = (node: Node) => parents?.get(node) ?? parentOf(node);
  const store = unwrapExpression(setup, TYPE_AND_PARENS);
  if (
    store.type !== "CallExpression" ||
    !knownImport(ctx, reference, store.callee, "defineStore", PINIA)
  )
    return false;
  const factory = store.arguments[1];
  if (!isFunctionNode(factory) || factory.async || factory.generator) return false;
  const object = unwrapExpression(returnedValue(factory), TYPE_AND_PARENS);
  if (object?.type !== "ObjectExpression") return false;
  for (const property of [...object.properties].reverse()) {
    if (property.type !== "Property" || propertyName(property) === undefined) return false;
    if (propertyName(property) !== method) continue;
    if (property.kind !== "init") return false;
    const value = unwrapExpression(property.value, TYPE_AND_PARENS);
    const binding = value.type === "Identifier" ? reference(value.start)?.resolved : undefined;
    const def = binding?.defs[0];
    const action =
      def?.type === "FunctionName" &&
      binding?.defs.length === 1 &&
      !binding.references.some((ref) => ref.isWrite())
        ? scopeNode(def.node)
        : value.type === "Identifier"
          ? constInitializer(binding)
          : value;
    return isFunctionNode(action) && !action.async && !action.generator && registers(action);
  }
  return false;

  function registers(action: FunctionNode) {
    const callback = action.params.at(0);
    if (action.params.length !== 1 || callback?.type !== "Identifier") return false;
    const body = action.body;
    const direct = body?.type !== "BlockStatement" || body.body.length === 1;
    const returned = direct ? unwrapExpression(returnedValue(action), TYPE_AND_PARENS) : undefined;
    if (onCall(returned, callback)) return true;
    if (body?.type !== "BlockStatement" || body.body.length !== 3) return false;
    const [declaration, cleanup, result] = body.body;
    if (
      declaration.type !== "VariableDeclaration" ||
      declaration.kind !== "const" ||
      declaration.declarations.length !== 1
    )
      return false;
    const [{ id, init }] = declaration.declarations;
    if (
      id.type !== "ObjectPattern" ||
      id.properties.length !== 1 ||
      !onCall(unwrapExpression(init, TYPE_AND_PARENS), callback)
    )
      return false;
    const [off] = id.properties;
    if (off.type !== "Property" || propertyName(off) !== "off" || off.value.type !== "Identifier")
      return false;
    if (cleanup.type !== "ExpressionStatement" || cleanup.expression.type !== "CallExpression")
      return false;
    const call = cleanup.expression;
    return (
      knownImport(ctx, reference, call.callee, "tryOnScopeDispose", VUEUSE) &&
      call.arguments.length === 1 &&
      sameBinding(call.arguments[0], off.value) &&
      result.type === "ReturnStatement" &&
      sameBinding(result.argument, off.value)
    );
  }

  function sameBinding(input: Node | null | undefined, declaration: Node) {
    const node = unwrapExpression(input, TYPE_AND_PARENS);
    return (
      node?.type === "Identifier" &&
      reference(node.start)?.resolved?.identifiers[0]?.range[0] === declaration.start
    );
  }

  function onCall(call: Node | null | undefined, callback: Node) {
    if (
      call?.type !== "CallExpression" ||
      call.arguments.length !== 1 ||
      !sameBinding(call.arguments[0], callback)
    )
      return false;
    const callee = unwrapExpression(call.callee, TYPE_AND_PARENS);
    if (
      callee.type !== "MemberExpression" ||
      memberName(callee) !== "on" ||
      callee.object.type !== "Identifier"
    )
      return false;
    const hook = reference(callee.object.start)?.resolved;
    const init = constInitializer(hook);
    return (
      init?.type === "CallExpression" &&
      init.arguments.length === 0 &&
      knownImport(ctx, reference, init.callee, "createEventHook", VUEUSE) &&
      hook?.references.every((ref) => {
        if (ref.init) return true;
        const member = parent(scopeNode(ref.identifier));
        const use = member && parent(member);
        return (
          !ref.isWrite() &&
          member?.type === "MemberExpression" &&
          member.object.start === ref.identifier.range[0] &&
          ["on", "off", "trigger"].includes(memberName(member) ?? "") &&
          use?.type === "CallExpression" &&
          use.callee === member
        );
      }) === true
    );
  }
}

function returnedValue(fn: FunctionNode) {
  if (fn.body?.type !== "BlockStatement") return fn.body;
  const last = fn.body.body.at(-1);
  if (
    last?.type === "ReturnStatement" &&
    fn.body.body
      .slice(0, -1)
      .every(
        (statement) =>
          statement.type === "VariableDeclaration" || statement.type === "FunctionDeclaration",
      )
  )
    return last.argument;
}

function knownImport(
  ctx: RuleContext,
  reference: ReferenceAt,
  callee: Node,
  name: string,
  sources: RegExp,
) {
  if (callee.type !== "Identifier") return false;
  const imported = namedImport(reference(callee.start));
  if (!imported) return false;
  if (imported.source !== "#imports")
    return imported.name === name && sources.test(imported.source);
  const entry = manifestEntry(ctx, imported.name);
  if (ctx.project.nuxt?.autoImportsAuthoritative)
    return entry?.name === name && !entry.type && sources.test(entry.from);
  if (ctx.project.nuxt?.autoImportHasConfiguredResolver) return false;
  const scan = bareAutoImportModules(ctx);
  return (
    imported.name === name &&
    scan !== undefined &&
    !scan.modules.some((module) => module.exports.has(name)) &&
    !hasUnverifiedExport(ctx, scan, name)
  );
}
