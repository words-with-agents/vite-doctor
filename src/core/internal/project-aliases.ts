import type ts from "typescript";
import { dirname, resolve } from "pathe";
import type { RuleFileSystem } from "../primitives.js";
import { loadProjectTypeScript } from "./project-typescript.js";
import { parseTypeConfig, typeFiles } from "./typescript-config.js";
import { matchViteAlias, readStaticViteResolution } from "./vite-aliases.js";

type TsconfigPaths = ReadonlyMap<string, string[]>;
export type PathLookup = (importer: string, specifier: string) => string[] | null | undefined;

// The file an `extends` or reference names could not be read.
const UNREADABLE = new Set([5024, 5083, 6053]);

/**
 * Match `paths` against the config that includes the importer, not the whole solution.
 * The lookup answers `null` when a config that could apply is unreadable. There is no lookup when
 * the project has no `typescript` to read a config with.
 */
export function readTsconfigPaths(
  fs: RuleFileSystem,
  root: string,
  includeStandaloneApp = false,
  extended = new Map<string, ts.ExtendedConfigCacheEntry>(),
): PathLookup | undefined {
  const config = resolve(root, "tsconfig.json");
  const app = resolve(root, "tsconfig.app.json");
  const reads = typeFiles(fs);
  if (!reads.fileExists(config) && !(includeStandaloneApp && reads.fileExists(app)))
    return () => undefined;
  const typescript = loadProjectTypeScript(root, fs);
  if (!typescript) return undefined;
  const byImporter = new Map<string, TsconfigPaths | null>();
  const seen = new Set<string>();
  let incomplete = false;
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const parsed = parseTypeConfig(typescript, file, reads, extended);
    if (!parsed) {
      incomplete = true;
      return;
    }
    for (const reference of parsed.projectReferences ?? [])
      visit(typescript.resolveProjectReferencePath(reference));
    const paths = absolutePaths(parsed, file);
    for (const source of parsed.fileNames) {
      if (!byImporter.has(source)) byImporter.set(source, paths);
    }
  };
  if (reads.fileExists(config)) visit(config);
  if (includeStandaloneApp && reads.fileExists(app)) visit(app);
  return (importer, specifier) => {
    const paths = byImporter.get(importer);
    if (paths === null) return null;
    return (paths && matchTsconfigPaths(paths, specifier)) ?? (incomplete ? null : undefined);
  };
}

function absolutePaths(parsed: ts.ParsedCommandLine, file: string): TsconfigPaths | null {
  if (parsed.errors.some((error) => UNREADABLE.has(error.code))) return null;
  // TypeScript sets `pathsBasePath` on parsed options but leaves it out of the public type.
  const options = parsed.options as ts.CompilerOptions & { pathsBasePath?: string };
  const base = options.baseUrl ?? options.pathsBasePath ?? dirname(file);
  const paths = new Map<string, string[]>();
  for (const [pattern, targets] of Object.entries<unknown>(options.paths ?? {})) {
    if (!Array.isArray(targets) || !targets.every((target) => typeof target === "string"))
      return null;
    paths.set(
      pattern,
      targets.map((target) => resolve(base, target)),
    );
  }
  return paths;
}

/**
 * The paths TypeScript tries for `specifier`: an exact pattern first, else the wildcard pattern
 * with the longest prefix.
 */
function matchTsconfigPaths(paths: TsconfigPaths, specifier: string): string[] | undefined {
  // A specifier with a star can equal a wildcard pattern, which has to compete on its prefix.
  const exact = specifier.includes("*") ? undefined : paths.get(specifier);
  if (exact) return exact;
  let best: { pattern: string; prefix: string; suffix: string } | undefined;
  for (const pattern of paths.keys()) {
    const star = pattern.indexOf("*");
    if (star === -1) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      prefix.length > (best?.prefix.length ?? -1)
    )
      best = { pattern, prefix, suffix };
  }
  if (!best) return undefined;
  const targets = paths.get(best.pattern);
  const captured = specifier.slice(best.prefix.length, specifier.length - best.suffix.length);
  return targets?.map((target) => target.replace("*", () => captured));
}

/**
 * Where the project's Vite `resolve.alias` or tsconfig `paths` send a non-relative specifier: the
 * paths to try in order, `undefined` when neither names it, and `null` when a config Doctor can't
 * read statically may name it.
 */
export function projectAliases(
  fs: RuleFileSystem,
  viteRoot: string,
  tsconfigRoot: string,
  shared: { paths: Map<string, PathLookup>; extended: Map<string, ts.ExtendedConfigCacheEntry> },
  onMissingTypeScript: () => void,
): PathLookup {
  const vite = readStaticViteResolution(fs, viteRoot);
  let tsconfig: PathLookup | undefined;
  return (importer, specifier) => {
    const alias = matchViteAlias(vite.aliases, specifier);
    // Vite resolves an alias before any tsconfig plugin, and an unreadable entry may be the match.
    if (alias) return alias.path === undefined ? null : [alias.path];
    if (!tsconfig) {
      tsconfig =
        shared.paths.get(tsconfigRoot) ??
        readTsconfigPaths(fs, tsconfigRoot, false, shared.extended);
      if (tsconfig) shared.paths.set(tsconfigRoot, tsconfig);
      else {
        // Not shared: each package reports its own evidence gap, and any config may name the import.
        onMissingTypeScript();
        tsconfig = () => null;
      }
    }
    const targets = tsconfig(importer, specifier);
    return targets && !vite.tsconfigPaths ? null : targets;
  };
}
