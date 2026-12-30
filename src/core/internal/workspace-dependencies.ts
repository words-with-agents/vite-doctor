// Package manifests, specifiers and package entry points behind the workspace dead-code rules.
import { isAbsolute } from "node:path";
import { isBuiltin } from "node:module";
import { basename, dirname, relative, resolve } from "pathe";
import type { FileFacts, RuleFileSystem } from "../primitives.js";
import type { ScanSession } from "./scan-session.js";
import { isRecord } from "./utils.js";

export interface PackageDependencyFacts {
  all: Set<string>;
  runtime: Set<string>;
  foreignRoots: Set<string>;
  entryFiles: Set<string>;
}

export function readPackageDeps(
  root: string,
  inventoryPaths: readonly string[],
  fs: RuleFileSystem,
): PackageDependencyFacts {
  const all = new Set<string>();
  const runtime = new Set<string>();
  const foreignRoots = new Set<string>();
  const entryFiles = new Set<string>();
  const entries = createPackageEntryResolver(inventoryPaths, fs);
  for (const file of findPackageJsonFiles(root, fs)) {
    try {
      const json = JSON.parse(fs.readText(file) ?? "");
      const packageRoot = dirname(file);
      for (const dep of Object.keys(json.dependencies ?? {})) {
        all.add(dep);
        runtime.add(dep);
      }
      for (const dep of Object.keys(json.optionalDependencies ?? {})) {
        all.add(dep);
        runtime.add(dep);
      }
      for (const dep of Object.keys(json.devDependencies ?? {})) all.add(dep);
      for (const dep of Object.keys(json.peerDependencies ?? {})) all.add(dep);
      const names = new Set(allPackageNames(json));
      if (
        names.has("next") ||
        names.has("@sveltejs/kit") ||
        names.has("svelte") ||
        names.has("solid-js") ||
        names.has("@solidjs/start") ||
        names.has("@tanstack/start") ||
        names.has("@tanstack/react-start") ||
        names.has("react-router") ||
        names.has("@react-router/dev")
      ) {
        foreignRoots.add(relative(root, packageRoot));
      }
      for (const entry of packageEntryCandidates(root, packageRoot, json, entries))
        entryFiles.add(entry);
    } catch {
      continue;
    }
  }
  return { all, runtime, foreignRoots, entryFiles };
}

function findPackageJsonFiles(root: string, fs: RuleFileSystem): string[] {
  const files: string[] = [];
  const ignored = new Set([
    "node_modules",
    ".git",
    ".nuxt",
    ".next",
    ".output",
    "dist",
    "coverage",
  ]);
  const visit = (dir: string, depth: number) => {
    if (depth > 5) return;
    for (const entry of fs.readDir(dir) ?? []) {
      if (ignored.has(entry.name)) continue;
      const absolute = resolve(dir, entry.name);
      if (entry.isFile() && entry.name === "package.json") files.push(absolute);
      if (entry.isDirectory()) visit(absolute, depth + 1);
    }
  };
  if (fs.stat(root)?.isDirectory()) visit(root, 0);
  return files;
}

export function packageNameFromSpecifier(specifier: string): string {
  if (specifier.startsWith("@")) return specifier.split("/").slice(0, 2).join("/");
  return specifier.split("/")[0];
}

export function isLocalSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith(".") ||
    specifier.startsWith("~/") ||
    specifier.startsWith("@/") ||
    specifier.startsWith("~~/") ||
    specifier.startsWith("@@/")
  );
}

export function isNodeBuiltin(name: string): boolean {
  return name.startsWith("node:") || isBuiltin(name);
}

export function isLikelyTestOrConfig(relativePath: string): boolean {
  return /(^|\/)(test|tests|fixtures|__tests__)\/|\.config\.|package\.json$/.test(relativePath);
}

export function isGeneratedOrAssetImport(specifier: string): boolean {
  const clean = specifier.split("?")[0] ?? specifier;
  return (
    /(^|\/)(\.nuxt|\.next|generated|dist|coverage)\//.test(clean) ||
    /\.(css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|json)$/.test(clean)
  );
}

function allPackageNames(json: Record<string, unknown>): string[] {
  return [
    ...objectKeys(json.dependencies),
    ...objectKeys(json.optionalDependencies),
    ...objectKeys(json.devDependencies),
    ...objectKeys(json.peerDependencies),
  ];
}

function objectKeys(value: unknown): string[] {
  return value && typeof value === "object" ? Object.keys(value) : [];
}

interface PackageEntryResolver {
  exists(path: string): boolean;
  inventoriedFiles(): Set<string>;
  inventoriedFilesIn(path: string): readonly string[];
  sourceCandidates(packageRoot: string, entry: string): string[];
}

// Monorepo export maps expand into thousands of candidate paths, most under an unbuilt dist/ or
// below a file (`src/index.ts/index.ts`). Checking each parent directory once lets those misses
// skip the filesystem.
function createPackageEntryResolver(
  inventoryPaths: readonly string[],
  fs: RuleFileSystem,
): PackageEntryResolver {
  let inventoriedFiles: Set<string> | undefined;
  let filesByDirectory: Map<string, string[]> | undefined;
  const directories = new Map<string, boolean>();
  const byEntry = new Map<string, string[]>();
  const byTarget = new Map<string, string[]>();
  const mayContainFiles = (directory: string): boolean => {
    let result = directories.get(directory);
    if (result === undefined) {
      const parent = dirname(directory);
      result = parent === directory || mayContainFiles(parent);
      if (result) {
        result = fs.stat(directory)?.isDirectory() ?? false;
      }
      directories.set(directory, result);
    }
    return result;
  };
  const fileExists = (file: string) => mayContainFiles(dirname(file)) && fs.exists(file);
  const existingCandidates = (packageRoot: string, file: string) => {
    const key = `${packageRoot}\0${file}`;
    let files = byTarget.get(key);
    if (!files) {
      const path = relative(packageRoot, file);
      const prefix = `${packageRoot}/`;
      // A normalized path below the package only gains extensions or `/index.*`, so joining
      // matches `resolve` without paying for it on every candidate.
      const joinable = path !== "" && file === prefix + path;
      files = importCandidates(path)
        .map((item) => (joinable ? prefix + item : resolve(packageRoot, item)))
        .filter(fileExists);
      byTarget.set(key, files);
    }
    return files;
  };
  const inventory = () =>
    (inventoriedFiles ??= new Set(inventoryPaths.map((file) => resolve(file))));
  return {
    exists: (path) => fs.exists(path),
    inventoriedFiles: inventory,
    inventoriedFilesIn(path) {
      if (inventory().has(path)) return [path];
      filesByDirectory ??= groupByAncestor(inventory());
      return filesByDirectory.get(path) ?? [];
    },
    sourceCandidates(packageRoot, entry) {
      if (!entry || entry.startsWith("#")) return [];
      const key = `${packageRoot}\0${entry}`;
      let files = byEntry.get(key);
      if (!files) {
        const clean = entry.replace(/^\.\//, "");
        const src = clean
          .replace(/^dist\//, "src/")
          .replace(/\.d\.[cm]?ts$/, ".ts")
          .replace(/\.[cm]?js$/, ".ts")
          .replace(/\.mjs$/, ".ts")
          .replace(/\.cjs$/, ".ts");
        files = [
          ...existingCandidates(packageRoot, resolve(packageRoot, clean)),
          ...existingCandidates(packageRoot, resolve(packageRoot, src)),
        ];
        byEntry.set(key, files);
      }
      return files;
    },
  };
}

/** Lists the files at any depth below each directory, in their original order. */
function groupByAncestor(files: Iterable<string>): Map<string, string[]> {
  const byDirectory = new Map<string, string[]>();
  const ancestorLists = new Map<string, string[][]>();
  const listsFor = (directory: string): string[][] => {
    let lists = ancestorLists.get(directory);
    if (!lists) {
      const own: string[] = [];
      const parent = dirname(directory);
      lists = parent === directory ? [own] : [own, ...listsFor(parent)];
      byDirectory.set(directory, own);
      ancestorLists.set(directory, lists);
    }
    return lists;
  };
  for (const file of files) for (const list of listsFor(dirname(file))) list.push(file);
  return byDirectory;
}

function packageEntryCandidates(
  root: string,
  packageRoot: string,
  json: Record<string, unknown>,
  entries: PackageEntryResolver,
): string[] {
  const candidates = new Set<string>();
  const binEntries =
    typeof json.bin === "string"
      ? [json.bin]
      : json.bin && typeof json.bin === "object" && !Array.isArray(json.bin)
        ? Object.values(json.bin)
        : [];
  for (const value of [json.main, json.module, json.types, json.typings, ...binEntries]) {
    if (typeof value !== "string") continue;
    for (const file of entries.sourceCandidates(packageRoot, value)) candidates.add(file);
  }
  const directories = isRecord(json.directories) ? json.directories : undefined;
  if (!json.bin && typeof directories?.bin === "string" && directories.bin) {
    const binRoot = resolve(packageRoot, directories.bin);
    if (isPathInside(packageRoot, binRoot)) {
      const inventoriedFiles = entries.inventoriedFiles();
      for (const file of entries.inventoriedFilesIn(binRoot)) {
        const path = relative(packageRoot, file);
        for (const candidate of entries.sourceCandidates(packageRoot, path)) {
          if (inventoriedFiles.has(candidate)) candidates.add(candidate);
        }
      }
    }
  }
  collectPackageExportEntries(packageRoot, json.exports, candidates, entries);
  for (const standard of ["src/index.ts", "src/module.ts", "src/preview.ts"]) {
    const absolute = resolve(packageRoot, standard);
    if (entries.exists(absolute)) candidates.add(absolute);
  }
  return [...candidates].filter((file) => isPathInside(root, file));
}

function isPathInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));
  return (
    path === "" ||
    (!isAbsolute(path) &&
      path !== ".." &&
      !path.startsWith("../") &&
      !path.startsWith("..\\") &&
      !path.startsWith("/") &&
      !path.startsWith("\\"))
  );
}

function collectPackageExportEntries(
  packageRoot: string,
  value: unknown,
  candidates: Set<string>,
  entries: PackageEntryResolver,
): void {
  if (typeof value === "string") {
    for (const file of entries.sourceCandidates(packageRoot, value)) candidates.add(file);
    return;
  }
  if (!value || typeof value !== "object") return;
  const items: unknown[] = Object.values(value);
  for (const item of items) {
    collectPackageExportEntries(packageRoot, item, candidates, entries);
  }
}

export function isLikelyForeignFrameworkFile(
  session: ScanSession,
  relativePath: string,
  deps: PackageDependencyFacts,
): boolean {
  for (const root of deps.foreignRoots) {
    if (root && (relativePath === root || relativePath.startsWith(`${root}/`))) return true;
  }
  return (
    relativePath === "next-env.d.ts" ||
    /(^|\/)examples\/(?:browser|vite|solidstart|tanstack-start|react-router|sveltekit|nextjs)\//.test(
      relativePath,
    ) ||
    /(^|\/)next\.config\.[cm]?[jt]s$/.test(relativePath) ||
    /(^|\/)(?:proxy|instrumentation|middleware)\.[jt]s$/.test(relativePath) ||
    /(^|\/)app\/actions\.[jt]sx?$/.test(relativePath) ||
    /(^|\/)app\/(?:layout|page|loading|not-found|error|global-error|template)\.[jt]sx?$/.test(
      relativePath,
    ) ||
    /(^|\/)app\/.+\/route\.[jt]s$/.test(relativePath)
  );
}

export function isIgnoredDependencyForUnusedReport(dep: string): boolean {
  return (
    dep.startsWith("@types/") ||
    dep.startsWith("@iconify-json/") ||
    /^(typescript|vue-tsc|vite|vitest|eslint|prettier|tsx|ts-node|jiti)$/.test(dep) ||
    /^(vue|h3)$/.test(dep) ||
    dep.startsWith("@libsql/") ||
    /^@nuxt\/(?:cli|kit|schema|fonts)$/.test(dep)
  );
}

export function isTypeSurfaceFile(relativePath: string): boolean {
  return /\.d\.[cm]?ts$/.test(relativePath) || /(^|\/)(types|shared\/types)\//.test(relativePath);
}

export function importCandidates(base: string): string[] {
  const clean = base.replace(/^\.\//, "");
  const outputExtension = clean.match(/\.(?:js|jsx|mjs|cjs)$/)?.[0];
  const sourceCandidates = outputExtension
    ? [
        clean.slice(0, -outputExtension.length) + outputExtension.replace("js", "ts"),
        ...(outputExtension === ".js" ? [clean.slice(0, -3) + ".tsx"] : []),
      ]
    : [];
  const exts = [
    ".ts",
    ".tsx",
    ".d.ts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".json",
    ".vue",
    "/index.ts",
    "/index.d.ts",
    "/index.js",
    "/index.json",
    "/index.vue",
  ];
  return [clean, ...sourceCandidates, ...exts.map((ext) => `${clean}${ext}`)];
}

export interface UnusedDevDependency {
  manifest: string;
  name: string;
}

type ImportingFile = Pick<FileFacts, "path" | "imports" | "reExports" | "dynamicImports">;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "peerDependenciesMeta",
  "overrides",
  "resolutions",
  "dependenciesMeta",
] as const;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".nuxt",
  ".next",
  ".output",
  "dist",
  "coverage",
  ".vite-doctor",
  ".turbo",
  ".cache",
]);
const CONSUMER_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html|json[c5]?|ya?ml|toml|sh|bash|css|scss)$/;
const LOCKFILE = /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/;
const NAME_TOKEN = /@?[\w~][\w.~-]*(?:\/[\w.~-]+)*/g;
const LOADED_BY_NAME =
  /(?:^|\/)(?:eslint-(?:plugin|config)|prettier-plugin|babel-(?:plugin|preset)|stylelint-)|^@types\//;
const NITRO_TOOLS = ["wrangler", "miniflare", "@cloudflare/workers-types"];
const NUXTHUB_TOOLS = ["drizzle-kit", "chokidar"];
/** With more open names than this, tokenizing a text costs less than searching it for each name. */
const MAX_NAME_SEARCHES = 8;

/**
 * devDependencies that no file of the project mentions: not as a specifier, in a script, a
 * workflow, or a config file. Only judge manifests with all required dependencies installed: their
 * binaries and peers count as consumers, alongside installed optional peers and known toolchains.
 */
export function readUnusedDevDependencies(
  root: string,
  fs: RuleFileSystem,
  facts: readonly ImportingFile[],
): UnusedDevDependency[] {
  const manifests = new Map<string, Record<string, unknown>>();
  const declared = new Set<string>();
  for (const file of findPackageJsonFiles(root, fs)) {
    const json = fs.readJson(file);
    if (!isRecord(json)) continue;
    manifests.set(dirname(file), json);
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const name of objectKeys(json[key])) declared.add(name);
    }
  }

  const open = new Set<DevDependencyCandidate>();
  for (const [dir, json] of manifests)
    for (const candidate of devDependencyCandidates(root, fs, dir, json)) open.add(candidate);
  dropConsumedCandidates(root, fs, facts, declared, open);

  const peersByManifest = new Map<string, Set<string>>();
  const unused: UnusedDevDependency[] = [];
  for (const { dir, name, installed } of open) {
    let peers = peersByManifest.get(dir);
    if (!peers) {
      peers = installedPeerNames(fs, installed);
      peersByManifest.set(dir, peers);
    }
    if (!peers.has(name)) unused.push({ manifest: resolve(dir, "package.json"), name });
  }
  return unused;
}

interface DevDependencyCandidate {
  dir: string;
  name: string;
  /** The package name and its binaries: a file that names one of them consumes the package. */
  names: string[];
  installed: InstalledPackage[];
}

function devDependencyCandidates(
  root: string,
  fs: RuleFileSystem,
  dir: string,
  json: Record<string, unknown>,
): DevDependencyCandidate[] {
  const installed = new Map<string, InstalledPackage>();
  const optional = new Set(objectKeys(json.optionalDependencies));
  const required = new Set([
    ...objectKeys(json.dependencies).filter((name) => !optional.has(name)),
    ...objectKeys(json.devDependencies),
  ]);
  for (const name of new Set([...required, ...optional])) {
    const dependency = readInstalledPackage(fs, dir, root, name);
    if (dependency) installed.set(name, dependency);
  }
  if (![...required].every((name) => installed.has(name))) return [];
  const packages = [...installed.values()];
  return objectKeys(json.devDependencies)
    .filter((name) => !LOADED_BY_NAME.test(name) && !isIgnoredDependencyForUnusedReport(name))
    .map((name) => ({
      dir,
      name,
      names: [name, ...binNames(installed.get(name)!.manifest, name)],
      installed: packages,
    }));
}

/**
 * Deletes every candidate that a project file names. Files that import a candidate are read first
 * and reading stops with the last open candidate, so the order never changes which ones are left.
 */
function dropConsumedCandidates(
  root: string,
  fs: RuleFileSystem,
  facts: readonly ImportingFile[],
  declared: ReadonlySet<string>,
  open: Set<DevDependencyCandidate>,
): void {
  if (!open.size) return;
  const openByName = new Map<string, Set<DevDependencyCandidate>>();
  for (const candidate of open)
    for (const name of candidate.names) {
      const candidates = openByName.get(name);
      if (candidates) candidates.add(candidate);
      else openByName.set(name, new Set([candidate]));
    }
  const consume = (consumed: string) => {
    for (const candidate of openByName.get(consumed) ?? []) {
      open.delete(candidate);
      for (const name of candidate.names) {
        const candidates = openByName.get(name);
        candidates?.delete(candidate);
        if (!candidates?.size) openByName.delete(name);
      }
    }
  };
  const files = findConsumerFiles(root, fs);
  if (
    ["nuxt", "nitro", "nitropack"].some((name) => declared.has(name)) ||
    files.some((file) => /\/(?:nuxt|nitro)\.config\.[cm]?[jt]s$/.test(file))
  )
    NITRO_TOOLS.forEach(consume);
  if (declared.has("@nuxthub/core")) NUXTHUB_TOOLS.forEach(consume);

  for (const file of new Set([...firstImporters(facts, open, new Set(files)), ...files])) {
    if (!open.size) return;
    const text =
      basename(file) === "package.json" ? manifestConsumerText(fs, file) : fs.readText(file);
    if (!text) continue;
    if (
      openByName.size <= MAX_NAME_SEARCHES &&
      ![...openByName.keys()].some((name) => text.includes(name))
    )
      continue;
    for (const [token] of text.matchAll(NAME_TOKEN)) consumeToken(token, consume);
  }
}

/** Breadth first, so root scripts and config files come before the sources. */
function findConsumerFiles(root: string, fs: RuleFileSystem): string[] {
  const files: string[] = [];
  const directories = fs.stat(root)?.isDirectory() ? [resolve(root)] : [];
  for (const dir of directories) {
    for (const entry of fs.readDir(dir) ?? []) {
      const file = `${dir === "/" ? "" : dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) directories.push(file);
        continue;
      }
      const dotfile = entry.name.startsWith(".") && !entry.name.includes(".", 1);
      if (entry.isFile() && (CONSUMER_FILE.test(entry.name) || dotfile) && !LOCKFILE.test(file))
        files.push(file);
    }
  }
  return files;
}

/** One importing file for each candidate that has one. */
function firstImporters(
  facts: readonly ImportingFile[],
  open: ReadonlySet<DevDependencyCandidate>,
  files: ReadonlySet<string>,
): Iterable<string> {
  const names = new Set([...open].map(({ name }) => name));
  const importers = new Map<string, string>();
  for (const { path, imports, reExports, dynamicImports } of facts) {
    if (!files.has(path)) continue;
    for (const { source } of [...imports, ...reExports, ...dynamicImports]) {
      const name = source && packageNameFromSpecifier(source);
      if (name && names.has(name) && !importers.has(name)) importers.set(name, path);
    }
  }
  return importers.values();
}

/** A manifest names consumers outside its dependency fields, such as scripts and tool config. */
function manifestConsumerText(fs: RuleFileSystem, file: string): string | undefined {
  const json = fs.readJson(file);
  if (!isRecord(json)) return undefined;
  const rest = { ...json };
  for (const field of DEPENDENCY_FIELDS) delete rest[field];
  return JSON.stringify(rest);
}

function consumeToken(token: string, consume: (name: string) => void): void {
  consume(token);
  if (!token.includes("/")) return;
  const parts = token.split("/");
  for (const [index, part] of parts.entries()) {
    consume(part);
    if (part.startsWith("@") && parts[index + 1]) consume(`${part}/${parts[index + 1]}`);
  }
}

interface InstalledPackage {
  directory: string;
  manifest: Record<string, unknown>;
}

function readInstalledPackage(
  fs: RuleFileSystem,
  dir: string,
  root: string,
  name: string,
): InstalledPackage | undefined {
  for (const base of new Set([dir, resolve(root)])) {
    const directory = resolve(base, "node_modules", name);
    const manifest = fs.readJson(resolve(directory, "package.json"));
    if (isRecord(manifest)) return { directory, manifest };
  }
  return undefined;
}

/**
 * Peers declared anywhere in the installed closure of the manifest's dependencies: a package such
 * as c12 reaches the project's `chokidar` as a peer without the manifest naming c12.
 */
function installedPeerNames(fs: RuleFileSystem, direct: Iterable<InstalledPackage>): Set<string> {
  const peers = new Set<string>();
  const seen = new Set<string>();
  const queue: string[] = [];
  const enqueue = (packageDir: string) => {
    const real = fs.realpath(packageDir) ?? packageDir;
    if (!seen.has(real)) {
      seen.add(real);
      queue.push(real);
    }
  };
  for (const dependency of direct) enqueue(dependency.directory);
  for (let index = 0; index < queue.length; index++) {
    const packageDir = queue[index];
    const json = fs.readJson(resolve(packageDir, "package.json"));
    if (!isRecord(json)) continue;
    const declaredPeers = objectKeys(json.peerDependencies);
    for (const name of declaredPeers) peers.add(name);
    const edges = new Set([
      ...objectKeys(json.dependencies),
      ...objectKeys(json.optionalDependencies),
      ...declaredPeers,
    ]);
    for (const name of edges)
      for (let current = packageDir; ; current = dirname(current)) {
        const modules =
          basename(current) === "node_modules" ? current : resolve(current, "node_modules");
        const found = resolve(modules, name);
        if (fs.exists(resolve(found, "package.json"))) {
          enqueue(found);
          break;
        }
        if (dirname(current) === current) break;
      }
  }
  return peers;
}

function binNames(json: Record<string, unknown>, name: string): string[] {
  if (typeof json.bin === "string") return [name.split("/").at(-1)!];
  return isRecord(json.bin) ? Object.keys(json.bin) : [];
}
