import type ts from "typescript";
import { dirname, resolve } from "pathe";
import type { RuleFileSystem } from "../primitives.js";
import { loadTypeScript } from "./lazy-parsers.js";
import { matchViteAlias, readStaticViteAliases } from "./vite-aliases.js";

/** tsconfig `paths` patterns and their absolute targets; `undefined` where two configs disagree. */
export type TsconfigPaths = ReadonlyMap<string, string[] | undefined>;

// The file an `extends` or reference names could not be read.
const UNREADABLE = new Set([5083, 6053]);

/**
 * The `compilerOptions.paths` of the tsconfig.json at `root` and of the projects it references,
 * after `extends`. Undefined when one of those configs can't be read.
 */
export function readTsconfigPaths(fs: RuleFileSystem, root: string): TsconfigPaths | undefined {
  const typescript = loadTypeScript();
  const host: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: true,
    readDirectory: () => [],
    fileExists: (path) => fs.stat(path)?.isFile() ?? false,
    readFile: (path) => fs.readText(path),
  };
  const paths = new Map<string, string[] | undefined>();
  const seen = new Set<string>();
  const queue = [resolve(root, "tsconfig.json")];
  for (const file of queue) {
    if (seen.has(file) || !host.fileExists(file)) continue;
    seen.add(file);
    const config = typescript.readConfigFile(file, (path) => fs.readText(path));
    if (config.error) return undefined;
    const parsed = typescript.parseJsonConfigFileContent(config.config, host, dirname(file));
    if (parsed.errors.some((error) => UNREADABLE.has(error.code))) return undefined;
    // TypeScript sets `pathsBasePath` on parsed options but leaves it out of the public type.
    const options = parsed.options as ts.CompilerOptions & { pathsBasePath?: string };
    const base = options.baseUrl ?? options.pathsBasePath ?? dirname(file);
    for (const [pattern, targets] of Object.entries(options.paths ?? {})) {
      const absolute = targets.map((target) => resolve(base, target));
      const known = paths.get(pattern);
      paths.set(
        pattern,
        paths.has(pattern) && known?.join("\0") !== absolute.join("\0") ? undefined : absolute,
      );
    }
    for (const reference of parsed.projectReferences ?? [])
      queue.push(typescript.resolveProjectReferencePath(reference));
  }
  return paths;
}

/**
 * The paths TypeScript tries for `specifier`: an exact pattern first, else the wildcard pattern
 * with the longest prefix. `null` when that pattern's configs disagree.
 */
export function matchTsconfigPaths(
  paths: TsconfigPaths,
  specifier: string,
): string[] | null | undefined {
  let best: { pattern: string; prefix: string; suffix: string } | undefined;
  for (const pattern of paths.keys()) {
    const star = pattern.indexOf("*");
    if (star === -1) {
      if (pattern === specifier) return paths.get(pattern) ?? null;
      continue;
    }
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
  if (!targets) return null;
  const captured = specifier.slice(best.prefix.length, specifier.length - best.suffix.length);
  return targets.map((target) => target.replace("*", captured));
}

/**
 * Where the project's Vite `resolve.alias` or tsconfig `paths` send a non-relative specifier: the
 * paths to try in order, `undefined` when neither names it, and `null` when a config Doctor can't
 * read statically may name it.
 */
export function projectAliases(
  fs: RuleFileSystem,
  root: string,
): (specifier: string) => string[] | null | undefined {
  const vite = readStaticViteAliases(fs, root);
  let tsconfig: TsconfigPaths | undefined;
  let tsconfigRead = false;
  return (specifier) => {
    const alias = matchViteAlias(vite, specifier);
    // Vite resolves an alias before any tsconfig plugin, and an unreadable entry may be the match.
    if (alias) return alias.path === undefined ? null : [alias.path];
    if (!tsconfigRead) {
      tsconfig = readTsconfigPaths(fs, root);
      tsconfigRead = true;
    }
    return tsconfig ? matchTsconfigPaths(tsconfig, specifier) : null;
  };
}
