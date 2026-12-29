import { dirname, join } from "pathe";
import type ts from "typescript";
import type { RuleFileSystem } from "../primitives.js";

function directoryEntries(fs: RuleFileSystem, dir: string) {
  const files: string[] = [];
  const directories: string[] = [];
  for (const entry of fs.readDir(dir) ?? []) {
    const stat = entry.isSymbolicLink() ? fs.stat(join(dir, entry.name)) : entry;
    if (stat?.isFile()) files.push(entry.name);
    else if (stat?.isDirectory()) directories.push(entry.name);
  }
  return { files, directories };
}

/** The file system reads a TypeScript host makes, answered from `fs`. */
export function typeFiles(fs: RuleFileSystem) {
  return {
    readFile: (file: string) => fs.readText(file),
    fileExists: (file: string) => fs.stat(file)?.isFile() ?? false,
    directoryExists: (dir: string) => fs.stat(dir)?.isDirectory() ?? false,
    realpath: (file: string) => fs.realpath(file) ?? file,
    entries: (dir: string) => directoryEntries(fs, dir),
  };
}

export function parseTypeConfig(
  typescript: typeof ts,
  config: string,
  files: ReturnType<typeof typeFiles>,
  extended?: Map<string, ts.ExtendedConfigCacheEntry>,
): ts.ParsedCommandLine | null {
  const directory = dirname(config);
  const { readFile } = files;
  // `matchFiles` is TypeScript's internal directory walker; the public API does not expose it.
  const internal = typescript as typeof ts & {
    matchFiles(
      path: string,
      extensions: readonly string[],
      excludes: readonly string[] | undefined,
      includes: readonly string[] | undefined,
      caseSensitive: boolean,
      currentDirectory: string,
      depth: number | undefined,
      getEntries: (dir: string) => { files: string[]; directories: string[] },
      realpath: (path: string) => string,
    ): string[];
  };
  const raw = typescript.readConfigFile(config, readFile);
  if (raw.error) return null;
  const parsed = typescript.parseJsonConfigFileContent(
    raw.config,
    {
      readDirectory: (path, extensions, excludes, includes, depth) =>
        internal.matchFiles(
          path,
          extensions,
          excludes,
          includes,
          true,
          directory,
          depth,
          files.entries,
          files.realpath,
        ),
      readFile,
      fileExists: files.fileExists,
      useCaseSensitiveFileNames: true,
    },
    directory,
    undefined,
    config,
    undefined,
    [{ extension: ".vue", isMixedContent: true, scriptKind: typescript.ScriptKind.Deferred }],
    extended,
  );
  // TypeScript does not replay errors from a cached base's own extends chain.
  if (parsed.errors.length) extended?.clear();
  return parsed;
}
