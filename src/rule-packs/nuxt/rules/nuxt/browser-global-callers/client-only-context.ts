import { dirname, relative, resolve } from "pathe";
import type { RuleContext, TemplateElementNode } from "../../../../../core/index.js";
import { parseTemplateExpression } from "../../../../../core/internal/template.js";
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
import { resolveSourceImport } from "./module-links.js";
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
    return test?.type === "Identifier" && isHydrationFlag(ctx, source, test.name);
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
  if (manifest?.isCurrent && manifest.resolvedApp?.pagesResolved) {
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
  if (specifier?.type === "ImportSpecifier" && declaration?.type === "ImportDeclaration") {
    const target = resolveSourceImport(ctx, source, declaration.source.value);
    const imported = moduleExportName(specifier.imported);
    return target ? { file: target.file, name: imported, source: target } : null;
  }
  if (local) return null;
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
    from?.type === "ImportDeclaration" &&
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
  const pattern = new RegExp(`\\b${target.name}\\b`);
  for (const file of stateSourceFiles(ctx, target.file)) {
    if (isClientOnlyPath(file)) continue;
    const text = ctx.fs.readText(file);
    if (!text || !pattern.test(text)) continue;
    const source = file === target.file ? target.source : readSource(ctx, file);
    if (!source) return false;
    if (
      source.templateBlock &&
      new RegExp(
        `v-model[^=]*=\\s*["']\\s*${target.name}\\b|\\b${target.name}\\s*(?:=(?!=)|\\+\\+|--)`,
      ).test(source.templateBlock.content)
    )
      return false;
    if (!scriptUsesAreReads(ctx, source, target)) return false;
  }
  return true;
}

function scriptUsesAreReads(ctx: RuleContext, source: Source, target: FlagModule) {
  const evidence = localEvidence(source.program);
  const nuxt = callerNuxt(ctx, source.file);
  let reads = true;
  walk(source.program, (node) => {
    if (!reads || node.type !== "Identifier" || node.name !== target.name || !isReference(node))
      return;
    const binding = evidence.binding(node)?.node;
    const owner = parentOf(binding);
    if (binding && owner?.type !== "ImportSpecifier" && source.file !== target.file) return;
    const parent = parentOf(node);
    if (parent?.type === "MemberExpression" && parent.object === node) {
      if (memberName(parent) !== "value") return void (reads = false);
      if (
        isWritten(parent) &&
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

function isWritten(member: Node) {
  const parent = parentOf(member);
  return (
    (parent?.type === "AssignmentExpression" && parent.left === member) ||
    parent?.type === "UpdateExpression" ||
    (parent?.type === "UnaryExpression" && parent.operator === "delete")
  );
}
