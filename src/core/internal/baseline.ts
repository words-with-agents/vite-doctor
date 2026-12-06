import { lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "pathe";
import type { DoctorRunOptions } from "../config.js";
import type { Diagnostic } from "../primitives.js";
import { doctorInternalDiagnostics } from "../internal-diagnostic-handles.js";
import { writeFileAtomic, type AtomicWriteOptions } from "./atomic-write.js";
import { errorCode, isRecord, sha256, shellArgument } from "./utils.js";
import { owningWorkspacePackage } from "./workspace-packages.js";
import { viteDoctorVersion } from "../../version.js";
import { FINGERPRINT_SCHEME } from "../diagnostic-constants.js";
import { readRecordedBudget, recordBudget, type RecordedBudget } from "./size-budget.js";

const BASELINE_VERSION = 3;

export interface BaselineEntry {
  fingerprint: string;
  code?: string;
  ruleId?: string;
  /** As recorded, usually relative to the project root. */
  file?: string;
  /** The ceiling of a size-budget finding: it passes while it measures no more. */
  budget?: RecordedBudget;
}

export interface Baseline {
  file: string;
  projectRoot: string;
  current: boolean;
  fingerprints: Set<string>;
  entries: BaselineEntry[];
}

export function baselineSelectionDigest(
  root: string,
  baselines: readonly Baseline[],
): string | undefined {
  const selection = baselines
    .filter(({ entries }) => entries.length > 0)
    .map(({ file, projectRoot, entries }) => [
      relative(root, file),
      relative(root, projectRoot),
      entries,
    ]);
  return selection.length ? sha256(JSON.stringify([FINGERPRINT_SCHEME, selection])) : undefined;
}

/** The flags that select a run's baseline files, as a command line writes them. */
export function baselineArguments(
  options: Pick<DoctorRunOptions, "baseline" | "baselinePerPackage">,
): string {
  const flags = `--baseline ${shellArgument(options.baseline ?? "")}`;
  return options.baselinePerPackage ? `${flags} --baseline-per-package` : flags;
}

export type BaselineWriteHooks = NonNullable<AtomicWriteOptions["fs"]>;

/**
 * Where the run keeps its baseline files. `--baseline` names one file, resolved from the root.
 * With `--baseline-per-package`, `packageRoots` lists the workspace packages, and the relative name
 * resolves inside the package that owns a finding, with `.` the workspace root.
 */
export function baselinePaths(
  root: string,
  baseline: string,
  packageRoots: readonly string[] = [],
): Map<string, string> {
  const owners = [...new Set([".", ...packageRoots])];
  const paths = new Map(owners.map((owner) => [owner, resolve(root, owner, baseline)]));
  if (paths.size < 2) return paths;
  const destinations = new Map<string, string>();
  for (const [owner, file] of paths) {
    const target = canonicalPath(baselineTarget(file).path);
    const previous = destinations.get(target);
    if (previous !== undefined) {
      throw doctorInternalDiagnostics.DOC0025({
        file,
        reason: `The baseline name selects the same file for "${previous}" and "${owner}". Use a distinct name inside each package or an absolute path for one shared file.`,
      });
    }
    destinations.set(target, owner);
  }
  return paths;
}

export function baselineOwner(root: string, packageRoots: readonly string[], file: string): string {
  return owningWorkspacePackage(
    packageRoots.map((packageRoot) => ({ root: packageRoot })),
    relative(root, file),
  );
}

/**
 * Reads a baseline file, a Doctor JSON report, or a list of fingerprints. A missing file reads as
 * undefined. Older baseline formats are only read during explicit updates, which still
 * validate their entries and check for added fingerprints. `args` are the run's baseline flags,
 * used in recovery instructions.
 */
export function readBaseline(
  root: string,
  baseline?: string,
  { update = false, args }: { update?: boolean; args?: string } = {},
): Baseline | undefined {
  if (!baseline) return undefined;
  const file = resolve(root, baseline);
  const invalid = (reason: string) => doctorInternalDiagnostics.DOC0025({ file, reason });
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT") return undefined;
    throw invalid(`Cannot read the file${code ? ` (${code})` : ""}.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    throw invalid("The file is not valid JSON.");
  }
  const { current: currentHeader, report, entries } = baselineShape(json, invalid);
  const current = currentHeader && !entries.some((entry) => typeof entry === "string");
  let projectRoot = root;
  if (!report && isRecord(json) && "projectRoot" in json) {
    if (typeof json.projectRoot !== "string" || !json.projectRoot || isAbsolute(json.projectRoot))
      throw invalid('Expected "projectRoot" to be a relative path.');
    projectRoot = resolve(dirname(realpathSync(file)), json.projectRoot);
  }
  const recorded = new Map<string, BaselineEntry>();
  for (const [index, entry] of entries.entries()) {
    const object = isRecord(entry) ? entry : {};
    const fingerprint = "fingerprint" in object ? object.fingerprint : entry;
    if (typeof fingerprint !== "string" || !fingerprint.length)
      throw invalid(`Entry ${index + 1} must contain a non-empty string fingerprint.`);
    if (recorded.has(fingerprint)) continue;
    const location = object.location;
    const reportPath =
      report && location && typeof location === "object" && "path" in location
        ? location.path
        : undefined;
    recorded.set(fingerprint, {
      fingerprint,
      code: typeof object.code === "string" ? object.code : undefined,
      ruleId:
        typeof object.ruleId === "string"
          ? object.ruleId
          : report && typeof object.rule === "string"
            ? object.rule
            : undefined,
      file:
        typeof object.file === "string"
          ? object.file
          : typeof reportPath === "string"
            ? reportPath
            : undefined,
      budget: readRecordedBudget(object),
    });
  }
  if (!current && !update) {
    throw invalid(
      `It is in a baseline format this Doctor no longer reads. Rewrite it with: vite-doctor . ${args ?? baselineArguments({ baseline })} --update-baseline. Changed fingerprints can count as new entries even when findings are unchanged. If the update is refused, review the listed Diagnostic Codes and rerun with --allow-raise for the approved codes.`,
    );
  }
  return {
    file,
    projectRoot,
    current,
    fingerprints: new Set(recorded.keys()),
    entries: [...recorded.values()],
  };
}

const unversionedKeys = new Set(["diagnostics", "suppressedDiagnostics"]);

function baselineShape(
  json: unknown,
  invalid: (reason: string) => Error,
): { current: boolean; report: boolean; entries: unknown[] } {
  if (Array.isArray(json)) return { current: false, report: false, entries: json };
  if (!isRecord(json) || !Array.isArray(json.diagnostics))
    throw invalid('Expected an array or an object containing a "diagnostics" array.');
  const scheme = json.fingerprintScheme;
  if (scheme !== undefined && typeof scheme !== "number")
    throw invalid('Expected "fingerprintScheme" to be a number.');
  const report = "reportVersion" in json;
  if (report && json.reportVersion !== 3 && json.reportVersion !== 4)
    throw invalid("Expected Doctor JSON report version 3 or 4.");
  const version = json.version;
  if (
    !report &&
    "version" in json &&
    version !== 1 &&
    version !== 2 &&
    version !== BASELINE_VERSION
  )
    throw invalid(`Expected baseline version 1, 2, or ${BASELINE_VERSION}.`);
  if (!report && (version === 2 || version === BASELINE_VERSION) && scheme === undefined)
    throw invalid(`Baseline version ${version} requires "fingerprintScheme".`);
  // An unversioned baseline holds nothing else, so an object with other keys is not one.
  if (!report && !("version" in json) && Object.keys(json).some((key) => !unversionedKeys.has(key)))
    throw invalid(
      'Expected an unversioned baseline to hold only "diagnostics" and "suppressedDiagnostics".',
    );
  const suppressed = json.suppressedDiagnostics;
  if (suppressed !== undefined && !Array.isArray(suppressed))
    throw invalid('Expected a "suppressedDiagnostics" array.');
  return {
    current:
      (report ? json.reportVersion === 4 : version === BASELINE_VERSION) &&
      scheme === FINGERPRINT_SCHEME,
    report,
    entries: [...json.diagnostics, ...(suppressed ?? [])],
  };
}

export function writeBaseline(
  root: string,
  baseline: string,
  diagnostics: Diagnostic[],
  hooks: BaselineWriteHooks = {},
): void {
  writeBaselineEntries(
    resolve(root, baseline),
    root,
    diagnostics.map((diagnostic) => ({
      code: diagnostic.code,
      ruleId: diagnostic.ruleId,
      file: relative(root, diagnostic.file),
      fingerprint: diagnostic.fingerprint ?? "",
      budget: recordBudget(diagnostic),
    })),
    hooks,
  );
}

function writeBaselineEntries(
  file: string,
  projectRoot: string,
  entries: readonly BaselineEntry[],
  hooks: BaselineWriteHooks = {},
): void {
  mkdirSync(dirname(file), { recursive: true });
  const target = baselineTarget(file);
  const relativeRoot = relative(realpathSync(dirname(target.path)), projectRoot) || ".";
  const text = `${JSON.stringify(
    {
      version: BASELINE_VERSION,
      fingerprintScheme: FINGERPRINT_SCHEME,
      doctorVersion: viteDoctorVersion,
      projectRoot: isAbsolute(relativeRoot) ? undefined : relativeRoot,
      diagnostics: entries
        .map(({ code, ruleId, file, fingerprint, budget }) => ({
          code,
          ruleId,
          file,
          fingerprint,
          budget,
        }))
        .sort((a, b) =>
          `${a.ruleId}:${a.file}:${a.fingerprint}`.localeCompare(
            `${b.ruleId}:${b.file}:${b.fingerprint}`,
          ),
        ),
    },
    null,
    2,
  )}\n`;
  writeFileAtomic(target.path, text, {
    mode: target.mode === undefined ? undefined : target.mode & 0o7777,
    fs: hooks,
  });
}

/**
 * Rewrites the baseline without the entries a complete run proved resolved. It never adds an
 * entry, and it leaves the file alone when nothing is resolved.
 */
export function pruneBaselineEntries(
  baseline: Baseline,
  resolved: readonly { fingerprint: string }[],
): void {
  if (!resolved.length) return;
  const drop = new Set(resolved.map((entry) => entry.fingerprint));
  writeBaselineEntries(
    baseline.file,
    baseline.projectRoot,
    baseline.entries.filter((entry) => !drop.has(entry.fingerprint)),
  );
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return resolve(canonicalPath(parent), relative(parent, path));
  }
}

/** Rejects `baselinePerPackage` without a relative `baseline` name, before the run starts. */
export function assertBaselineOptions(options: DoctorRunOptions): void {
  if (!options.baselinePerPackage) return;
  if (!options.baseline) throw new Error("--baseline-per-package requires --baseline <name>.");
  if (isAbsolute(options.baseline))
    throw new Error(
      "--baseline-per-package needs a relative --baseline name: an absolute path is one file for the whole run.",
    );
}

/** Rejects a `pruneBaseline` run that is not complete, before it analyzes anything. */
export function assertPrunableRun(options: DoctorRunOptions): void {
  if (!options.pruneBaseline) return;
  if (!options.baseline) throw new Error("--prune-baseline requires --baseline <file>.");
  if (options.updateBaseline)
    throw new Error(
      "--prune-baseline cannot be combined with --update-baseline: prune only removes entries, update rewrites the set.",
    );
  const scoped = [
    options.changed && "--changed",
    options.since !== undefined && "--since",
    options.affectedFiles && "affectedFiles",
    options.rules && "--rules",
    options.analyses && "--analyses",
    (options.severity === "warn" || options.severity === "error") &&
      `--severity ${options.severity}`,
  ].filter(Boolean);
  if (scoped.length)
    throw new Error(
      `--prune-baseline needs a complete run, because a finding a scoped run does not report may be out of its scope. Remove ${scoped.join(", ")}.`,
    );
}

function baselineTarget(file: string): { path: string; mode?: number } {
  let target = file;
  const visited = new Set<string>();
  for (;;) {
    let entry;
    try {
      entry = lstatSync(target);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return { path: target };
      throw error;
    }
    if (!entry.isSymbolicLink()) return { path: target, mode: entry.mode };
    if (visited.has(target))
      throw Object.assign(new Error(`Baseline path contains a symlink loop: ${file}`), {
        code: "ELOOP",
      });
    visited.add(target);
    const link = readlinkSync(target);
    if (isAbsolute(link)) target = link;
    else target = resolve(realpathSync(dirname(target)), link);
  }
}

/**
 * The Diagnostics a baseline update would add: those whose fingerprints no recorded baseline file
 * has, grouped by Diagnostic Code. With no baseline file there is nothing to grow.
 */
function baselineGrowth(
  known: ReadonlySet<string> | undefined,
  next: readonly Diagnostic[],
): Map<string, Diagnostic[]> {
  const added = new Map<string, Diagnostic[]>();
  if (!known) return added;
  const seen = new Set<string>();
  for (const diagnostic of next) {
    const fingerprint = diagnostic.fingerprint ?? "";
    if (known.has(fingerprint) || seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    const group = added.get(diagnostic.code);
    if (group) group.push(diagnostic);
    else added.set(diagnostic.code, [diagnostic]);
  }
  return added;
}

/** Throws before anything is written when the update adds a code `--allow-raise` does not name. */
export function refuseBaselineGrowth(
  root: string,
  file: string,
  known: ReadonlySet<string> | undefined,
  next: readonly Diagnostic[],
  allowRaise: readonly string[] = [],
): void {
  const growth = baselineGrowth(known, next);
  if ([...growth.keys()].every((code) => allowRaise.includes(code))) return;
  const path = relative(root, file) || file;
  let total = 0;
  const lines = [...growth].map(([code, diagnostics]) => {
    total += diagnostics.length;
    const files = [...new Set(diagnostics.map((diagnostic) => relative(root, diagnostic.file)))];
    const shown = files.slice(0, 3).join(", ");
    const allowed = allowRaise.includes(code) ? " (allowed)" : "";
    return `  ${code}: ${diagnostics.length} new in ${shown}${files.length > 3 ? `, and ${files.length - 3} more files` : ""}${allowed}`;
  });
  throw new Error(
    `Baseline "${path}" was not updated: it would add ${total} ${total === 1 ? "entry" : "entries"}.\n${lines.join("\n")}\nFix the unapproved findings, or rerun with --allow-raise ${[...growth.keys()].join(",")} if a reviewer agrees to record them.`,
  );
}
