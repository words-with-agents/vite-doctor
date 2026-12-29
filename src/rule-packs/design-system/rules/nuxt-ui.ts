import { isAbsolute, resolve } from "pathe";
import type { Node, Program } from "oxc-parser";
import { subset, validRange } from "semver";
import type { RuleContext } from "../../../core/index.js";
import { parseScriptSync } from "../../../core/internal/script.js";
import {
  evaluateRuntimeRange,
  projectWorkspacePackages,
} from "../../../core/internal/applicability.js";
import {
  autoRegisteredNuxtLayers,
  nuxtConfigLayerSources,
  readExportedNuxtOption,
} from "../../../core/internal/nuxt-config.js";
import { workspaceProjectView } from "../../../core/internal/workspace-nuxt.js";
import { isInsideOrSame } from "../../../core/project-paths.js";
import { readNuxtConfigFile } from "../../nuxt/rules/nuxt/app-source-directory.js";
import { ownerRoot, ownerUses } from "./inventory.js";
import { rangeInMajor } from "../../../core/internal/version.js";
import { unwrapExpression, TYPE_WRAPPERS, staticString } from "../../../core/ast.js";

const nuxtUiPackages = ["@nuxt/ui", "@nuxt/ui-pro"];

// Nuxt UI's default `theme.colors`. A configured list replaces it, though `primary` and `neutral`
// are always generated.
const defaultColors = ["primary", "secondary", "success", "info", "warning", "error"];
const alwaysColors = ["primary", "neutral"];
const shades = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"];

const borderTokens = ["default", "muted", "accented", "inverted", "bg"];
// The `@theme` Nuxt UI generates into `#build/ui.css`, by the Tailwind theme namespace it fills.
const semanticTokens: Record<string, readonly string[]> = {
  "text-color": ["dimmed", "muted", "toned", "default", "highlighted", "inverted"],
  "background-color": ["default", "muted", "elevated", "accented", "inverted", "border"],
  "border-color": borderTokens,
  "ring-color": borderTokens,
  "ring-offset-color": borderTokens,
  "divide-color": borderTokens,
  "outline-color": ["default", "inverted"],
  stroke: ["bg", "default", "inverted"],
  fill: ["bg", "default", "inverted"],
};

// The namespaces Tailwind v4 reads for a color utility, ahead of `--color-*` (tailwindcss 4.3.5,
// each `themeKeys` or `valueThemeKeys`). Gradient stops read `--background-color-*`, `divide-`
// also reads `--border-color-*`, and `inset-ring-` reads `--ring-color-*`.
const colorNamespaces: Record<string, readonly string[]> = {
  bg: ["background-color"],
  from: ["background-color"],
  via: ["background-color"],
  to: ["background-color"],
  text: ["text-color"],
  border: ["border-color"],
  ring: ["ring-color"],
  "inset-ring": ["ring-color"],
  "ring-offset": ["ring-offset-color"],
  divide: ["divide-color", "border-color"],
  outline: ["outline-color"],
  fill: ["fill"],
  stroke: ["stroke"],
};

const colorUtility =
  /^(ring-offset|inset-ring|inset-shadow|border-[xytrblse]|bg|text|border|ring|divide|outline|decoration|accent|caret|fill|stroke|shadow|from|via|to|placeholder)-(.+)$/;

/**
 * Nuxt UI's theme color names for the file's workspace package, or undefined when the package does
 * not use Nuxt UI. Nuxt UI declares its tokens in a stylesheet it generates at build time, so
 * @shadcn/lint cannot read them from the project's theme.
 */
export function nuxtUiColors(ctx: RuleContext): ReadonlySet<string> | undefined {
  const root = ownerRoot(ctx);
  const key = `design-system:nuxt-ui-colors:${root}`;
  const cached = ctx.cache.get<ReadonlySet<string> | null>(key);
  if (cached !== undefined) return cached ?? undefined;
  const colors = ownerUses(ctx, nuxtUiPackages)
    ? new Set([...alwaysColors, ...themeColors(ctx, resolve(ctx.project.root, root))])
    : null;
  ctx.cache.set(key, colors);
  return colors ?? undefined;
}

/**
 * Whether the owning app registers Nuxt UI 2 (or Nuxt UI Pro 1 on top of it). Its Tailwind preset
 * replaces `gray-*` with `rgb(var(--color-gray-N))`, filled from `appConfig.ui.gray`.
 */
export function usesNuxtUiGrayAlias(ctx: RuleContext): boolean {
  const root = ownerRoot(ctx);
  const packages = projectWorkspacePackages(ctx.project);
  const owner = packages.find((item) => item.root === root)?.packages ?? {};
  const workspace = packages.find((item) => item.root === ".")?.packages ?? {};
  const legacy = nuxtUiPackages.filter((name) => {
    const version = name in owner ? owner[name] : workspace[name];
    return rangeInMajor(version)?.major === (name === "@nuxt/ui" ? 2 : 1);
  });
  if (!legacy.length) return false;

  const key = `design-system:nuxt-ui-gray-alias:${root}`;
  const cached = ctx.cache.get<boolean>(key);
  if (cached !== undefined) return cached;
  const app = resolve(ctx.project.root, root);
  const autoLayersRange = ">=3.12.0";
  const runtime = evaluateRuntimeRange(
    workspaceProjectView(ctx.project, root),
    "nuxt",
    autoLayersRange,
  );
  const declared = validRange("nuxt" in owner ? owner.nuxt : workspace.nuxt);
  const autoLayers =
    runtime.state === "active" ||
    (runtime.state === "unknown" && declared !== null && subset(declared, autoLayersRange));
  const registered = registersNuxtUi(ctx, app, legacy, autoLayers);
  ctx.cache.set(key, registered);
  return registered;
}

function registersNuxtUi(
  ctx: RuleContext,
  app: string,
  legacy: readonly string[],
  autoLayers: boolean,
): boolean {
  const project = ctx.fs.realpath(ctx.project.root) ?? ctx.project.root;
  const visited = new Set<string>();
  const roots = [app];
  const appPath = ctx.fs.realpath(app) ?? app;
  if (!isInsideOrSame(appPath, project)) return false;
  if (autoLayers) {
    for (const name of autoRegisteredNuxtLayers(app, ctx.fs)) {
      if (!name.startsWith(".")) roots.push(resolve(app, "layers", name));
    }
  }
  const pending = roots.map((path) => ({ path, ancestors: new Set<string>() }));
  while (pending.length) {
    const { path, ancestors } = pending.pop()!;
    const canonical = ctx.fs.realpath(path);
    if (
      !canonical ||
      !isInsideOrSame(canonical, project) ||
      ancestors.has(canonical) ||
      visited.has(path)
    )
      continue;
    if (!ctx.fs.stat(path)?.isDirectory()) continue;
    visited.add(path);
    const config = readNuxtConfigFile(ctx, path);
    if (!config || !isInsideOrSame(ctx.fs.realpath(config.file) ?? config.file, project)) continue;

    const modules = readExportedNuxtOption(config.file, config.text, "modules", undefined, true);
    if (hasNuxtUiModule(modules, legacy)) return true;
    const lineage = new Set(ancestors).add(canonical);
    for (const source of nuxtConfigLayerSources(config) ?? []) {
      if (source.startsWith("//")) continue;
      if (isAbsolute(source) || /^\.{1,2}(?:\/|$)/.test(source)) {
        pending.push({ path: resolve(path, source), ancestors: lineage });
      }
    }
  }
  return false;
}

function hasNuxtUiModule(modules: Node | null | undefined, legacy: readonly string[]): boolean {
  if (modules?.type !== "ArrayExpression") return false;
  return modules.elements.some((entry) => {
    if (!entry || entry.type === "SpreadElement") return false;
    const item = unwrapExpression(entry, TYPE_WRAPPERS);
    const specifier = item.type === "ArrayExpression" ? item.elements[0] : item;
    if (!specifier || specifier.type === "SpreadElement") return false;
    const name = staticString(specifier, TYPE_WRAPPERS);
    return name !== undefined && legacy.includes(name);
  });
}

/** A call whose result a dynamic style reads; `source` is unset for an unbound identifier. */
export type StyleCall = { callee: string; source?: string; property?: string };

// Nuxt UI composables, by the returned property that holds a style object Nuxt UI computes.
// `useScrollShadow` returns a `maskImage` fade from the scroll position (4.13.1).
const styleComposables: Record<string, string> = { useScrollShadow: "style" };
const nuxtUiSource = /^@nuxt\/ui(?:-pro)?(?:\/.*)?$/;

/** Whether a dynamic style is the style object a Nuxt UI composable returns. */
export function isNuxtUiStyle(ctx: RuleContext, call: StyleCall): boolean {
  if (!call.property || !ownerUses(ctx, nuxtUiPackages)) return false;
  if (call.source !== undefined && call.source !== "#imports")
    return styleComposables[call.callee] === call.property && nuxtUiSource.test(call.source);

  const nuxt = ctx.project.nuxt;
  if (
    !nuxt?.autoImportsAuthoritative ||
    nuxt.autoImportHasResolver ||
    (call.source === undefined && !nuxt.autoImportEnabled)
  )
    return false;
  const entry = nuxt.runtimeAutoImportEntries?.find(
    (entry) => !entry.type && (entry.as ?? entry.name) === call.callee,
  );
  if (!entry || styleComposables[entry.name] !== call.property) return false;
  const from = entry.from.replaceAll("\\", "/");
  return nuxtUiSource.test(from) || /^(?:.*\/)?node_modules\/@nuxt\/ui(?:-pro)?\//.test(from);
}

function themeColors(ctx: RuleContext, root: string): string[] {
  for (const base of ["nuxt.config", "vite.config"])
    for (const extension of ["ts", "mts", "js", "mjs"]) {
      const file = resolve(root, `${base}.${extension}`);
      const text = ctx.fs.readText(file);
      if (text == null) continue;
      const { program, errors } = parseScriptSync(file, text, { preserveParens: false });
      if (errors.length) return defaultColors;
      const options = uiOptions(program, base === "nuxt.config");
      const colors = configProperty(configProperty(options, "theme"), "colors");
      if (colors?.type !== "ArrayExpression" || !colors.elements.length) return defaultColors;
      const names: string[] = [];
      for (const item of colors.elements) {
        const name = staticString(unwrapExpression(item ?? undefined, TYPE_WRAPPERS));
        if (name === undefined || !/^[\w-]+$/.test(name)) return defaultColors;
        names.push(name);
      }
      return names;
    }
  return defaultColors;
}

function uiOptions(program: Program, nuxt: boolean): Node | undefined {
  const exported = unwrapExpression(
    program.body.find((statement) => statement.type === "ExportDefaultDeclaration")?.declaration,
    TYPE_WRAPPERS,
  );
  const helper = nuxt ? "defineNuxtConfig" : "defineConfig";
  const config = callArgument(exported, new Set([helper])) ?? exported;
  if (nuxt) return configProperty(config, "ui");
  const plugins = configProperty(config, "plugins");
  if (plugins?.type !== "ArrayExpression") return undefined;
  const bindings = new Set<string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    if (!nuxtUiPackages.some((name) => statement.source.value === `${name}/vite`)) continue;
    for (const specifier of statement.specifiers)
      if (specifier.type === "ImportDefaultSpecifier") bindings.add(specifier.local.name);
  }
  for (const plugin of plugins.elements) {
    const argument = callArgument(plugin ?? undefined, bindings);
    if (argument) return argument;
  }
  return undefined;
}

function callArgument(expression: Node | undefined, names: ReadonlySet<string>): Node | undefined {
  const call = unwrapExpression(expression, TYPE_WRAPPERS);
  if (
    call?.type === "CallExpression" &&
    !call.optional &&
    call.callee.type === "Identifier" &&
    names.has(call.callee.name)
  )
    return unwrapExpression(call.arguments[0], TYPE_WRAPPERS);
  return undefined;
}

function configProperty(expression: Node | undefined, name: string): Node | undefined {
  const object = unwrapExpression(expression, TYPE_WRAPPERS);
  if (object?.type !== "ObjectExpression") return undefined;
  for (const property of object.properties.toReversed()) {
    if (property.type !== "Property") return undefined;
    const key = unwrapExpression(property.key, TYPE_WRAPPERS);
    // Unlike core `propertyKey`, a number or boolean key such as `1` keeps its name here.
    const keyName =
      !property.computed && key.type === "Identifier"
        ? key.name
        : key.type === "Literal" && !("regex" in key)
          ? String(key.value)
          : staticString(key);
    if (keyName === undefined) return undefined;
    if (keyName === name)
      return property.kind === "init" ? unwrapExpression(property.value, TYPE_WRAPPERS) : undefined;
  }
  return undefined;
}

/** Whether a class uses a color token Nuxt UI declares, such as `text-muted` or `bg-primary/10`. */
export function isNuxtUiColorClass(className: string, colors: ReadonlySet<string>): boolean {
  return nuxtUiColorUtility(className, colors) !== undefined;
}

export function nuxtUiColorUtility(
  className: string,
  colors: ReadonlySet<string>,
): string | undefined {
  const utility = className
    .slice(className.lastIndexOf(":") + 1)
    .replace(/^!|!$/g, "")
    .replace(/\/[^/]+$/, "");
  const match = colorUtility.exec(utility);
  if (!match) return undefined;
  const [, prefix, value] = match;
  if (colors.has(value)) return prefix;
  const shade = /^(.+)-(\d+)$/.exec(value);
  if (shade && colors.has(shade[1]) && shades.includes(shade[2])) return prefix;
  const namespaces = colorNamespaces[prefix.replace(/^border-[xytrblse]$/, "border")] ?? [];
  return namespaces.some((namespace) => semanticTokens[namespace]?.includes(value))
    ? prefix
    : undefined;
}
