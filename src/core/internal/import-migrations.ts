import { readFile } from "node:fs/promises";
import { resolve } from "pathe";
import type { AvailableGitChangeInventory } from "./git-change-ranges.js";
import { runGit } from "./git-change-ranges.js";

const WINDOW_COMMITS = 300;
const MIN_FILES = 3;
const MIN_COMMITS = 2;
const SOURCE_PATHSPECS = [
  "*.ts",
  "*.tsx",
  "*.mts",
  "*.cts",
  "*.js",
  "*.jsx",
  "*.mjs",
  "*.cjs",
  "*.vue",
];
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|e2e|cypress)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const BARE_SPECIFIER = /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*(?:\/|$)/i;
const QUOTED_SPECIFIER = /\b(?:from|import)\s*["']([^"'\n]+)["']/g;
const IMPORT_STATEMENT =
  /\bimport\s+(type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\})?\s*from\s*["']([^"'\n]+)["']/g;

/** One module the project replaced with another, read from the commits that did it. */
interface ImportMigration {
  from: string;
  to: string;
  /** Files, relative to the Doctor Run root, that swapped `from` for `to`. */
  files: string[];
  /** Short SHAs of the commits that swapped, newest first. */
  commits: string[];
  /** The names the swaps moved: imported names, and local names for default and namespace imports. */
  names: ReadonlySet<string>;
}

export interface ImportMigrations {
  migrations: ImportMigration[];
  /** Changed files that import `specifier` now and did not at the run's base, with the names they take from it. */
  newImporters(specifier: string): Promise<Map<string, Set<string>>>;
}

interface FileChange {
  file: string;
  added: string;
  removed: string;
}

interface Commit {
  sha: string;
  files: FileChange[];
}

interface Swap {
  index: number;
  file: string;
  names: string[];
}

/**
 * The module swaps in the last commits up to the run's base, so commits under review never count
 * as history, or undefined in a shallow clone or before the first commit.
 */
export async function collectImportMigrations(
  root: string,
  changes: AvailableGitChangeInventory,
): Promise<ImportMigrations | undefined> {
  const { base } = changes;
  if (base === null) return undefined;
  const shallow = await runGit(root, ["rev-parse", "--is-shallow-repository"]);
  if (!shallow.ok || shallow.stdout.trim() !== "false") return undefined;
  const log = await runGit(root, [
    "log",
    `-n${WINDOW_COMMITS}`,
    "--no-merges",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--relative",
    "--format=%x01%H",
    base,
    "--",
    ...SOURCE_PATHSPECS,
  ]);
  if (!log.ok) return undefined;
  const commits = parseLog(log.stdout);
  return {
    migrations: await findMigrations(root, commits),
    newImporters: (specifier) => newImporters(root, base, changes, specifier),
  };
}

function parseLog(output: string): Commit[] {
  const commits: Commit[] = [];
  for (const section of output.split("\x01").slice(1)) {
    const lines = section.split("\n");
    const files: FileChange[] = [];
    let previous: string | undefined;
    let current: FileChange | undefined;
    for (const line of lines.slice(1)) {
      if (line.startsWith("diff --git ")) {
        current = undefined;
        previous = undefined;
      } else if (line.startsWith("--- a/")) previous = line.slice(6);
      else if (line.startsWith("+++ b/") || (line === "+++ /dev/null" && previous)) {
        const file = line === "+++ /dev/null" ? previous! : line.slice(6);
        current = { file, added: "", removed: "" };
        if (!TEST_PATH.test(file)) files.push(current);
      } else if (current && line.startsWith("+")) current.added += `${line.slice(1)}\n`;
      else if (current && line.startsWith("-")) current.removed += `${line.slice(1)}\n`;
    }
    commits.push({ sha: lines[0].trim(), files });
  }
  return commits;
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^[ \t]*\/\/.*$/gm, "");
}

/** The bare specifiers a patch fragment quotes after `from` or `import`. */
function quotedSpecifiers(fragment: string): Set<string> {
  const found = new Set<string>();
  for (const [, specifier] of fragment.matchAll(QUOTED_SPECIFIER))
    if (BARE_SPECIFIER.test(specifier)) found.add(specifier);
  return found;
}

/** The names each module is imported for in a whole file; type-only imports do not count. */
function importedNames(text: string): Map<string, Set<string>> {
  const imports = new Map<string, Set<string>>();
  for (const [, typeOnly, defaultName, namespace, named, specifier] of withoutComments(
    text,
  ).matchAll(IMPORT_STATEMENT)) {
    if (typeOnly || !BARE_SPECIFIER.test(specifier)) continue;
    const names = imports.get(specifier) ?? new Set<string>();
    if (defaultName) names.add(defaultName);
    if (namespace) names.add(namespace);
    for (const entry of named ? named.split(",") : []) {
      const match = /^\s*(?!type\s)([\w$]+)(?:\s+as\s+[\w$]+)?\s*$/.exec(entry);
      if (match) names.add(match[1]);
    }
    if (names.size) imports.set(specifier, names);
  }
  return imports;
}

async function importsAt(
  root: string,
  revision: string,
  file: string,
): Promise<Map<string, Set<string>>> {
  const shown = await runGit(root, ["show", `${revision}:./${file}`]);
  return importedNames(shown.ok ? shown.stdout : "");
}

/**
 * A one-way swap, `A` to `B`: one file in one commit drops an import of `A` and adds one of `B`
 * that binds a shared name, checked against the whole file before and after. It counts as a
 * migration once three files and two commits did it, nothing swapped back, and no later commit
 * gave `A` a new importer.
 */
async function findMigrations(root: string, commits: Commit[]): Promise<ImportMigration[]> {
  const swaps = new Map<string, Swap[]>();
  for (const [index, commit] of commits.entries()) {
    const { sha } = commit;
    for (const { file, added, removed } of commit.files) {
      const from = quotedSpecifiers(removed);
      const to = quotedSpecifiers(added);
      if (!from.size || !to.size) continue;
      const [before, after] = await Promise.all([
        importsAt(root, `${sha}^`, file),
        importsAt(root, sha, file),
      ]);
      for (const [a, aNames] of before)
        for (const [b, bNames] of after) {
          const names = [...aNames].filter((name) => bNames.has(name));
          if (a === b || !names.length || !from.has(a) || !to.has(b) || after.has(a)) continue;
          if (before.has(b)) continue;
          const key = `${a}\0${b}`;
          swaps.set(key, [...(swaps.get(key) ?? []), { index, file, names }]);
        }
    }
  }
  const migrations: ImportMigration[] = [];
  for (const [key, found] of swaps) {
    const [from, to] = key.split("\0");
    const files = [...new Set(found.map((swap) => swap.file))];
    const indexes = [...new Set(found.map((swap) => swap.index))].sort((a, b) => a - b);
    if (files.length < MIN_FILES || indexes.length < MIN_COMMITS) continue;
    if (swaps.has(`${to}\0${from}`)) continue;
    // `commits` is newest first, so the first swap is the highest index.
    if (await gainedImporterSince(root, commits.slice(0, indexes.at(-1)), from)) continue;
    migrations.push({
      from,
      to,
      files: files.sort(),
      commits: indexes.map((index) => commits[index].sha.slice(0, 7)),
      names: new Set(found.flatMap((swap) => swap.names)),
    });
  }
  return migrations.sort((a, b) => b.files.length - a.files.length || a.from.localeCompare(b.from));
}

async function gainedImporterSince(
  root: string,
  commits: Commit[],
  specifier: string,
): Promise<boolean> {
  for (const { sha, files } of commits)
    for (const { file, added } of files) {
      if (!quotedSpecifiers(added).has(specifier)) continue;
      const [before, after] = await Promise.all([
        importsAt(root, `${sha}^`, file),
        importsAt(root, sha, file),
      ]);
      if (after.has(specifier) && !before.has(specifier)) return true;
    }
  return false;
}

async function newImporters(
  root: string,
  base: string,
  changes: AvailableGitChangeInventory,
  specifier: string,
): Promise<Map<string, Set<string>>> {
  const importers = new Map<string, Set<string>>();
  for (const change of changes.files) {
    if (!change.path || change.kind === "deleted" || TEST_PATH.test(change.path)) continue;
    const file = resolve(root, change.path);
    const text = await readFile(file, "utf8").catch(() => "");
    const names = importedNames(text).get(specifier);
    if (!names) continue;
    const created = change.kind === "added" || change.kind === "untracked";
    const previous = created
      ? undefined
      : await importsAt(root, base, change.previousPath ?? change.path);
    if (!previous?.has(specifier)) importers.set(file, names);
  }
  return importers;
}
