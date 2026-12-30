import { existsSync, readFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { Visitor } from "oxc-parser";
import { basename, dirname, extname, join, relative, resolve } from "pathe";
import { escapePath, globSync as globFiles } from "tinyglobby";
import { memberName } from "../ast.js";
import type { DoctorFramework, ProjectInfo, WorkspacePackage } from "../primitives.js";
import { isInsideOrSame } from "../project-paths.js";
import { detectPackageModule } from "./nuxt-module-inventory.js";
import { CASE_INSENSITIVE, ProjectFileWalk } from "./project-files.js";
import { declaredRuntimes } from "./runtime-packages.js";
import { analyzeScript, scopeDialect } from "./script-scope.js";
import { isRecord, isStringRecord } from "./utils.js";

/** Plain segments only: no glob syntax, dot segment, or empty segment. */
const LITERAL_PATH = /^[\w@-][\w@.-]*(?:\/[\w@-][\w@.-]*)*$/;

const LITERAL_IGNORES_CASE = CASE_INSENSITIVE && matchesGlob("a", "A");

const FRAMEWORK_PRECEDENCE: DoctorFramework[] = ["nuxt", "nitro", "vue", "vite"];

interface PackageManifest {
  name?: string;
  workspaces?: string[] | { packages?: string[] };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  scripts?: Record<string, string>;
  exports?: unknown;
}

/**
 * Project Inventory for the workspace root and every workspace package it declares through
 * `pnpm-workspace.yaml` or the `workspaces` field. The root is always the first entry.
 */
export async function detectWorkspacePackages(root: string): Promise<WorkspacePackage[]> {
  return withoutClientApps(root, await declaredWorkspacePackages(root));
}

/**
 * The same packages without reading every source file. Their framework and Nuxt integration are
 * final; `ssr` is what the manifest claims and `serverRender` is missing.
 */
export async function declaredWorkspacePackages(root: string): Promise<WorkspacePackage[]> {
  const manifest = readManifest(join(root, "package.json"));
  const rootPackage = describePackage(root, ".", manifest);
  const patterns = await workspacePatterns(root, manifest);
  if (!patterns.length) return [rootPackage];
  const include = patterns.filter((pattern) => !pattern.startsWith("!"));
  const isExcluded = createPackageExclusion(
    patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => pattern.slice(1)),
  );
  const roots = new Set<string>();
  for await (const file of glob(
    include.map((pattern) => `${pattern.replace(/\/+$/, "")}/package.json`),
    { cwd: root, exclude: (entry) => basename(String(entry)) === "node_modules" },
  )) {
    const packageRoot = dirname(relative(root, resolve(root, String(file))));
    if (packageRoot === "." || packageRoot.startsWith("..")) continue;
    if (isExcluded(packageRoot)) continue;
    roots.add(packageRoot);
  }
  return [
    rootPackage,
    ...[...roots]
      .sort()
      .map((packageRoot) =>
        describePackage(
          join(root, packageRoot),
          packageRoot,
          readManifest(join(root, packageRoot, "package.json")),
        ),
      ),
  ];
}

/**
 * `path.matchesGlob` can evict compiled patterns from its cache. A pattern without glob syntax can only
 * match its own path, so it is looked up instead of being tried against every package.
 */
function createPackageExclusion(patterns: string[]): (packageRoot: string) => boolean {
  const pathKey = (path: string) => (LITERAL_IGNORES_CASE ? path.toLowerCase() : path);
  const literals = new Map<string, string>();
  const globs: string[] = [];
  for (const pattern of patterns) {
    if (LITERAL_PATH.test(pattern)) literals.set(pathKey(pattern), pattern);
    else globs.push(pattern);
  }
  return (packageRoot) => {
    const literal = literals.get(pathKey(packageRoot));
    return (
      (literal !== undefined && matchesGlob(packageRoot, literal)) ||
      globs.some((pattern) => matchesGlob(packageRoot, pattern))
    );
  };
}

/**
 * Records which packages render Vue on a server themselves, and drops server-rendering evidence
 * from packages that mount their own browser app. Such a package renders on the server only in the
 * VitePress or VuePress site it keeps beside the app, such as a `docs` folder.
 */
function withoutClientApps(root: string, packages: WorkspacePackage[]): WorkspacePackage[] {
  for (const item of packages) {
    if (item.framework === "nuxt") continue;
    const manifest = readManifest(join(root, item.root, "package.json"));
    const renderer = manifestRenderReason(manifest, false);
    if (!item.ssr && !renderer && !shipsVue(manifest) && item.framework !== "nitro") continue;
    const { mounts, rendererModule, sites } = appSources(root, item.root, packages, manifest);
    if (rendererModule) {
      const reason = `its source renders Vue with ${rendererModule}`;
      item.serverRender = { reason };
      item.ssr ??= reason;
      continue;
    }
    if (!mounts) {
      if (renderer) item.serverRender = { reason: renderer };
      continue;
    }
    delete item.ssr;
    if (sites.length)
      item.serverRender = {
        reason: `it sits in a ${[...new Set(sites.map(({ tool }) => tool))].join(" or ")} site, which renders on the server`,
        directories: [
          ...new Set(sites.map(({ directory }) => relative(root, directory) || ".")),
        ].sort(),
      };
  }
  return packages;
}

/**
 * The frameworks whose Rule Packs a workspace package activates. A Nuxt integration ships Vue
 * components, Nitro handlers and module code into Nuxt apps, so it activates what a Nuxt app does.
 */
export function packageFrameworks(item: WorkspacePackage): DoctorFramework[] {
  return item.nuxtIntegration ? [item.framework, "nuxt"] : [item.framework];
}

export function workspaceFramework(packages: readonly WorkspacePackage[]): DoctorFramework {
  const frameworks = new Set(packages.map((item) => item.framework));
  return FRAMEWORK_PRECEDENCE.find((framework) => frameworks.has(framework)) ?? "vite";
}

/**
 * The Nuxt workspace package that owns the run's `project.nuxt`: the root when it is a Nuxt app,
 * otherwise the only Nuxt workspace package. Several nested Nuxt apps have no single owner, so
 * each one keeps its own Nuxt Project Inventory.
 */
export function nuxtInventoryOwner(
  packages: readonly WorkspacePackage[],
): WorkspacePackage | undefined {
  const nuxtPackages = packages.filter((item) => item.framework === "nuxt");
  return (
    nuxtPackages.find((item) => item.root === ".") ??
    (nuxtPackages.length === 1 ? nuxtPackages[0] : undefined)
  );
}

/**
 * The package root that owns the run's `project.nuxt`. An explicit Nuxt run with several nested
 * Nuxt apps treats the workspace root as the owner.
 */
export function nuxtOwnerRoot(
  packages: readonly WorkspacePackage[],
  framework: DoctorFramework,
  requested: "auto" | DoctorFramework = "auto",
): string | undefined {
  if (framework !== "nuxt") return undefined;
  return nuxtInventoryOwner(packages)?.root ?? (requested === "nuxt" ? "." : undefined);
}

/** The package whose `package.json` resolves the run framework's runtime graph. */
export function runtimeGraphPackage(
  packages: readonly WorkspacePackage[],
  framework: DoctorFramework,
): WorkspacePackage | undefined {
  return (
    packages.find((item) => item.root === "." && item.framework === framework) ??
    packages.find((item) => item.framework === framework)
  );
}

/** Longest workspace package root that contains `relativePath`, or `.` for the workspace root. */
export function owningWorkspacePackage(
  packages: readonly Pick<WorkspacePackage, "root">[],
  relativePath: string,
): string {
  let owner = "";
  for (const { root } of packages) {
    if (root === "." || root.length <= owner.length) continue;
    if (relativePath === root || relativePath.startsWith(`${root}/`)) owner = root;
  }
  return owner || ".";
}

const fileOwners = new WeakMap<readonly WorkspacePackage[], Map<string, string>>();

/**
 * The root of the workspace package that owns `file`, an absolute path. Rules that run once per
 * package ask for the same files every time, so each file is looked up once per Doctor Run.
 */
export function workspacePackageOfFile(project: ProjectInfo, file: string): string {
  const packages = project.workspacePackages;
  if (!packages) return ".";
  let owners = fileOwners.get(packages);
  if (!owners) fileOwners.set(packages, (owners = new Map()));
  let owner = owners.get(file);
  if (owner === undefined) {
    owner = owningWorkspacePackage(packages, relative(project.root, file));
    owners.set(file, owner);
  }
  return owner;
}

function describePackage(
  directory: string,
  root: string,
  manifest: PackageManifest | null,
): WorkspacePackage {
  const packages = {
    ...manifest?.dependencies,
    ...manifest?.optionalDependencies,
    ...manifest?.devDependencies,
  };
  const framework = detectPackageFramework(directory, manifest, packages);
  const runtimes = declaredRuntimes(manifest, join(directory, "package.json"));
  const nuxtIntegration = framework !== "nuxt" && shipsNuxtModule(manifest, packages);
  const ssr =
    framework === "nuxt" || !shipsVue(manifest)
      ? undefined
      : (manifestSsrEvidence(manifest) ??
        (nuxtIntegration
          ? "it ships a Nuxt module, and Nuxt server-renders components by default"
          : undefined));
  return {
    root,
    ...(manifest?.name ? { name: manifest.name } : {}),
    framework,
    ...(nuxtIntegration ? { nuxtIntegration: true } : {}),
    packages,
    ...(runtimes.length ? { declaredRuntimes: runtimes } : {}),
    ...(ssr ? { ssr } : {}),
  };
}

const SSR_RENDERERS =
  /^(vitepress|vuepress|@vuepress\/.*|@vue\/server-renderer|vite-ssg|vite-plugin-ssr|vike|nuxt)$/;
const SSR_SCRIPTS = /\b(vitepress|vuepress|vite-ssg|vike|vite\s+build\s+--ssr)\b/;
const SITE_TOOLS = ["vitepress", "vuepress"] as const;

/**
 * Why a package's own manifest says its Vue components render on a server: an SSR renderer or
 * framework among its dependencies or scripts, a `./nuxt` export, or a `nuxt` peer. A Nuxt app
 * server-renders its components by default, so a library built for Nuxt is server-rendered too.
 */
function manifestSsrEvidence(manifest: PackageManifest | null): string | undefined {
  if (!manifest) return undefined;
  const exports = manifest.exports;
  if (isRecord(exports) && "./nuxt" in exports)
    return "its package.json exports ./nuxt, and Nuxt server-renders components by default";
  if (manifest.peerDependencies?.nuxt)
    return "it declares a nuxt peer dependency, and Nuxt server-renders components by default";
  return manifestRenderReason(manifest, true);
}

function rendererDependencies(manifest: PackageManifest | null): string[] {
  return (["dependencies", "optionalDependencies", "devDependencies"] as const).flatMap((key) =>
    Object.keys(manifest?.[key] ?? {}).filter((name) => SSR_RENDERERS.test(name)),
  );
}

/** A Nuxt dependency by itself is library evidence; Nuxt apps have their own inventory. */
function manifestRenderReason(
  manifest: PackageManifest | null,
  includeNuxt: boolean,
): string | undefined {
  const name = rendererDependencies(manifest).find((item) => includeNuxt || item !== "nuxt");
  if (name) return `it depends on ${name}`;
  const script = Object.values(manifest?.scripts ?? {})
    .map((item) => SSR_SCRIPTS.exec(item)?.[1])
    .find(Boolean);
  return script ? `a package script runs ${script}` : undefined;
}

function shipsVue(manifest: PackageManifest | null): boolean {
  return (
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const
  ).some((key) => Boolean(manifest?.[key]?.vue));
}

const APP_SOURCE = new RegExp(String.raw`\.(?:[cm]?[jt]s|[jt]sx)$`, CASE_INSENSITIVE ? "i" : "");
const TEST_SOURCE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const VUE_RENDER_MODULES = new Set(["vue/server-renderer", "@vue/server-renderer"]);
const VUE_RENDER_CALLS = new Set([
  "renderToString",
  "renderToWebStream",
  "renderToNodeStream",
  "renderToSimpleStream",
  "pipeToWebWritable",
  "pipeToNodeWritable",
]);
const NON_APP_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "examples",
  "playground",
  "scripts",
]);

/**
 * Whether the package mounts its own browser app with `createApp(...).mount()` and never renders
 * Vue on a server. Its components are built for that app, so a `./nuxt` export or a Nuxt consumer
 * says nothing about how they render.
 */
function mountsClientApp(
  root: string,
  packageRoot: string,
  packages: readonly WorkspacePackage[],
): boolean {
  const { mounts, rendererModule } = appSources(root, packageRoot, packages);
  return mounts && !rendererModule;
}

interface AppSources {
  mounts: boolean;
  rendererModule?: string;
  sites: SiteDirectory[];
}

const appSourceCache = new WeakMap<readonly WorkspacePackage[], Map<string, AppSources>>();

function appSources(
  root: string,
  packageRoot: string,
  packages: readonly WorkspacePackage[],
  manifest?: PackageManifest | null,
): AppSources {
  let cache = appSourceCache.get(packages);
  if (!cache) appSourceCache.set(packages, (cache = new Map()));
  let sources = cache.get(packageRoot);
  if (!sources) {
    sources = scanAppSources(
      root,
      packageRoot,
      packages,
      manifest === undefined ? readManifest(join(root, packageRoot, "package.json")) : manifest,
    );
    cache.set(packageRoot, sources);
  }
  return sources;
}

/** One directory walk: a glob would match every entry once per extension. */
function* appSourceFiles(directory: string, nested: ReadonlySet<string>): Generator<string> {
  const isSource = (name: string) => APP_SOURCE.test(name) && !TEST_SOURCE.test(name);
  const isNested = (path: string) => nested.has(resolve(directory, path));
  const walk = new ProjectFileWalk(
    directory,
    (path, name) => NON_APP_DIRECTORIES.has(name) || TEST_SOURCE.test(name) || isNested(path),
  );
  for (const { path, name, kind } of walk.entries()) {
    if (!isSource(name)) continue;
    if (kind === "file") yield path;
    // `fs.glob` steps one level into a symlinked directory named like a source file, for files
    // with that same extension.
    if (kind === "symlinked-directory" && !isNested(path))
      for (const child of walk.children(path))
        if (isSource(child) && extname(child) === extname(name)) yield `${path}/${child}`;
  }
}

function scanAppSources(
  root: string,
  packageRoot: string,
  packages: readonly WorkspacePackage[],
  manifest: PackageManifest | null,
): AppSources {
  const directory = join(root, packageRoot);
  const nested = nestedPackageDirectories(root, packageRoot, packages);
  const sites = siteDirectories(directory, nested, manifest);
  let mounts = false;
  for (const file of appSourceFiles(directory, nested)) {
    const absolute = join(directory, file);
    let text: string;
    try {
      text = readFileSync(absolute, "utf8");
    } catch {
      continue;
    }
    if (
      text.includes("vue/server-renderer") &&
      !sites.some((site) => isInsideOrSame(absolute, site.directory))
    ) {
      const rendererModule = vueRenderCall(file, text);
      if (rendererModule) return { mounts, rendererModule, sites };
    }
    if (!mounts && text.includes("createApp")) {
      const code = text.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/.*$/gm, "$1");
      mounts = /\bcreateApp\s*\(/.test(code) && /\.mount\s*\(/.test(code);
    }
  }
  return { mounts, sites };
}

function vueRenderCall(file: string, text: string): string | undefined {
  const scope = analyzeScript(text, scopeDialect(file));
  if (!scope) return undefined;
  let rendererModule: string | undefined;
  new Visitor({
    CallExpression({ callee }) {
      const target = callee.type === "MemberExpression" ? callee.object : callee;
      if (target.type !== "Identifier") return;
      const binding = scope.references.get(target)?.resolved?.defs[0];
      if (binding?.type !== "ImportBinding" || binding.parent.type !== "ImportDeclaration") return;
      const source = binding.parent.source.value;
      if (!VUE_RENDER_MODULES.has(source)) return;
      const imported = binding.node.type === "ImportSpecifier" ? binding.node.imported : undefined;
      const name =
        callee.type === "Identifier" && imported
          ? imported.type === "Identifier"
            ? imported.name
            : imported.value
          : binding.node.type === "ImportNamespaceSpecifier"
            ? memberName(callee)
            : undefined;
      if (typeof name === "string" && VUE_RENDER_CALLS.has(name)) rendererModule = source;
    },
  }).visit(scope.ast);
  return rendererModule;
}

/** Workspace packages nested in this one, such as every package under the workspace root. */
function nestedPackageDirectories(
  root: string,
  packageRoot: string,
  packages: readonly WorkspacePackage[],
): Set<string> {
  return new Set(
    packages
      .filter(
        (item) =>
          item.root !== packageRoot &&
          (packageRoot === "." || item.root.startsWith(`${packageRoot}/`)),
      )
      .map((item) => join(root, item.root)),
  );
}

type SiteDirectory = { tool: (typeof SITE_TOOLS)[number]; directory: string };

/** Absolute site directories identified by their config or a literal build target. */
function siteDirectories(
  directory: string,
  nestedPackages: ReadonlySet<string>,
  manifest: PackageManifest | null,
): SiteDirectory[] {
  const dependencies = rendererDependencies(manifest);
  const scripts = Object.values(manifest?.scripts ?? {});
  const nested = [...nestedPackages];
  return SITE_TOOLS.flatMap((tool) => {
    const command = new RegExp(
      String.raw`(?:^|[;&|])\s*(?:pnpm (?:exec )?|npx |yarn )?${tool}\s+build\s+` +
        String.raw`(?:"([^"$\x60\\]+)"|'([^']+)'|([^\s;&|$\x60<>"'\\*?\[\]{}()~]+))(?=$|[\s;&|<>])`,
      "g",
    );
    const targets = scripts.flatMap((script) =>
      [...script.matchAll(command)].flatMap((match) => {
        const target = match.slice(1).find(Boolean);
        if (!target || target.startsWith("-")) return [];
        const absolute = resolve(directory, target);
        return isInsideOrSame(absolute, directory) &&
          !nested.some((item) => isInsideOrSame(absolute, item))
          ? [absolute]
          : [];
      }),
    );
    const declared = dependencies.some(
      (name) => name === tool || (tool === "vuepress" && name.startsWith("@vuepress/")),
    );
    const configs =
      declared || targets.length
        ? globFiles(`**/.${tool}/config.*`, {
            cwd: directory,
            dot: true,
            ignore: [
              "**/node_modules/**",
              ...nested.map((item) => `${escapePath(relative(directory, item))}/**`),
            ],
          })
        : [];
    return [...targets, ...configs.map((config) => dirname(dirname(join(directory, config))))].map(
      (site) => ({ tool, directory: site }),
    );
  });
}

/**
 * Marks workspace packages that a server-rendered package depends on, directly or through other
 * workspace packages, as server-rendered too: their components and composables run inside that
 * package's SSR render. Only packages that ship Vue code take part. A Nuxt app bundles its devDependencies, a library only its runtime ones.
 * `serverRenders` says whether a Nuxt package renders on the server.
 */
export function addConsumerSsrEvidence(
  root: string,
  packages: readonly WorkspacePackage[],
  serverRenders: (item: WorkspacePackage) => boolean,
): void {
  const byName = new Map(
    packages.flatMap((item) => (item.name ? [[item.name, item] as const] : [])),
  );
  const queue = packages.filter((item) =>
    item.framework === "nuxt" ? serverRenders(item) : item.ssr !== undefined,
  );
  for (let index = 0; index < queue.length; index++) {
    const consumer = queue[index];
    const manifest =
      consumer.framework === "nuxt"
        ? null
        : readManifest(join(root, consumer.root, "package.json"));
    const names =
      consumer.framework === "nuxt"
        ? Object.keys(consumer.packages)
        : [
            ...Object.keys(manifest?.dependencies ?? {}),
            ...Object.keys(manifest?.optionalDependencies ?? {}),
            ...Object.keys(manifest?.peerDependencies ?? {}),
          ];
    for (const name of names) {
      const dependency = byName.get(name);
      if (!dependency || dependency === consumer || dependency.framework === "nuxt") continue;
      if (dependency.ssr !== undefined) continue;
      if (
        !shipsVue(readManifest(join(root, dependency.root, "package.json"))) ||
        mountsClientApp(root, dependency.root, packages)
      )
        continue;
      dependency.ssr =
        consumer.framework === "nuxt"
          ? `the Nuxt app ${consumer.root} depends on it`
          : `the server-rendered package ${consumer.root} depends on it`;
      queue.push(dependency);
    }
  }
}

function detectPackageFramework(
  directory: string,
  manifest: PackageManifest | null,
  packages: Record<string, string | undefined>,
): DoctorFramework {
  if (isNuxtApp(directory, manifest, packages)) return "nuxt";
  if (
    (packages.nuxt || packages["@nuxt/kit"] || packages["@nuxt/module-builder"]) &&
    detectPackageModule(directory)
  )
    return "nuxt";
  if (packages.nitro || packages.nitropack || hasConfig(directory, "nitro.config")) return "nitro";
  if (
    packages.vue ||
    existsSync(join(directory, "src/App.vue")) ||
    existsSync(join(directory, "app.vue"))
  ) {
    return "vue";
  }
  return "vite";
}

/**
 * A Nuxt app or layer: a `nuxt.config`, the Doctor manifest Nuxt writes, a runtime `nuxt`
 * dependency, or the app entry Nuxt renders. Packages that ship a Nuxt module keep `nuxt` in
 * devDependencies to build and test against it, which says nothing about their own code.
 * A Nuxt module package is Nuxt too, so the module-authoring Rules read its module definition.
 */
function isNuxtApp(
  directory: string,
  manifest: PackageManifest | null,
  packages: Record<string, string | undefined>,
): boolean {
  if (hasConfig(directory, "nuxt.config")) return true;
  if (existsSync(join(directory, ".nuxt/doctor.manifest.json"))) return true;
  if (!packages.nuxt) return false;
  if (manifest?.dependencies?.nuxt || manifest?.optionalDependencies?.nuxt) return true;
  return ["app.vue", "pages", "app/app.vue", "app/pages"].some((entry) =>
    existsSync(join(directory, entry)),
  );
}

function shipsNuxtModule(
  manifest: PackageManifest | null,
  packages: Record<string, string | undefined>,
): boolean {
  if (packages["@nuxt/kit"]) return true;
  const exports = manifest?.exports;
  return isRecord(exports) && "./nuxt" in exports;
}

export function hasConfig(directory: string, basename: string): boolean {
  return [".ts", ".mts", ".js", ".mjs", ".cjs"].some((extension) =>
    existsSync(join(directory, basename + extension)),
  );
}

async function workspacePatterns(
  root: string,
  manifest: PackageManifest | null,
): Promise<string[]> {
  if (existsSync(join(root, "pnpm-workspace.yaml"))) {
    return readPnpmWorkspacePatterns(root);
  }
  const declared = Array.isArray(manifest?.workspaces)
    ? manifest.workspaces
    : (manifest?.workspaces?.packages ?? []);
  return declared.filter(
    (pattern): pattern is string => typeof pattern === "string" && pattern.length > 0,
  );
}

async function readPnpmWorkspacePatterns(root: string): Promise<string[]> {
  try {
    const { parse } = await import("yaml");
    const value: unknown = parse(readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"));
    if (!isRecord(value) || !Array.isArray(value.packages)) return [];
    return value.packages.filter(
      (pattern): pattern is string => typeof pattern === "string" && pattern.length > 0,
    );
  } catch {
    return [];
  }
}

export function readManifest(file: string): PackageManifest | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(value)) return null;
    const manifest: PackageManifest = {};
    if (typeof value.name === "string") manifest.name = value.name;
    if (value.exports !== undefined) manifest.exports = value.exports;
    if (
      Array.isArray(value.workspaces) &&
      value.workspaces.every((item) => typeof item === "string")
    ) {
      manifest.workspaces = value.workspaces;
    } else if (isRecord(value.workspaces) && Array.isArray(value.workspaces.packages)) {
      const packages = value.workspaces.packages;
      if (packages.every((item) => typeof item === "string")) {
        manifest.workspaces = { packages };
      }
    }
    if (isRecord(value.scripts)) {
      manifest.scripts = Object.fromEntries(
        Object.entries(value.scripts).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    }
    for (const key of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ] as const) {
      const dependencies = value[key];
      if (isStringRecord(dependencies)) manifest[key] = dependencies;
    }
    if (isRecord(value.peerDependenciesMeta)) {
      manifest.peerDependenciesMeta = Object.fromEntries(
        Object.entries(value.peerDependenciesMeta).map(([name, meta]) => [
          name,
          { optional: isRecord(meta) && meta.optional === true },
        ]),
      );
    }
    return manifest;
  } catch {
    return null;
  }
}
