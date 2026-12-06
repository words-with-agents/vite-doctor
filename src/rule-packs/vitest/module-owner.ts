import { dirname, isAbsolute, resolve } from "pathe";
import { TYPE_PARENS_CHAIN, unwrapExpression, type NodeOf } from "../../core/ast.js";
import type { RuleContext } from "../../core/index.js";
import { importCandidates } from "../../core/internal/workspace-dependencies.js";
import type { ModuleMock } from "./module-mocks.js";

/** Why Doctor knows a mocked module belongs to the project. */
export interface OwnModule {
  evidence: string;
  /** The project file the mock replaces, when the specifier resolves to one. */
  file?: string;
}

/**
 * The project's own module that a mock replaces, or undefined when the module is external or when
 * Doctor has no evidence for it. Specifiers it cannot place stay unreported: tsconfig paths, Vite
 * aliases, package `imports`, virtual modules, and Nuxt aliases without a Nuxt manifest.
 */
export function ownModuleOf(ctx: RuleContext, mock: ModuleMock): OwnModule | undefined {
  if (mock.target === undefined || mock.spyOnly) return undefined;
  if (mock.kind === "mockNuxtImport") return nuxtImportOwner(ctx, mock.target);
  if (mock.target === "#imports" || mock.target === "#app/imports")
    return nuxtImportsFactoryOwner(ctx, mock);
  return specifierOwner(ctx, mock.target);
}

function specifierOwner(ctx: RuleContext, specifier: string): OwnModule | undefined {
  if (specifier.startsWith(".")) return fileOwner(ctx, resolve(ctx.file.path, "..", specifier));
  if (isAbsolute(specifier)) return fileOwner(ctx, specifier);
  const aliased = nuxtAliasTarget(ctx, specifier);
  if (aliased) return fileOwner(ctx, aliased);
  if (specifier.startsWith("#") || /^[~@]{1,2}\//.test(specifier)) return undefined;
  return workspacePackageOwner(ctx, specifier);
}

function fileOwner(ctx: RuleContext, base: string): OwnModule | undefined {
  const nuxt = ctx.file.project.nuxt;
  const projectRoot = ctx.file.project.root;
  const buildAlias = nuxt?.manifest?.aliases["#build"];
  const buildDir = buildAlias ? resolve(projectRoot, buildAlias) : undefined;
  const manifestDir = nuxt?.manifestPath
    ? dirname(nuxt.manifestPath)
    : resolve(projectRoot, ".nuxt");
  for (const candidate of importCandidates(base)) {
    if (/\.d\.[cm]?ts$/i.test(candidate) || !ctx.fs.stat(candidate)?.isFile()) continue;
    if (
      candidate.startsWith(`${manifestDir}/`) ||
      (buildDir && candidate.startsWith(`${buildDir}/`))
    )
      return undefined;
    return isProjectSource(ctx, candidate)
      ? { file: candidate, evidence: `resolves to ${relativeToRoot(ctx, candidate)}` }
      : undefined;
  }
  return undefined;
}

function isProjectSource(ctx: RuleContext, file: string): boolean {
  return file.startsWith(`${ctx.project.root}/`) && !file.includes("/node_modules/");
}

function relativeToRoot(ctx: RuleContext, file: string): string {
  return file.slice(ctx.project.root.length + 1);
}

function nuxtAliasTarget(ctx: RuleContext, specifier: string): string | undefined {
  const aliases = ctx.file.project.nuxt?.manifest?.aliases;
  if (!aliases) return undefined;
  const alias = Object.keys(aliases)
    .filter((key) => specifier === key || specifier.startsWith(`${key}/`))
    .sort((left, right) => right.length - left.length)[0];
  return alias
    ? resolve(ctx.project.root, aliases[alias], specifier.slice(alias.length + 1))
    : undefined;
}

function workspacePackageOwner(ctx: RuleContext, specifier: string): OwnModule | undefined {
  const segments = specifier.split("/");
  const name = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
  const owner = ctx.project.workspacePackages?.find((entry) => entry.name === name);
  if (owner) return { evidence: `${name} is the workspace package at ${owner.root}` };
  return ctx.project.packageName === name
    ? { evidence: `${name} is this project's own package` }
    : undefined;
}

/** `mockNuxtImport("useFoo")` replaces an auto-import. It is own code when Nuxt resolved the name to a project file. */
function nuxtImportOwner(ctx: RuleContext, name: string): OwnModule | undefined {
  const nuxt = ctx.file.project.nuxt;
  if (!nuxt?.autoImportsAuthoritative) return undefined;
  const entry = nuxt.autoImports.get(name);
  if (!entry) return undefined;
  const owner = specifierOwner(ctx, entry.from);
  return owner && { ...owner, evidence: `Nuxt auto-imports ${name} from ${entry.from}` };
}

/** `vi.mock("#imports", () => ({ useFoo }))` replaces every key the factory returns. */
function nuxtImportsFactoryOwner(ctx: RuleContext, mock: ModuleMock): OwnModule | undefined {
  for (const name of factoryKeys(mock.factory)) {
    const owner = nuxtImportOwner(ctx, name);
    if (owner) return owner;
  }
  return undefined;
}

function factoryKeys(factory: ModuleMock["factory"]): string[] {
  if (factory?.type !== "ArrowFunctionExpression" && factory?.type !== "FunctionExpression")
    return [];
  const body = factory.body;
  const returned =
    body?.type === "BlockStatement"
      ? body.body.findLast(
          (statement): statement is NodeOf<"ReturnStatement"> =>
            statement.type === "ReturnStatement",
        )?.argument
      : body;
  const object = unwrapExpression(returned, TYPE_PARENS_CHAIN);
  if (object?.type !== "ObjectExpression") return [];
  return object.properties.flatMap((property) =>
    property.type === "Property" && !property.computed && property.key.type === "Identifier"
      ? [property.key.name]
      : [],
  );
}
