import { dirname, relative, resolve } from "pathe";
import type { RuleContext, TemplateElementNode } from "../../../../../core/index.js";
import {
  parseTemplateExpression,
  templateExpressionReferences,
  walkTemplateExpressions,
} from "../../../../../core/internal/template.js";
import { TemplateNodeType } from "../../../../../core/rule-authoring.js";
import {
  memberName,
  moduleExportName,
  parentOf,
  propertyName,
  unwrapExpression,
  TYPE_AND_PARENS,
  walk,
  type Node,
} from "../../../../../core/ast.js";
import { isClientOnlyPath } from "../client-only-files.js";
import { conventionalPagesDirectory } from "../page-structure.js";
import {
  autoImportNames,
  importedNames,
  importMatcher,
  resolveSourceImport,
} from "./module-links.js";
import {
  AUTO_IMPORTED_PATH,
  callerNuxt,
  readSource,
  sameSource,
  type Source,
  sourceFiles,
  sourceRoot,
} from "./sources.js";
import { stateSourceFiles } from "./state.js";
import { assignmentOf } from "./state-writes.js";
import { declares, isReference, localEvidence, topLevelBinding } from "./syntax.js";

const WATCH_CALLEES = new Set(["watch", "watchOnce"]);

/**
 * Whether `name`, read in `source` without a local binding, is a hydration flag: an exported
 * module `ref(false)` that only client-only code sets, so it stays falsy while Nuxt renders on the
 * server, like Elk's `isHydrated`.
 */
function isHydrationFlag(ctx: RuleContext, source: Source, name: string): boolean {
  const target = flagModule(ctx, source, name);
  if (!target) return false;
  const key = `nuxt:hydration-flag:${target.file}:${target.name}`;
  const cached = ctx.cache.get<boolean>(key);
  if (cached !== undefined) return cached;
  const flag = startsFalsyRef(ctx, target.source, target.name) && onlyClientWrites(ctx, target);
  ctx.cache.set(key, flag);
  return flag;
}

/** Whether SSR skips `element` because its `v-if` requires a hydration flag. */
export function serverSkipsElement(
  ctx: RuleContext,
  source: Source,
  element: TemplateElementNode,
  locals: ReadonlySet<string>,
): boolean {
  const condition = element.props.find(
    (prop) =>
      prop.type === TemplateNodeType.DIRECTIVE && (prop.name === "if" || prop.name === "else-if"),
  );
  if (condition?.type !== TemplateNodeType.DIRECTIVE || !condition.exp) return false;
  const requiresFlag = (node: Node | null | undefined): boolean => {
    const test = unwrapExpression(node, TYPE_AND_PARENS);
    if (test?.type === "LogicalExpression" && test.operator === "&&")
      return requiresFlag(test.left) || requiresFlag(test.right);
    return (
      test?.type === "Identifier" &&
      !locals.has(test.name) &&
      isHydrationFlag(ctx, source, test.name)
    );
  };
  return requiresFlag(parseTemplateExpression(condition.exp));
}

/**
 * The page whose `<NuxtPage>` renders `file`: its parent route in the prepared page tree, or else
 * the nearest `<dir>.vue` above it in the conventional pages directory. `undefined` for top-level
 * pages, other files, and pages Doctor cannot place.
 */
export function parentPage(ctx: RuleContext, file: string): string | undefined {
  const path = resolve(ctx.project.root, file);
  if (!path.endsWith(".vue")) return undefined;
  const manifest = ctx.project.nuxt?.manifest;
  if (manifest?.resolvedAppCurrent?.pages && manifest.resolvedApp?.pagesResolved) {
    const parents = new Set(
      (manifest.pages ?? []).flatMap(({ file, parentFile }) =>
        file && resolve(ctx.project.root, file) === path
          ? [parentFile ? resolve(ctx.project.root, parentFile) : undefined]
          : [],
      ),
    );
    return parents.size === 1 ? [...parents][0] : undefined;
  }
  const directory = conventionalPagesDirectory(ctx);
  if (!directory || relative(directory, path).startsWith("..")) return undefined;
  for (let dir = dirname(path); dir.startsWith(`${directory}/`); dir = dirname(dir)) {
    const parent = `${dir}.vue`;
    if (ctx.fs.exists(parent)) return parent;
  }
  return undefined;
}

interface FlagModule {
  file: string;
  name: string;
  source: Source;
}

function flagModule(ctx: RuleContext, source: Source, name: string): FlagModule | null {
  const local = topLevelBinding(source.program, name);
  const specifier = parentOf(local);
  const declaration = parentOf(specifier);
  if (
    specifier?.type === "ImportSpecifier" &&
    specifier.importKind !== "type" &&
    declaration?.type === "ImportDeclaration" &&
    declaration.importKind !== "type"
  ) {
    const imported = moduleExportName(specifier.imported);
    if (declaration.source.value === "#imports") return autoImportedFlag(ctx, source, imported);
    const target = resolveSourceImport(ctx, source, declaration.source.value);
    return target ? { file: target.file, name: imported, source: target } : null;
  }
  if (local) return null;
  return autoImportedFlag(ctx, source, name);
}

function autoImportedFlag(ctx: RuleContext, source: Source, name: string): FlagModule | null {
  const nuxt = callerNuxt(ctx, source.file);
  if (!nuxt?.autoImportEnabled) return null;
  const entry = nuxt.autoImports.get(name);
  if (nuxt.autoImportsAuthoritative && (!entry || entry.type)) return null;
  const root = sourceRoot(ctx, source.file);
  const files = sourceFiles(ctx, root).filter((file) =>
    entry
      ? sameSource(ctx, entry.from, file)
      : AUTO_IMPORTED_PATH.test(relative(root, file)) && ctx.fs.readText(file)?.includes(name),
  );
  const wanted = entry?.name ?? name;
  const candidates = files.flatMap((file) => {
    const target = readSource(ctx, file);
    return target && topLevelBinding(target.program, wanted) ? [target] : [];
  });
  const [target] = candidates;
  return candidates.length === 1 ? { file: target.file, name: wanted, source: target } : null;
}

/** `export const name = ref(false)`, or `shallowRef()` of another falsy literal. */
function startsFalsyRef(ctx: RuleContext, source: Source, name: string) {
  const binding = topLevelBinding(source.program, name);
  const declarator = parentOf(binding);
  const declaration = parentOf(declarator);
  if (
    declarator?.type !== "VariableDeclarator" ||
    declarator.id !== binding ||
    declaration?.type !== "VariableDeclaration" ||
    declaration.kind !== "const" ||
    parentOf(declaration)?.type !== "ExportNamedDeclaration"
  )
    return false;
  const init = unwrapExpression(declarator.init, TYPE_AND_PARENS);
  if (init?.type !== "CallExpression" || init.callee.type !== "Identifier") return false;
  const callee = init.callee.name;
  if (callee !== "ref" && callee !== "shallowRef") return false;
  const imported = parentOf(topLevelBinding(source.program, callee));
  const from = parentOf(imported);
  const fromVue =
    imported?.type === "ImportSpecifier" &&
    imported.importKind !== "type" &&
    moduleExportName(imported.imported) === callee &&
    from?.type === "ImportDeclaration" &&
    from.importKind !== "type" &&
    from.source.value === "vue";
  if (!fromVue) {
    const nuxt = callerNuxt(ctx, source.file);
    if (declares(source.program, callee) || !nuxt?.autoImportEnabled) return false;
    const entry = nuxt.autoImports.get(callee);
    if (entry ? entry.from !== "vue" : nuxt.autoImportsAuthoritative) return false;
  }
  const value = init.arguments.at(0);
  return (
    value?.type === "Literal" &&
    !("regex" in value) &&
    (value.value === false || value.value === null)
  );
}

/**
 * Every write to the flag runs on the client only. Reads, watch sources, and the declaration are
 * fine; any other use could hand the ref to code that sets it, so it disproves the flag.
 */
function onlyClientWrites(ctx: RuleContext, target: FlagModule): boolean {
  const publicNames = autoImportNames(ctx, target.file, sourceRoot(ctx, target.file), target.name);
  for (const file of stateSourceFiles(ctx, target.file)) {
    if (isClientOnlyPath(file)) continue;
    const text = ctx.fs.readText(file);
    if (!text) continue;
    const source = file === target.file ? target.source : readSource(ctx, file);
    if (!source) {
      if ([target.name, ...publicNames].some((name) => text.includes(name))) return false;
      continue;
    }
    const direct = importMatcher(ctx, file, target.file);
    const fromFlag = (path: string) =>
      direct(path) ||
      (Boolean(ctx.project.nuxt?.manifest?.aliases[path.split("/")[0]]) &&
        resolveSourceImport(ctx, source, path)?.file === target.file);
    const fromAutoImports = (path: string) => path === "#imports" && publicNames.length > 0;
    const names = new Set(importedNames(source.program, target.name, fromFlag));
    for (const name of publicNames) {
      if (!text.includes(name)) continue;
      const auto = autoImportedFlag(ctx, source, name);
      if (auto?.file !== target.file || auto.name !== target.name) continue;
      for (const local of importedNames(source.program, name, fromAutoImports)) names.add(local);
      if (!declares(source.program, name)) names.add(name);
    }
    if (file === target.file) names.add(target.name);
    if (
      !scriptUsesAreReads(
        ctx,
        source,
        names,
        (path, name) =>
          (fromFlag(path) && (name === undefined || name === target.name)) ||
          (fromAutoImports(path) && (name === undefined || publicNames.includes(name))),
      )
    )
      return false;

    if (names.size && !templateUsesAreReads(source, names)) return false;
  }
  return true;
}

function templateUsesAreReads(source: Source, names: ReadonlySet<string>) {
  const writes: Node[] = [];
  walkTemplateExpressions(source.template, (expression, locals, mode) => {
    if (writes.length) return;
    for (const { id, mode: access } of templateExpressionReferences(expression)) {
      if (names.has(id.name) && !locals.has(id.name) && (mode === "model" || access !== "r"))
        writes.push(id);
    }
  });
  return writes.length === 0;
}

function scriptUsesAreReads(
  ctx: RuleContext,
  source: Source,
  names: ReadonlySet<string>,
  matches: (path: string, name?: string) => boolean,
) {
  for (const statement of source.program.body) {
    if (
      statement.type === "ImportDeclaration" &&
      statement.importKind !== "type" &&
      statement.specifiers.some((specifier) => specifier.type === "ImportNamespaceSpecifier") &&
      matches(statement.source.value)
    )
      return false;
    if (
      statement.type === "ExportAllDeclaration" &&
      statement.exportKind !== "type" &&
      matches(statement.source.value)
    )
      return false;
    if (statement.type === "ExportNamedDeclaration" && statement.exportKind !== "type") {
      for (const specifier of statement.specifiers) {
        if (specifier.exportKind === "type") continue;
        const name = moduleExportName(specifier.local);
        if (statement.source ? matches(statement.source.value, name) : names.has(name))
          return false;
      }
    }
  }
  if (!names.size && !source.text.includes("import")) return true;
  const evidence = names.size ? localEvidence(source.program) : undefined;
  const nuxt = callerNuxt(ctx, source.file);
  const bindings = new Map([...names].map((name) => [name, topLevelBinding(source.program, name)]));
  let reads = true;
  walk(source.program, (node) => {
    if (!reads) return;
    if (
      node.type === "ImportExpression" &&
      node.source.type === "Literal" &&
      typeof node.source.value === "string" &&
      matches(node.source.value)
    )
      reads = false;
    if (node.type !== "Identifier" || !names.has(node.name) || !isReference(node)) return;
    if (evidence?.binding(node)?.node !== bindings.get(node.name)) return;
    const parent = parentOf(node);
    if (parent?.type === "MemberExpression" && parent.object === node) {
      if (memberName(parent) !== "value") return void (reads = false);
      if (
        assignmentOf(parent) &&
        !ctx.helpers.isClientOnlyExecutionContext(parent, source.text, {
          nuxt,
          vueSfc: !source.isModule,
        })
      )
        reads = false;
      return;
    }
    if (!isWatchSource(node)) reads = false;
  });
  return reads;
}

/** `watch(flag)`, `watch([flag])`, or `useAsyncData(key, fn, { watch: [flag] })`. */
function isWatchSource(node: Node) {
  const parent = parentOf(node);
  const holder = parent?.type === "ArrayExpression" ? parentOf(parent) : parent;
  const value = parent?.type === "ArrayExpression" ? parent : node;
  if (holder?.type === "Property")
    return propertyName(holder) === "watch" && holder.value === value;
  return (
    holder?.type === "CallExpression" &&
    holder.callee.type === "Identifier" &&
    WATCH_CALLEES.has(holder.callee.name) &&
    holder.arguments[0] === value
  );
}
