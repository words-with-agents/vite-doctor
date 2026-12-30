import { readFile } from "node:fs/promises";
import { resolve } from "pathe";
import { importedName } from "../ast.js";
import type { AvailableGitChangeInventory } from "./git-change-ranges.js";
import { runGit } from "./git-change-ranges.js";
import { parseScriptResult } from "./script.js";
import { parseSfcFile, parseVueScriptsResult } from "./sfc.js";

const WINDOW_COMMITS = 300;
const MIN_FILES = 3;
const MIN_COMMITS = 2;
/** Generated files can quote thousands of strings each; past this, reading the files is cheaper. */
const MAX_PAIR_CHECKS = 1_000_000;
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
const QUOTED_SPECIFIER = /(["'])([^"'\n]+)\1/g;

/** One module the project replaced with another, read from the commits that did it. */
interface ImportMigration {
  from: string;
  to: string;
  /** Files, relative to the Doctor Run root, that swapped `from` for `to`. */
  files: string[];
  /** Short SHAs of the commits that swapped, newest first. */
  commits: string[];
  /** The binding keys the swaps moved, including the import kind. */
  names: ReadonlySet<string>;
}

export interface ImportMigrations {
  migrations: ImportMigration[];
  /** Changed files that import `specifier` now and did not at the run's base, with their binding keys. */
  newImporters(specifier: string): Promise<Map<string, Set<string>>>;
}

interface FileChange {
  file: string;
  created: boolean;
  added: string;
  removed: string;
}

interface Commit {
  sha: string;
  files: FileChange[];
}

/** One file in one commit whose removed and added lines both quote modules, so it may hold a swap. */
interface SwapCandidate {
  index: number;
  file: string;
  from: Set<string>;
  to: Set<string>;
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
  const window = await runGit(root, [
    "rev-list",
    `-n${WINDOW_COMMITS}`,
    "--no-merges",
    "--date-order",
    base,
  ]);
  if (!window.ok || !window.stdout.trim()) return undefined;
  const log = await runGit(root, [
    "log",
    "--no-walk=unsorted",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--relative",
    "--dst-prefix=b/",
    "--format=%x01%H",
    ...window.stdout.trim().split("\n"),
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
    let created = false;
    let inHunk = false;
    let current: FileChange | undefined;
    for (const line of lines.slice(1)) {
      if (line.startsWith("diff --git ")) {
        current = undefined;
        created = false;
        inHunk = false;
      } else if (inHunk) {
        if (current && line.startsWith("+")) current.added += `${line.slice(1)}\n`;
        else if (current && line.startsWith("-")) current.removed += `${line.slice(1)}\n`;
      } else if (line.startsWith("@@ ")) inHunk = true;
      else if (line === "--- /dev/null") created = true;
      else if (line.startsWith("+++ ")) {
        const path = patchPath(line.slice(4));
        if (path.startsWith("b/") && !TEST_PATH.test(path.slice(2))) {
          current = { file: path.slice(2), created, added: "", removed: "" };
          files.push(current);
        }
      }
    }
    commits.push({ sha: lines[0].trim(), files });
  }
  return commits;
}

function patchPath(header: string): string {
  const path = header.replace(/\t$/, "");
  if (!path.startsWith('"')) return path;
  const escapes: Record<string, string> = {
    a: "\x07",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
  };
  return path
    .slice(1, -1)
    .replace(/(?:\\[0-7]{3})+|\\([abfnrtv"\\])/g, (match, escape?: string) => {
      if (escape !== undefined) return escapes[escape] ?? escape;
      return Buffer.from(
        match
          .slice(1)
          .split("\\")
          .map((octal) => Number.parseInt(octal, 8)),
      ).toString("utf8");
    });
}

/** Quoted candidates only; import evidence comes from parsing the whole file. */
function quotedSpecifiers(fragment: string): Set<string> {
  const found = new Set<string>();
  for (const [, , specifier] of fragment.matchAll(QUOTED_SPECIFIER)) {
    if (BARE_SPECIFIER.test(specifier)) found.add(specifier);
  }
  return found;
}

/** The value bindings each module supplies, or undefined if the file could not be read reliably. */
async function importedNames(
  file: string,
  text: string,
): Promise<Map<string, Set<string>> | undefined> {
  const imports = new Map<string, Set<string>>();
  if (!text.trim()) return imports;
  let parsed: ReturnType<typeof parseScriptResult>;
  if (file.endsWith(".vue")) {
    const sfc = await parseSfcFile(file, text).catch(() => undefined);
    if (!sfc || sfc.errors.length) return undefined;
    parsed = parseVueScriptsResult(file, sfc.descriptor, text);
  } else parsed = parseScriptResult(file, text);
  if (parsed.incomplete) return undefined;
  for (const statement of parsed.ast?.body ?? []) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    const source = statement.source.value;
    if (!BARE_SPECIFIER.test(source)) continue;
    const names = imports.get(source) ?? new Set<string>();
    for (const binding of statement.specifiers) {
      if (binding.type === "ImportSpecifier") {
        if (binding.importKind !== "type") names.add(`named:${importedName(binding)}`);
      } else if (binding.type === "ImportDefaultSpecifier") {
        names.add(`default:${binding.local.name}`);
      } else {
        names.add(`namespace:${binding.local.name}`);
      }
    }
    if (names.size || !statement.specifiers.length) imports.set(source, names);
  }
  return imports;
}

async function importsAt(
  root: string,
  revision: string,
  file: string,
): Promise<Map<string, Set<string>> | undefined> {
  const shown = await runGit(root, ["show", `${revision}:./${file}`]);
  return shown.ok ? importedNames(file, shown.stdout) : undefined;
}

function meetsThresholds(changes: Array<{ index: number; file: string }>): boolean {
  return (
    new Set(changes.map(({ file }) => file)).size >= MIN_FILES &&
    new Set(changes.map(({ index }) => index)).size >= MIN_COMMITS
  );
}

function groupBySpecifier(
  candidates: SwapCandidate[],
  side: "from" | "to",
): Map<string, SwapCandidate[]> {
  const groups = new Map<string, SwapCandidate[]>();
  for (const candidate of candidates)
    for (const specifier of candidate[side]) {
      const group = groups.get(specifier);
      if (group) group.push(candidate);
      else groups.set(specifier, [candidate]);
    }
  return groups;
}

/**
 * The candidates that can still decide a migration. A swap's modules are always quoted in the
 * patch, so a pair quoted in too few files or commits needs no historical file read. Candidates
 * that may swap a remaining pair back stay too.
 */
function decisiveCandidates(candidates: SwapCandidate[]): SwapCandidate[] {
  const kept = new Set<SwapCandidate>();
  let pairChecks = 0;
  const addedIn = groupBySpecifier(candidates, "to");
  for (const [from, removers] of groupBySpecifier(candidates, "from")) {
    if (!meetsThresholds(removers)) continue;
    const adders = addedIn.get(from) ?? [];
    if ([...removers, ...adders].every((candidate) => kept.has(candidate))) continue;
    for (const { to } of removers) pairChecks += to.size;
    if (pairChecks > MAX_PAIR_CHECKS) return candidates;
    for (const [to, movers] of groupBySpecifier(removers, "to")) {
      if (to === from || !meetsThresholds(movers)) continue;
      for (const candidate of movers) kept.add(candidate);
      for (const candidate of adders) if (candidate.from.has(to)) kept.add(candidate);
    }
  }
  return candidates.filter((candidate) => kept.has(candidate));
}

/**
 * A one-way swap, `A` to `B`: one file in one commit drops an import of `A` and adds one of `B`
 * that binds a shared name, checked against the whole file before and after. It counts as a
 * migration once three files and two commits did it, nothing swapped back, and no later commit
 * gave `A` a new importer.
 */
async function findMigrations(root: string, commits: Commit[]): Promise<ImportMigration[]> {
  const candidates: SwapCandidate[] = [];
  for (const [index, { files }] of commits.entries())
    for (const { file, added, removed } of files) {
      const from = quotedSpecifiers(removed);
      const to = quotedSpecifiers(added);
      if (from.size && to.size) candidates.push({ index, file, from, to });
    }
  const swaps = new Map<string, Swap[]>();
  for (const { index, file, from, to } of decisiveCandidates(candidates)) {
    const { sha } = commits[index];
    const [before, after] = await Promise.all([
      importsAt(root, `${sha}^`, file),
      importsAt(root, sha, file),
    ]);
    if (!before || !after) continue;
    for (const [a, aNames] of before)
      for (const [b, bNames] of after) {
        const names = [...aNames].filter((name) => bNames.has(name) && !before.get(b)?.has(name));
        if (a === b || !names.length || !from.has(a) || !to.has(b) || after.has(a)) continue;
        const key = `${a}\0${b}`;
        swaps.set(key, [...(swaps.get(key) ?? []), { index, file, names }]);
      }
  }
  const migrations: ImportMigration[] = [];
  for (const [key, found] of swaps) {
    if (!meetsThresholds(found)) continue;
    const [from, to] = key.split("\0");
    const files = [...new Set(found.map((swap) => swap.file))];
    const indexes = [...new Set(found.map((swap) => swap.index))].sort((a, b) => a - b);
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
    for (const { file, added, created } of files) {
      if (!quotedSpecifiers(added).has(specifier)) continue;
      const [before, after] = await Promise.all([
        created ? new Map<string, Set<string>>() : importsAt(root, `${sha}^`, file),
        importsAt(root, sha, file),
      ]);
      if (!after || (after.has(specifier) && !before?.has(specifier))) return true;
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
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const names = (await importedNames(file, text))?.get(specifier);
    if (!names?.size) continue;
    const created = change.kind === "added" || change.kind === "untracked";
    const previous = created
      ? undefined
      : await importsAt(root, base, change.previousPath ?? change.path);
    if (created || (previous && !previous.has(specifier))) importers.set(file, names);
  }
  return importers;
}
