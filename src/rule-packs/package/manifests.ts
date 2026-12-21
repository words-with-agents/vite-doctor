import { matchesGlob } from "node:path";
import { dirname, relative, resolve } from "pathe";
import { valid } from "semver";
import { parse, parseDocument } from "yaml";
import type { Program } from "oxc-parser";
import { unwrapExpression, TYPE_AND_PARENS, type Node, type NodeOf } from "../../core/ast.js";
import { parseScriptSync } from "../../core/internal/script.js";
import type { RuleContext, SourceRange } from "../../core/primitives.js";
import { isRecord } from "../../core/internal/utils.js";
import { parsePackageManifest, type PackageManifest } from "./package-artifacts/manifest.js";

type ObjectProperty = NodeOf<"ObjectExpression">["properties"][number];

export type DependencyField =
  | "dependencies"
  | "optionalDependencies"
  | "peerDependencies"
  | "devDependencies";

export interface WorkspaceManifest {
  /** Path relative to the Doctor Run root, as in `ProjectInfo.workspacePackages`. */
  root: string;
  /** Absolute path of the package.json. */
  file: string;
  text: string;
  manifest: PackageManifest;
}

export interface PackageWorkspace {
  /** The directory that holds `pnpm-workspace.yaml` and `pnpm-lock.yaml`, or the run root. */
  root: string;
  /** Every workspace package, private ones included. */
  packages: WorkspaceManifest[];
  pnpm?: {
    file: string;
    text: string;
    document: ReturnType<typeof parseDocument>;
    overrides?: unknown;
  };
  /** pnpm catalogs by name; the default catalog is `default`. */
  catalogs: Map<string, Record<string, string>>;
}

/** The workspace manifests and pnpm catalogs the package rules read, once per Doctor Run. */
export function packageWorkspace(ctx: RuleContext): PackageWorkspace {
  const key = "package:workspace";
  const cached = ctx.cache.get<PackageWorkspace>(key);
  if (cached) return cached;
  const project = ctx.project;
  let root = project.root;
  for (let directory = project.root; ; directory = dirname(directory)) {
    if (ctx.fs.exists(resolve(directory, "pnpm-workspace.yaml"))) {
      root = directory;
      break;
    }
    if (dirname(directory) === directory) break;
  }
  const roots = new Set((project.workspacePackages ?? [{ root: "." }]).map((item) => item.root));
  const file = resolve(root, "pnpm-workspace.yaml");
  const text = ctx.fs.readText(file);
  const pnpm = text === undefined ? undefined : { file, text, document: parseDocument(text) };
  if (pnpm?.document.errors.length) throw pnpm.document.errors[0];
  const config: unknown = pnpm?.document.toJS();
  if (isRecord(config) && Array.isArray(config.packages)) {
    const patterns = config.packages.filter(
      (pattern): pattern is string => typeof pattern === "string",
    );
    const exclude = [
      "**/node_modules/**",
      ...patterns
        .filter((pattern) => pattern.startsWith("!"))
        .map((pattern) => `${pattern.slice(1)}/package.json`),
    ];
    for (const pattern of patterns.filter((pattern) => !pattern.startsWith("!"))) {
      for (const file of ctx.fs.glob(`${pattern}/package.json`, { cwd: root, exclude })) {
        roots.add(relative(project.root, dirname(file)) || ".");
      }
    }
  }
  const packages = [...roots].flatMap((packageRoot) => {
    const file = resolve(project.root, packageRoot, "package.json");
    const text = ctx.fs.readText(file);
    if (text === undefined) return [];
    return [{ root: packageRoot, file, text, manifest: parsePackageManifest(JSON.parse(text)) }];
  });
  const workspace = {
    root,
    packages,
    pnpm: pnpm && { ...pnpm, overrides: isRecord(config) ? config.overrides : undefined },
    catalogs: readCatalogs(config),
  };
  ctx.cache.set(key, workspace);
  return workspace;
}

function readCatalogs(value: unknown): Map<string, Record<string, string>> {
  const catalogs = new Map<string, Record<string, string>>();
  if (!isRecord(value)) return catalogs;
  const add = (name: string, entries: unknown) => {
    if (!isRecord(entries)) return;
    const strings = Object.entries(entries).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    catalogs.set(name, { ...catalogs.get(name), ...Object.fromEntries(strings) });
  };
  const catalog = value.catalog;
  add("default", isRecord(catalog) && isRecord(catalog.entries) ? catalog.entries : catalog);
  if (isRecord(value.catalogs))
    for (const [name, entries] of Object.entries(value.catalogs)) add(name, entries);
  return catalogs;
}

export function catalogName(specifier: string) {
  return specifier.startsWith("catalog:")
    ? specifier.slice("catalog:".length) || "default"
    : undefined;
}

export function catalogSpecifier(workspace: PackageWorkspace, catalog: string, name: string) {
  const entries = workspace.catalogs.get(catalog);
  if (!entries || !Object.hasOwn(entries, name)) return;
  const entry = entries[name];
  return entry.startsWith("catalog:") ? undefined : entry;
}

export interface ResolvedSpecifier {
  /** The semver range or version consumers see once the package is published. */
  range: string;
  /** Where a `catalog:` range came from, such as `catalogs.ui`. */
  catalog?: string;
  alias?: string;
}

/**
 * The range a published manifest carries for `specifier`: `catalog:` resolves through
 * `pnpm-workspace.yaml`, `npm:` aliases keep their range, and `workspace:` becomes the version
 * pnpm writes on publish. `undefined` when it cannot be resolved without guessing.
 */
export function publishedRange(
  workspace: PackageWorkspace,
  name: string,
  specifier: string,
): ResolvedSpecifier | undefined {
  const catalog = catalogName(specifier);
  if (catalog) {
    const entry = catalogSpecifier(workspace, catalog, name);
    if (entry === undefined) return undefined;
    const resolved = publishedRange(workspace, name, entry);
    return (
      resolved && {
        ...resolved,
        catalog: catalog === "default" ? "catalog" : `catalogs.${catalog}`,
      }
    );
  }
  if (specifier.startsWith("npm:")) {
    const at = specifier.lastIndexOf("@");
    return at > "npm:".length
      ? { range: specifier.slice(at + 1), alias: specifier.slice(0, at + 1) }
      : undefined;
  }
  if (specifier.startsWith("workspace:")) {
    const target = specifier.slice("workspace:".length);
    const declared = workspace.packages.find((item) => item.manifest.name === name)?.manifest;
    const version = typeof declared?.version === "string" ? declared.version : undefined;
    if (target === "*") return version ? { range: version } : undefined;
    if (target === "^" || target === "~") return version ? { range: target + version } : undefined;
    return { range: target };
  }
  return { range: specifier };
}

/** The version an exact range pins, such as `3.5.44` for `3.5.44` or `=3.5.44`. */
export function exactVersion(range: string): string | null {
  return valid(range.trim(), { loose: true });
}

/** Offsets of `"name": "specifier"` inside the top-level `field` object of a package.json. */
export function manifestEntryRange(
  ctx: RuleContext,
  file: string,
  text: string,
  field: DependencyField,
  name: string,
): SourceRange {
  return (
    manifestPropertyRange(ctx, file, text, [field, name]) ??
    ctx.helpers.rangeFromOffsets(file, text, 0, 0)
  );
}

export function manifestPropertyRange(
  ctx: RuleContext,
  file: string,
  text: string,
  path: readonly (string | number)[],
  target: "property" | "value" = "property",
): SourceRange | undefined {
  const key = `package:manifest-source:${file}`;
  let program = ctx.cache.get<Program>(key);
  if (!program) {
    // The parentheses make the text one expression; every offset is one past the file's.
    program = parseScriptSync(file, `(${text}\n)`, { lang: "js", sourceType: "script" }).program;
    ctx.cache.set(key, program);
  }
  const statement = program.body.at(0);
  if (statement?.type !== "ExpressionStatement") return;
  let value: Node = unwrapExpression(statement.expression, TYPE_AND_PARENS);
  const range = (node: Node) =>
    ctx.helpers.rangeFromOffsets(file, text, node.start - 1, node.end - 1);
  for (const [index, name] of path.entries()) {
    const last = index === path.length - 1;
    if (typeof name === "number") {
      if (value.type !== "ArrayExpression") return;
      const element = value.elements.at(name);
      if (!element || element.type === "SpreadElement") return;
      if (last) return range(element);
      value = element;
      continue;
    }
    if (value.type !== "ObjectExpression") return;
    const property: ObjectProperty | undefined = value.properties.findLast(
      (member) =>
        member.type === "Property" && member.key.type === "Literal" && member.key.value === name,
    );
    if (property?.type !== "Property") return;
    if (last) return range(target === "value" ? property.value : property);
    value = property.value;
  }
}

/**
 * Packages that break when an app loads two copies: module-level state such as Vue's
 * provide/inject and reactivity, the active Pinia, Nuxt and Nitro app context, React's
 * dispatcher, or identity checks such as h3's error classes, Drizzle's `is()`, graphql-js
 * realm checks and Yjs constructor checks.
 */
const DEFAULT_SINGLETONS = [
  "vue",
  "vue-router",
  "pinia",
  "nuxt",
  "nitro",
  "h3",
  "vite",
  "react",
  "react-dom",
  "drizzle-orm",
  "graphql",
  "yjs",
];

/** Default singletons plus the rule's `singletons` option; `@scope/*` matches a whole scope. */
export function singletonMatcher(options: unknown): (name: string) => boolean {
  const configured =
    isRecord(options) && Array.isArray(options.singletons)
      ? options.singletons.filter((name): name is string => typeof name === "string")
      : [];
  const names = new Set([...DEFAULT_SINGLETONS, ...configured]);
  const scopes = [...names].filter((name) => name.endsWith("/*")).map((name) => name.slice(0, -1));
  return (name) => names.has(name) || scopes.some((scope) => name.startsWith(scope));
}

/** Context may include siblings, but diagnostics stay inside the requested run. */
export function inRunScope(item: WorkspaceManifest): boolean {
  return item.root !== ".." && !item.root.startsWith("../");
}

export type PackageManagerName = "pnpm" | "npm" | "yarn" | "bun";

const LOCKFILES: ReadonlyArray<readonly [file: string, manager: PackageManagerName]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];

const MANAGERS = new Set<string>(["pnpm", "npm", "yarn", "bun"]);

interface WorkspaceDeclaration {
  packageManager: unknown;
  hasPnpmMarker: boolean;
  pnpmPatterns: string[];
  npmPatterns: string[];
  npmExclusions: string[];
}

function owningWorkspace(ctx: RuleContext, packageRoot: string) {
  let canUsePnpm = !ctx.fs.exists(resolve(packageRoot, "pnpm-workspace.yaml"));
  for (let root = dirname(packageRoot); root !== packageRoot; root = dirname(root)) {
    const workspace = workspaceDeclaration(ctx, root);
    const member = relative(root, packageRoot);
    const pnpmMember =
      canUsePnpm &&
      workspace.pnpmPatterns.some(
        (pattern) => !pattern.startsWith("!") && matchesGlob(member, pattern),
      ) &&
      !workspace.pnpmPatterns.some(
        (pattern) => pattern.startsWith("!") && matchesGlob(member, pattern.slice(1)),
      );
    const npmMember =
      !member.split("/").includes("node_modules") &&
      workspace.npmPatterns.some((pattern) => matchesGlob(member, pattern)) &&
      !workspace.npmExclusions.some((pattern) => matchesGlob(member, pattern));
    const appliesTo = (manager: string) =>
      manager === "pnpm" ? pnpmMember : manager === "npm" ? npmMember : pnpmMember || npmMember;
    const declaration = workspace.packageManager;
    const manager = typeof declaration === "string" ? declaration.split("@", 1)[0] : "";
    if (appliesTo(manager)) {
      return { root, packageManager: declaration, appliesTo };
    }
    if (workspace.hasPnpmMarker) canUsePnpm = false;
    if (dirname(root) === root) break;
  }
}

function workspaceDeclaration(ctx: RuleContext, root: string): WorkspaceDeclaration {
  const key = `package:workspace-declaration:${root}`;
  const cached = ctx.cache.get<WorkspaceDeclaration>(key);
  if (cached) return cached;
  const manifest = readWorkspaceRecord(ctx.fs.readText(resolve(root, "package.json")), JSON.parse);
  const pnpmFile = resolve(root, "pnpm-workspace.yaml");
  const pnpm = readWorkspaceRecord(ctx.fs.readText(pnpmFile), parse);
  const npm = manifest?.workspaces;
  const pnpmPatterns = workspacePatterns(pnpm?.packages).map((pattern) =>
    pattern.replace(/^(!?)\.\//, "$1").replace(/\/+$/, ""),
  );
  const npmPatterns: string[] = [];
  let npmExclusions: string[] = [];
  for (const raw of workspacePatterns(isRecord(npm) ? npm.packages : npm)) {
    const negations = raw.match(/^!+/)?.[0].length ?? 0;
    const pattern = raw
      .slice(negations)
      .replace(/^\.?\/+/, "")
      .replace(/\/+$/, "");
    if (negations % 2 === 1) {
      npmExclusions.push(pattern);
    } else {
      npmExclusions = npmExclusions.filter((excluded) => !matchesGlob(pattern, excluded));
      npmPatterns.push(pattern.replace(/\\/g, "/"));
    }
  }
  const workspace = {
    packageManager: manifest?.packageManager,
    hasPnpmMarker: ctx.fs.exists(pnpmFile),
    pnpmPatterns,
    npmPatterns,
    npmExclusions,
  };
  ctx.cache.set(key, workspace);
  return workspace;
}

function workspacePatterns(value: unknown): string[] {
  return Array.isArray(value) &&
    value.every((pattern): pattern is string => typeof pattern === "string")
    ? value.filter(Boolean)
    : [];
}

function readWorkspaceRecord(text: string | undefined, parseText: (text: string) => unknown) {
  if (text === undefined) return undefined;
  try {
    const value = parseText(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The package manager a project declares: the `packageManager` field of the package or the
 * workspace root, else the one manager whose lockfile sits in either directory. `undefined` when
 * nothing is declared or the lockfiles disagree, so callers stay silent instead of guessing.
 */
export function declaredPackageManager(
  ctx: RuleContext,
  item: WorkspaceManifest,
): { name: PackageManagerName; version?: string; source: string } | undefined {
  const packageRoot = dirname(item.file);
  const workspace =
    item.manifest.packageManager === undefined ? owningWorkspace(ctx, packageRoot) : undefined;
  const declaration =
    item.manifest.packageManager === undefined
      ? workspace?.packageManager
      : item.manifest.packageManager;
  if (declaration !== undefined) {
    if (typeof declaration !== "string") return undefined;
    const separator = declaration.indexOf("@");
    const name = separator < 0 ? declaration : declaration.slice(0, separator);
    if (!MANAGERS.has(name)) return undefined;
    return {
      name: name as PackageManagerName,
      version: separator < 0 ? undefined : declaration.slice(separator + 1),
      source: `packageManager "${declaration}"`,
    };
  }
  const root = workspace?.root ?? packageRoot;
  const found = new Map<PackageManagerName, string>();
  for (const directory of new Set([packageRoot, root]))
    for (const [file, manager] of LOCKFILES)
      if (
        (directory === packageRoot || workspace?.appliesTo(manager)) &&
        ctx.fs.exists(resolve(directory, file)) &&
        !found.has(manager)
      )
        found.set(manager, relative(root, resolve(directory, file)));
  if (found.size !== 1) return undefined;
  const [[name, file]] = found;
  return { name, source: file };
}
