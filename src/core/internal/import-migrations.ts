import { readFileSync } from "node:fs";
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
const BARE_SPECIFIER = /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*(?:\/|$)|^node:/i;
const IMPORT_STATEMENT =
  /\bimport\s+(type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\})?\s*from\s*["']([^"']+)["']/g;

/** One module the project replaced with another, read from the commits that did it. */
interface ImportMigration {
  from: string;
  to: string;
  /** Files, relative to the Doctor Run root, that swapped `from` for `to`. */
  files: string[];
  /** Short SHAs of the commits that swapped, newest first. */
  commits: string[];
}

export interface ImportMigrations {
  migrations: ImportMigration[];
  /** Changed files that import `specifier` now and did not at the run's base. */
  newImporters(specifier: string): Promise<Set<string>>;
}

interface Import {
  specifier: string;
  names: Set<string>;
}

interface FileChange {
  file: string;
  added: Import[];
  removed: Import[];
}

interface Commit {
  sha: string;
  files: FileChange[];
}

/**
 * The module swaps in the last commits up to the run's base, so commits under review never count
 * as history, or undefined without usable history:
 * in a shallow clone, or before the first commit.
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
    migrations: findMigrations(commits),
    newImporters: (specifier) => newImporters(root, base, changes, specifier),
  };
}

function parseLog(output: string): Commit[] {
  const commits: Commit[] = [];
  for (const section of output.split("\x01").slice(1)) {
    const lines = section.split("\n");
    const commit: Commit = { sha: lines[0].trim(), files: [] };
    let file: { path: string; added: string[]; removed: string[] } | undefined;
    let path: string | undefined;
    const files: FileChange[] = [];
    const flush = () => {
      if (!file || TEST_PATH.test(file.path)) return;
      files.push({
        file: file.path,
        added: file.added.flatMap(parseImports),
        removed: file.removed.flatMap(parseImports),
      });
    };
    for (const line of lines.slice(1)) {
      if (line.startsWith("diff --git ")) {
        flush();
        file = undefined;
        path = undefined;
      } else if (line.startsWith("--- a/")) path = line.slice(6);
      else if (line.startsWith("+++ b/")) file = { path: line.slice(6), added: [], removed: [] };
      else if (line === "+++ /dev/null" && path) file = { path, added: [], removed: [] };
      else if (line.startsWith("@@") && file) {
        file.added.push("");
        file.removed.push("");
      } else if (file?.added.length) {
        if (line.startsWith("+")) file.added[file.added.length - 1] += `${line.slice(1)}\n`;
        else if (line.startsWith("-"))
          file.removed[file.removed.length - 1] += `${line.slice(1)}\n`;
      }
    }
    flush();
    commit.files = files;
    commits.push(commit);
  }
  return commits;
}

function parseImports(text: string): Import[] {
  const imports: Import[] = [];
  for (const [, typeOnly, defaultName, namespace, named, specifier] of text.matchAll(
    IMPORT_STATEMENT,
  )) {
    if (typeOnly || !BARE_SPECIFIER.test(specifier)) continue;
    const names = new Set<string>();
    if (defaultName) names.add(defaultName);
    if (namespace) names.add(namespace);
    for (const entry of named ? named.split(",") : []) {
      const match = /^\s*(?!type\s)([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(entry);
      if (!match) continue;
      if (match[1] !== "default") names.add(match[1]);
      if (match[2]) names.add(match[2]);
    }
    if (names.size) imports.push({ specifier, names });
  }
  return imports;
}

/**
 * A one-way swap, `A` to `B`: one file in one commit drops an import of `A` and adds one of `B`
 * that binds a shared name. It counts as a migration once three files and two commits did it,
 * nothing swapped back, and no later commit gave `A` a new importer.
 */
function findMigrations(commits: Commit[]): ImportMigration[] {
  const swaps = new Map<string, Array<{ index: number; file: string }>>();
  for (const [index, commit] of commits.entries())
    for (const { file, added, removed } of commit.files)
      for (const from of removed)
        for (const to of added)
          if (
            from.specifier !== to.specifier &&
            [...from.names].some((name) => to.names.has(name))
          ) {
            const key = `${from.specifier}\0${to.specifier}`;
            swaps.set(key, [...(swaps.get(key) ?? []), { index, file }]);
          }
  const migrations: ImportMigration[] = [];
  for (const [key, found] of swaps) {
    const [from, to] = key.split("\0");
    const files = [...new Set(found.map((swap) => swap.file))];
    const indexes = [...new Set(found.map((swap) => swap.index))].sort((a, b) => a - b);
    if (files.length < MIN_FILES || indexes.length < MIN_COMMITS) continue;
    if (swaps.has(`${to}\0${from}`)) continue;
    // `commits` is newest first, so the first swap is the highest index.
    const first = indexes.at(-1)!;
    const regrown = commits
      .slice(0, first)
      .some((commit) =>
        commit.files.some(
          (change) =>
            change.added.some((added) => added.specifier === from) &&
            !change.removed.some((removed) => removed.specifier === from),
        ),
      );
    if (regrown) continue;
    migrations.push({
      from,
      to,
      files: files.sort(),
      commits: indexes.map((index) => commits[index].sha.slice(0, 7)),
    });
  }
  return migrations.sort((a, b) => b.files.length - a.files.length || a.from.localeCompare(b.from));
}

async function newImporters(
  root: string,
  base: string,
  changes: AvailableGitChangeInventory,
  specifier: string,
): Promise<Set<string>> {
  const importers = new Set<string>();
  const quoted = [`"${specifier}"`, `'${specifier}'`];
  const mentions = (text: string) => quoted.some((form) => text.includes(form));
  for (const change of changes.files) {
    if (!change.path || change.kind === "deleted" || TEST_PATH.test(change.path)) continue;
    const file = resolve(root, change.path);
    let current: string;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!mentions(current)) continue;
    const previous =
      change.kind === "added" || change.kind === "untracked"
        ? undefined
        : await runGit(root, ["show", `${base}:./${change.previousPath ?? change.path}`]);
    if (!previous?.ok || !mentions(previous.stdout)) importers.add(file);
  }
  return importers;
}
