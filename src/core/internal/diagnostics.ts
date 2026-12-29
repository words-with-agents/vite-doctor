import { existsSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "pathe";
import type { DoctorConfig } from "../config.js";
import type {
  Diagnostic,
  FixEdit,
  DoctorRule,
  DoctorRunResult,
  DoctorSeverity,
  DoctorFramework,
  ProjectInfo,
  SourceRange,
} from "../primitives.js";
import { unresolvedRuntimeInventory } from "./runtime-packages.js";
import type { GraphSummary } from "./cache-store.js";
import { defaultConfigDiagnosticMetadata } from "../diagnostic-metadata.js";
import { pruneBaselineEntries, type Baseline, type BaselineEntry } from "./baseline.js";
import {
  applyDiagnosticPolicy,
  settleDiagnosticIdentity,
  type DiagnosticOccurrences,
  type DiagnosticPolicyResult,
} from "./diagnostic-policy.js";
import { hasRuleSourceCoverage, isTestFileHandle } from "./facts.js";
import { collectExternalGitChanges } from "./git-change-ranges.js";
import { reportUnusedConfigSuppressions, reportInlineSuppressions } from "./unused-suppressions.js";
import {
  analyzesTestFiles,
  fileRuleConfig,
  topLevelRuleConfig,
  type ScanSession,
} from "./scan-session.js";
import { GitChangeUnavailableError, type ScanFileEntry } from "./source-inventory.js";
import { scoreDiagnostics } from "./scoring.js";
import { VERSION, isPathInside, isRecord, sha256, readFileSyncIfExists } from "./utils.js";
import type { DoctorDiagnosticHandle } from "../diagnostics.js";
import { allDiagnosticCodesByRuleId, allDiagnostics } from "../diagnostic-code-map.js";
import { doctorInternalDiagnostics } from "../internal-diagnostic-handles.js";
import type { Diagnostic as NosticsDiagnostic } from "nostics";

export const scopedReportLocations = Symbol("scoped report locations");

type ScopedReportLocations = {
  [scopedReportLocations]?: readonly { file: string; range: SourceRange }[];
};

export type AnchoredDiagnostic = Diagnostic & { fingerprintAnchor?: string };

export async function applyPolicyFilters(
  session: ScanSession,
): Promise<{ affectedFileCount: number | undefined; baselineSelection: string | undefined }> {
  const occurrences: DiagnosticOccurrences = new Map();
  session.diagnostics = settleDiagnosticIdentity(session.diagnostics, occurrences);
  const fingerprintAt: BaselineFingerprint = (diagnostic, projectRoot) => {
    if (projectRoot === session.root || !diagnostic.fingerprint) return diagnostic.fingerprint;
    const source =
      (diagnostic as AnchoredDiagnostic).fingerprintAnchor === undefined
        ? sourceTextFor(session, diagnostic.file)
        : null;
    const entry = occurrences.get(diagnostic.fingerprint);
    if (
      (entry?.fingerprint ?? diagnostic.fingerprint) !==
      createDiagnosticFingerprint(session.root, diagnostic, source)
    )
      return diagnostic.fingerprint;
    const fingerprint = createDiagnosticFingerprint(projectRoot, diagnostic, source);
    return entry ? sha256(`${fingerprint}:${entry.occurrence}`) : fingerprint;
  };
  reportInlineSuppressions(session, occurrences);
  reportUnusedConfigSuppressions(session);
  reportDefaultDeclarativeConfig(session);
  const budgetDiagnostics = session.diagnostics;
  const affectedFileCount = await applyReportEligibility(session);
  applySeverityFilter(session);
  const beforeOverlapSelection = session.diagnostics;
  const result = applyDiagnosticPolicy(
    {
      root: session.root,
      config: session.config,
      options: session.options,
      diagnostics: beforeOverlapSelection,
      budgetDiagnostics,
      packageRoots: baselinePackageRoots(session),
      completeRun: isCompleteRun(session),
      fingerprintAt,
      deferBaselineWrite: session.deferBaselineWrite,
    },
    (eligible, passesBaseline) => {
      const baselineDiagnostics = preferModuleStateDiagnostics(eligible);
      return {
        baselineDiagnostics,
        reportDiagnostics: preferFunctionCloneDiagnostics(
          session.root,
          baselineDiagnostics,
          passesBaseline,
        ),
      };
    },
  );
  session.diagnostics = groupSites(result.diagnostics);
  session.suppressedDiagnostics = result.suppressedDiagnostics;
  if (session.options.baseline) {
    const resolvedEntries = resolvedBaselineEntries(
      session,
      beforeOverlapSelection,
      fingerprintAt,
      result.matchedBudgets,
    );
    settleBaselineTotals(session, result, resolvedEntries);
    reportResolvedBaselineEntries(session, result.currentBaselines, resolvedEntries);
  }
  for (const diagnostic of [...session.diagnostics, ...session.suppressedDiagnostics])
    delete (diagnostic as AnchoredDiagnostic).fingerprintAnchor;
  return { affectedFileCount, baselineSelection: result.baselineSelection };
}

type BaselineFingerprint = (diagnostic: Diagnostic, projectRoot: string) => string | undefined;

function groupSites(diagnostics: Diagnostic[]): Diagnostic[] {
  const groups = new Map<string, Diagnostic[]>();
  for (const diagnostic of diagnostics) {
    if (!diagnostic.siteGroup) continue;
    const key = JSON.stringify([
      diagnostic.ruleId,
      diagnostic.siteGroup.key,
      diagnostic.severity,
      diagnostic.confidence,
    ]);
    const group = groups.get(key);
    if (group) group.push(diagnostic);
    else groups.set(key, [diagnostic]);
  }
  const merged = new Map<Diagnostic, Diagnostic | null>();
  for (const group of groups.values()) {
    group.sort(
      (a, b) => a.file.localeCompare(b.file) || (a.range?.start ?? -1) - (b.range?.start ?? -1),
    );
    const [first, ...rest] = group;
    for (const site of rest) merged.set(site, null);
    if (!rest.length) continue;
    merged.set(first, {
      ...first,
      fix: groupedFix(first, group),
      related: [
        ...(first.related ?? []),
        ...rest.map((site) => ({
          file: site.file,
          range: site.range,
          groupedSite: true as const,
          message:
            !site.suggestion || site.suggestion === first.suggestion
              ? site.siteGroup!.label
              : `${site.siteGroup!.label} ${site.suggestion}`,
        })),
      ],
    });
  }
  if (!merged.size) return diagnostics;
  return diagnostics.flatMap((diagnostic) => {
    const next = merged.get(diagnostic);
    return next === undefined ? [diagnostic] : next ? [next] : [];
  });
}

function groupedFix(first: Diagnostic, group: Diagnostic[]): Diagnostic["fix"] {
  const kind = first.fix?.kind;
  if (!kind) return null;
  const edits: FixEdit[] = [];
  for (const site of group) {
    if (site.file !== first.file || site.fix?.kind !== kind || !site.fix.edits.length) return null;
    for (const edit of site.fix.edits) edits.push(edit);
  }
  edits.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
  const combined: FixEdit[] = [];
  for (const edit of edits) {
    const previous = combined.at(-1);
    if (previous) {
      if (
        edit.range.start === previous.range.start &&
        edit.range.end === previous.range.end &&
        edit.text === previous.text
      )
        continue;
      if (edit.range.start === previous.range.start || edit.range.start < previous.range.end)
        return null;
    }
    combined.push(edit);
  }
  return {
    kind,
    message: `Apply the edit at each of the ${group.length} sites.`,
    edits: combined,
  };
}

function baselinePackageRoots(session: ScanSession): string[] {
  if (!session.options.baselinePerPackage) return [];
  return (session.project.workspacePackages ?? []).map((item) => item.root);
}

const moduleStateReplacements = new Map([
  ["NUXT0105", "NUXT0084"],
  ["NITRO0023", "NITRO0035"],
]);

function preferModuleStateDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  const overlapKey = ({ code, file, range }: Diagnostic) => {
    if (!range) return undefined;
    const preferred = moduleStateReplacements.get(code) ?? code;
    if (preferred !== "NUXT0084" && preferred !== "NITRO0035") return undefined;
    return JSON.stringify([preferred, file, range.start, range.end]);
  };
  const winners = new Map<string, Diagnostic>();
  for (const diagnostic of diagnostics) {
    const key = overlapKey(diagnostic);
    if (!key) continue;
    const winner = winners.get(key);
    const rank = severityRank(diagnostic.severity);
    if (
      !winner ||
      rank > severityRank(winner.severity) ||
      (rank === severityRank(winner.severity) && !moduleStateReplacements.has(diagnostic.code))
    )
      winners.set(key, diagnostic);
  }
  if (!winners.size) return diagnostics;
  return diagnostics.filter((diagnostic) => {
    const key = overlapKey(diagnostic);
    return !key || winners.get(key)?.code === diagnostic.code;
  });
}

function preferFunctionCloneDiagnostics(
  root: string,
  diagnostics: Diagnostic[],
  passesBaseline: (diagnostic: Diagnostic) => boolean,
): Diagnostic[] {
  if (!diagnostics.some(({ code }) => code === "DOC0009")) return diagnostics;
  interface Member {
    file: string;
    start: number;
    end: number;
    nameStart: number;
  }
  const byFile = new Map<string, Map<number, Member & { owner: string }>>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.code !== "TS0023" || !passesBaseline(diagnostic)) continue;
    const canonical = diagnostic.related?.[0];
    const members: unknown = diagnostic.data?.members;
    if (!canonical?.range || !Array.isArray(members)) continue;
    const owner = `${canonical.file}\0${canonical.range.start}`;
    for (const location of [diagnostic, canonical]) {
      const range = location.range;
      if (!range) continue;
      const member = (members as Member[]).find(
        ({ file, nameStart }) => range.start === nameStart && resolve(root, file) === location.file,
      );
      if (!member) continue;
      const extents = byFile.get(location.file) ?? new Map();
      extents.set(member.start, { ...member, owner });
      byFile.set(location.file, extents);
    }
  }
  const ownersOf = ({ file, range }: { file: string; range?: SourceRange }) => {
    const owners = new Set<string>();
    if (range)
      for (const extent of byFile.get(file)?.values() ?? [])
        if (range.start >= extent.start && range.end <= extent.end) owners.add(extent.owner);
    return owners;
  };
  return diagnostics.filter((diagnostic) => {
    if (diagnostic.code !== "DOC0009" || !diagnostic.related?.length) return true;
    const primaryOwners = ownersOf(diagnostic);
    const relatedOwners = diagnostic.related.map(ownersOf);
    return ![...primaryOwners].some((owner) => relatedOwners.every((owners) => owners.has(owner)));
  });
}

// Whether a Diagnostic the run does not report is proof that its finding is gone. A threshold
// above info drops findings before the baseline sees them, so resolution is unproven there too.
function isCompleteRun(session: ScanSession): boolean {
  const { options } = session;
  return (
    !session.scopedReport &&
    !options.rules &&
    !options.analyses &&
    meetsMinimumSeverity(session, "info")
  );
}

type ResolvedBaselineEntry = BaselineEntry & { ruleId: string; file: string };
type ResolvedBaselineEntries = (
  baseline: Baseline,
  projectScoped: boolean,
) => ResolvedBaselineEntry[];

// A missing fingerprint only proves resolution when a full run covered the recorded file,
// or proved that the file or required syntax is gone. For Rules that execute or report across
// files, the baseline location alone does not identify the inputs needed to reproduce the finding,
// so only count their entries when the run has no known gaps in project coverage.
// A run can have one baseline per workspace package, so they share the project-wide lookups.
function resolvedBaselineEntries(
  session: ScanSession,
  emittedDiagnostics: Diagnostic[],
  fingerprintAt: BaselineFingerprint,
  matchedBudgets: ReadonlySet<string>,
): ResolvedBaselineEntries {
  let reported: { projectRoot: string; fingerprints: Set<string | undefined> } | undefined;
  let lookups:
    | { coverage: ReturnType<typeof ruleCoverage>; rules: Map<string, DoctorRule> }
    | undefined;
  return (baseline, projectScoped) => {
    const { root } = session;
    const { projectRoot } = baseline;
    if (reported?.projectRoot !== projectRoot)
      reported = {
        projectRoot,
        fingerprints: new Set(
          emittedDiagnostics.map((diagnostic) => fingerprintAt(diagnostic, projectRoot)),
        ),
      };
    const { fingerprints } = reported;
    lookups ??= {
      coverage: ruleCoverage(session),
      rules: new Map(session.enabledRules.map((rule) => [rule.meta.id, rule])),
    };
    const { coverage, rules } = lookups;
    const coversProjectInputs =
      projectScoped &&
      root === projectRoot &&
      session.config.include === undefined &&
      !session.config.exclude?.length &&
      !session.hasGitIgnoredSources &&
      !session.project.evidenceGaps?.length;
    return baseline.entries.filter((entry): entry is ResolvedBaselineEntry => {
      const { fingerprint, ruleId, file } = entry;
      if (
        (entry.budget?.group === undefined && fingerprints.has(fingerprint)) ||
        matchedBudgets.has(fingerprint) ||
        !ruleId ||
        !file
      )
        return false;
      const rule = rules.get(ruleId);
      if (!rule || coverage.partial.has(ruleId) || !topLevelRuleConfig(session, ruleId).enabled)
        return false;
      const crossFile =
        (rule.meta.execution ?? "file") !== "file" || rule.meta.reportScope === "project";
      const path = resolve(projectRoot, file);
      if (
        (projectRoot !== root && !isPathInside(root, path)) ||
        coverage.unproven.has(relative(root, path)) ||
        !fileRuleConfig(session, ruleId, path).enabled
      )
        return false;
      if (crossFile) return coversProjectInputs;
      const handle = session.handlesByPath.get(path);
      if (handle && isTestFileHandle(handle) && !analyzesTestFiles(rule)) return false;
      return handle ? hasRuleSourceCoverage(rule, handle) : !existsSync(path);
    });
  };
}

function settleBaselineTotals(
  session: ScanSession,
  result: DiagnosticPolicyResult,
  resolvedEntries: ResolvedBaselineEntries,
): void {
  const { recorded } = result;
  const provable = isCompleteRun(session) && recorded.every((baseline) => baseline.current);
  const resolved = recorded.map((baseline) => (provable ? resolvedEntries(baseline, true) : []));
  session.baselineSummary = {
    recorded: recorded.reduce((sum, baseline) => sum + baseline.entries.length, 0),
    ...(provable ? { resolved: resolved.reduce((sum, entries) => sum + entries.length, 0) } : {}),
    added: result.diagnostics.filter(
      (diagnostic) => diagnostic.code !== "DOC0039" && !result.isRecorded(diagnostic),
    ).length,
  };
  if (session.options.pruneBaseline && !session.deferBaselineWrite)
    for (const [index, baseline] of recorded.entries())
      pruneBaselineEntries(baseline, resolved[index]);
}

function reportResolvedBaselineEntries(
  session: ScanSession,
  baselines: readonly Baseline[],
  resolvedEntries: ResolvedBaselineEntries,
): void {
  const { root } = session;
  if (!isCompleteRun(session)) return;
  const ruleId = "doctor/baseline/resolved-entries";
  const diagnostics: Diagnostic[] = [];
  for (const baseline of baselines) {
    const severity = configuredDiagnosticSeverity(session, ruleId, baseline.file, "info");
    if (!severity) continue;
    const resolved = resolvedEntries(baseline, false);
    if (!resolved.length) continue;
    const path = relative(root, baseline.file) || baseline.file;
    const findings = resolved.length === 1 ? "1 finding" : `${resolved.length} findings`;
    const diagnostic = normalizeDiagnosticFromRuleCode({
      ruleId,
      severity,
      category: "baseline",
      file: baseline.file,
      why: `Baseline "${path}" records ${findings} that this full Doctor Run no longer reports. While the entries stay, --new-only hides the same findings if they come back.`,
      suggestion: `Delete only the fingerprints listed in this Diagnostic's evidence from "${path}". Leave the other entries in place and commit the updated baseline.`,
      confidence: "proven",
      analysisPhase: "manifest",
      evidence: resolved.map((entry) => ({
        kind: "manifest" as const,
        summary: `${entry.ruleId} no longer reports fingerprint ${entry.fingerprint} in ${entry.file}.`,
        file: resolve(baseline.projectRoot, entry.file),
      })),
    });
    diagnostic.fingerprint ??= createDiagnosticFingerprint(
      root,
      diagnostic,
      sourceTextFor(session, diagnostic.file),
    );
    diagnostics.push(diagnostic);
  }
  if (diagnostics.length) pushBaselineDiagnostics(session, diagnostics);
}

// The baseline is not a source file, so its Diagnostics skip scope filtering but follow the
// same suppression policy as every other Diagnostic. The policy reads every baseline file, so
// it takes them all at once.
function pushBaselineDiagnostics(session: ScanSession, diagnostics: Diagnostic[]): void {
  const result = applyDiagnosticPolicy({
    root: session.root,
    config: session.config,
    options: { ...session.options, updateBaseline: false },
    diagnostics,
    packageRoots: baselinePackageRoots(session),
  });
  for (const diagnostic of result.diagnostics) session.diagnostics.push(diagnostic);
  for (const diagnostic of result.suppressedDiagnostics)
    session.suppressedDiagnostics.push(diagnostic);
}

export function ruleCoverage(session: ScanSession) {
  const { root } = session;
  const workspacePackages = session.project.workspacePackages ?? [];
  return {
    ran: new Set(session.enabledRules.map((rule) => rule.meta.id)),
    // A Rule that runs on only some files cannot prove a finding or suppression stale.
    partial: new Set([
      ...session.overrideOnlyRules,
      ...session.ruleOverrides.flatMap((override) =>
        [...override.rules].flatMap(([ruleId, config]) => (config.enabled ? [] : [ruleId])),
      ),
    ]),
    analyzed: new Set(session.files.map((file) => relative(root, file.path))),
    unproven: new Set(
      (session.project.evidenceGaps ?? []).flatMap((gap) =>
        gap.files.map((file) => relative(root, resolve(root, file))),
      ),
    ),
    workspacePackages,
  };
}

function reportDefaultDeclarativeConfig(session: ScanSession): void {
  const { options } = session;
  const file = options.declarativeConfigFile;
  const value = options.config;
  if (!file || !value || session.scopedReport || options.rules || options.analyses) return;
  if (!selectsOnlyDefaults(value) || !selectsOnlyDefaults(shadowedHostSettings(session, value)))
    return;
  const { ruleId, severity, category, fix } = defaultConfigDiagnosticMetadata;
  const reported = session.diagnostics.length;
  pushDiagnostic(session, {
    ruleId,
    severity,
    category,
    file,
    why: "doctor.config.json selects nothing beyond Doctor's defaults, so this Doctor Run is the same without it. Doctor needs no config file: it activates Rule Packs from the project's dependencies.",
    suggestion: fix,
    confidence: "proven",
    analysisPhase: "manifest",
  });
  session.diagnostics = [
    ...session.diagnostics.slice(0, reported),
    ...settleDiagnosticIdentity(session.diagnostics.slice(reported)),
  ];
}

function shadowedHostSettings(session: ScanSession, config: DoctorConfig) {
  const inherited = session.project.nuxt?.doctorConfig;
  return Object.fromEntries(
    (["extends", "exclude", "suppressions"] as const)
      .filter((key) => config[key] !== undefined && inherited?.[key] !== undefined)
      .map((key) => [key, inherited?.[key]]),
  );
}

// `include: []` and `extends: []` select no files or no Rules, so only these values match the defaults.
function selectsOnlyDefaults(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([key, entry]) => {
    switch (key) {
      case "$schema":
        return true;
      case "extends":
        return (
          entry === "auto" ||
          (Array.isArray(entry) && entry.length > 0 && entry.every((item) => item === "auto"))
        );
      case "exclude":
      case "overrides":
      case "suppressions":
        return Array.isArray(entry) && entry.length === 0;
      case "rules":
      case "cache":
        return isRecord(entry) && Object.keys(entry).length === 0;
      case "score":
        return (
          isRecord(entry) &&
          Object.entries(entry).every(
            ([name, weights]) =>
              name === "weights" && isRecord(weights) && Object.keys(weights).length === 0,
          )
        );
      default:
        return false;
    }
  });
}

async function applyReportEligibility(session: ScanSession): Promise<number | undefined> {
  if (!session.scopedReport) return;
  const eligibility = new Map<string, ScanFileEntry["reportEligibility"]>(
    [...session.files, ...session.testFiles].map(
      (file) => [file.path, file.reportEligibility] as const,
    ),
  );
  // Files outside the source inventory, such as package.json and pnpm-lock.yaml, still carry
  // Diagnostics and manifest evidence, so their changed lines count like a source file's.
  const affected =
    session.options.affectedFiles &&
    new Set(session.options.affectedFiles.map((file) => resolve(session.root, file)));
  if (!session.gitChanges) {
    for (const path of affected ?? []) {
      if (!eligibility.has(path) && statSync(path, { throwIfNoEntry: false })?.isFile()) {
        eligibility.set(path, { kind: "file" });
      }
    }
  }
  for (const change of session.gitChanges?.files ?? []) {
    if (!change.path) continue;
    const path = resolve(session.root, change.path);
    if (!eligibility.has(path) && (!affected || affected.has(path)))
      eligibility.set(path, {
        kind: "changed-lines",
        get ranges() {
          return change.reportRanges;
        },
      });
  }
  const projectRules = new Set(
    session.enabledRules
      .filter(
        ({ meta }) =>
          meta.execution === "manifest" ||
          meta.execution === "workspace" ||
          meta.reportScope === "project",
      )
      .map(({ meta }) => meta.id),
  );
  const manifestEvidence = (diagnostic: Diagnostic) =>
    !projectRules.has(diagnostic.ruleId)
      ? []
      : (diagnostic.evidence ?? []).flatMap(({ kind, file, range }) =>
          kind === "manifest" && file && range
            ? [{ file: resolve(session.root, file), range }]
            : [],
        );
  const external = new Map<string, NonNullable<ScanFileEntry["reportEligibility"]>>();
  if (session.gitChanges) {
    const files = new Set<string>();
    for (const diagnostic of session.diagnostics) {
      for (const { file } of manifestEvidence(diagnostic)) {
        if (!isPathInside(session.root, file) && (!affected || affected.has(file))) files.add(file);
      }
    }
    if (files.size) {
      const changes = await collectExternalGitChanges(
        session.root,
        session.gitChanges.base,
        [...files],
        session.options.since,
      );
      if (changes.status === "unavailable") throw new GitChangeUnavailableError(changes);
      for (const change of changes.files) {
        if (!change.path) continue;
        external.set(resolve(session.root, change.path), {
          kind: "changed-lines",
          get ranges() {
            return change.reportRanges;
          },
        });
      }
    }
  }
  const texts = new Map<string, string | undefined>();
  const sources = {
    get(file: string) {
      const handle = session.handlesByPath.get(file);
      if (handle) return handle.text;
      if (!texts.has(file)) texts.set(file, readTextOrUndefined(file));
      return texts.get(file);
    },
  };
  // Parser evidence about files outside the change belongs to the full run, not this report.
  if (session.project.evidenceGaps)
    session.project.evidenceGaps = session.project.evidenceGaps.filter(
      (gap) =>
        !gap.files.length ||
        (gap.source !== "script-parser" && gap.source !== "vue-sfc-parser") ||
        gap.files.some((file) => eligibility.get(file)),
    );
  const onChangedLine = (
    file: string,
    range: SourceRange,
    fileEligibility = eligibility.get(file),
  ) => {
    if (!fileEligibility) return false;
    if (fileEligibility.kind === "file") return true;
    const endLine = diagnosticEndLine(range, sources.get(file));
    return fileEligibility.ranges.some(
      (changed) => range.line <= changed.endLine && endLine >= changed.startLine,
    );
  };
  session.diagnostics = session.diagnostics.filter(
    (diagnostic: Diagnostic & ScopedReportLocations) => {
      const scopeLocations = diagnostic[scopedReportLocations];
      delete diagnostic[scopedReportLocations];
      // A live target, such as a deployed MCP server, runs the whole project rather than the
      // change, so a Git-scoped report keeps what it showed unless files were explicitly limited.
      if (session.gitChanges && !affected && diagnostic.origin?.live?.length) return true;
      const locations = [diagnostic, ...(diagnostic.related ?? [])];
      const located = locations.some((location) => {
        if (location.range) return onChangedLine(location.file, location.range);
        return diagnostic.range === undefined && eligibility.get(location.file) !== undefined;
      });
      // A manifest or lockfile entry is the cause of the finding even when the finding is
      // reported elsewhere, such as a lockfile route that reaches a second copy.
      return (
        located ||
        scopeLocations?.some(({ file, range }) => onChangedLine(file, range)) ||
        manifestEvidence(diagnostic).some(({ file, range }) =>
          onChangedLine(file, range, eligibility.get(file) ?? external.get(file)),
        )
      );
    },
  );
  if (!session.gitChanges) {
    return [...eligibility.values()].filter((entry) => entry?.kind === "file").length;
  }
}

function readTextOrUndefined(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function diagnosticEndLine(range: NonNullable<Diagnostic["range"]>, source?: string): number {
  if (!source || range.end <= range.start) return range.line;
  const newlines = source.slice(range.start, range.end - 1).match(/\n/g)?.length ?? 0;
  return range.line + newlines;
}

function applySeverityFilter(session: ScanSession): void {
  if (!session.options.severity) return;
  session.diagnostics = session.diagnostics.filter((diagnostic) =>
    meetsMinimumSeverity(session, diagnostic.severity),
  );
}

export function meetsMinimumSeverity(session: ScanSession, severity: DoctorSeverity): boolean {
  const minimum = session.options.severity;
  return !minimum || severityRank(severity) >= severityRank(minimum);
}

function severityRank(severity: DoctorSeverity): number {
  if (severity === "blocker") return 4;
  if (severity === "error") return 3;
  if (severity === "warn") return 2;
  return 1;
}

export function createResult(
  project: ProjectInfo,
  root: string,
  diagnostics: Diagnostic[],
  suppressedDiagnostics: Diagnostic[],
  config: DoctorConfig,
  timings?: Record<string, number>,
  phases?: Record<string, number>,
  graph?: GraphSummary,
  scope: DoctorRunResult["scope"] = { mode: "all", files: 0 },
): DoctorRunResult {
  const scoring = scoreDiagnostics(diagnostics, config);
  return {
    version: VERSION,
    reportVersion: 4,
    framework: rootFramework(project),
    root,
    scope,
    score: scoring.score,
    categoryScores: scoring.categoryScores,
    summary: scoring.summary,
    diagnostics,
    suppressedDiagnostics,
    timings,
    phases,
    graph,
    project,
  };
}

// A single-package run's framework is the root's own, including a caller's override. In a
// workspace the run framework is a pick across packages, so the root reports its own entry.
function rootFramework(project: ProjectInfo): DoctorFramework {
  const packages = project.workspacePackages ?? [];
  if (packages.length <= 1) return project.framework;
  return packages.find((item) => item.root === ".")?.framework ?? project.framework;
}

export function createDiagnosticFingerprint(
  root: string,
  diagnostic: AnchoredDiagnostic,
  source: string | null,
): string {
  const rel = relative(root, diagnostic.file);
  if (diagnostic.fingerprintAnchor !== undefined)
    return sha256(`${diagnostic.ruleId}\0${rel}\0${diagnostic.fingerprintAnchor}`);
  const anchor = nearestAnchor(source ?? "", diagnostic.range?.start ?? 0);
  const message = diagnostic.why.replace(/\s+/g, " ");
  return sha256(`${diagnostic.ruleId}:${rel}:${anchor}:${message}`);
}

export function sourceTextFor(session: ScanSession, file: string): string | null {
  const path = resolve(session.root, file);
  const handle = session.handlesByPath.get(path);
  if (handle) return handle.text;
  const cached = session.sourceTexts.get(path);
  if (cached !== undefined) return cached;
  const text = readFileSyncIfExists(path);
  session.sourceTexts.set(path, text);
  return text;
}

export function normalizeDiagnostic(input: DoctorDiagnosticNormalizationInput): Diagnostic {
  const diagnostic = input.diagnostic;
  // Clearing Error.stack releases V8's lazy CallSiteInfo frames, which otherwise retain rule
  // visitor closures and every AST / scope cache they closed over for the entire Doctor run.
  if (diagnostic instanceof Error) diagnostic.stack = undefined;
  const code = diagnostic.name;
  if (!code) throw doctorInternalDiagnostics.DOC0014({ ruleId: input.ruleId });
  if (!diagnostic.fix) throw doctorInternalDiagnostics.DOC0021({ ruleId: input.ruleId, code });
  assertFixAddsRemedy(input.ruleId, code, diagnostic.why, diagnostic.fix);
  return {
    ...input,
    diagnostic,
    code,
    why: diagnostic.why,
    docs: diagnostic.docs,
    sources: diagnostic.sources,
    message: diagnostic.why,
    suggestion: diagnostic.fix,
  };
}

function assertFixAddsRemedy(ruleId: string, code: string, why: string, fix: string | undefined) {
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
  if (fix !== undefined && normalize(fix) === normalize(why))
    throw doctorInternalDiagnostics.DOC0041({ ruleId, code });
}

type DoctorDiagnosticNormalizationInput = Partial<Diagnostic> & {
  diagnostic: NosticsDiagnostic;
  ruleId: string;
  severity: Diagnostic["severity"];
  category: string;
  file: string;
};

export function normalizeDiagnosticFromRuleCode(
  input: Partial<Diagnostic> & {
    ruleId: string;
    severity: Diagnostic["severity"];
    category: string;
    file: string;
    message?: string;
    why?: string;
    suggestion?: string;
  },
): Diagnostic {
  const code = input.code ?? allDiagnosticCodesByRuleId[input.ruleId] ?? "DOC9999";
  const why = input.why ?? input.message ?? input.diagnostic?.why ?? "Doctor diagnostic";
  const fix = input.suggestion ?? input.diagnostic?.fix ?? input.fix?.message;
  if (!fix) throw doctorInternalDiagnostics.DOC0021({ ruleId: input.ruleId, code });
  const handles: Readonly<Partial<Record<string, DoctorDiagnosticHandle>>> = allDiagnostics;
  const diagnostic = input.diagnostic ?? handles[code]?.({ why, fix, sources: input.sources });
  if (!diagnostic) {
    throw doctorInternalDiagnostics.DOC0013({ ruleId: input.ruleId, code });
  }
  if (diagnostic instanceof Error) diagnostic.stack = undefined;
  assertFixAddsRemedy(input.ruleId, diagnostic.name, diagnostic.why, diagnostic.fix);
  return {
    ...input,
    diagnostic,
    code: diagnostic.name,
    why: diagnostic.why,
    docs: diagnostic.docs,
    sources: diagnostic.sources,
    message: diagnostic.why,
    suggestion: diagnostic.fix,
  };
}

const ANCHOR_PATTERN =
  /\b(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+(?:([A-Za-z_$][\w$]*)|(\{[^}\n]*\}|\[[^\]\n]*\]))|<([A-Z][\w.-]*)\b/g;

type AnchorIndex = { starts: number[]; ends: number[]; names: string[] };

// Findings arrive mostly file by file, so a few recent sources are enough.
const anchorIndexes = new Map<string, AnchorIndex>();
const ANCHOR_INDEX_LIMIT = 4;

function anchorName(match: RegExpMatchArray): string {
  return match.at(1) ?? match.at(2) ?? match.at(3) ?? match.at(4) ?? "file";
}

function anchorIndex(source: string): AnchorIndex {
  const known = anchorIndexes.get(source);
  if (known) return known;
  const index: AnchorIndex = { starts: [], ends: [], names: [] };
  for (const match of source.matchAll(ANCHOR_PATTERN)) {
    index.starts.push(match.index);
    index.ends.push(match.index + match[0].length);
    index.names.push(anchorName(match));
  }
  if (anchorIndexes.size >= ANCHOR_INDEX_LIMIT)
    anchorIndexes.delete(anchorIndexes.keys().next().value!);
  anchorIndexes.set(source, index);
  return index;
}

function nearestAnchor(source: string, offset: number): string {
  const { starts, ends, names } = anchorIndex(source);
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ends[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  let anchor = names[low - 1] ?? "file";
  // A match the offset cuts in two reads differently on the text before the offset.
  if (starts[low] < offset)
    for (const match of source.slice(starts[low], offset).matchAll(ANCHOR_PATTERN))
      anchor = anchorName(match);
  return anchor;
}

export function configuredDiagnosticSeverity(
  session: ScanSession,
  ruleId: string,
  file: string,
  fallback: DoctorSeverity,
): DoctorSeverity | undefined {
  const config = fileRuleConfig(session, ruleId, file);
  return config.enabled ? (config.severity ?? fallback) : undefined;
}

export function pushDiagnostic(
  session: ScanSession,
  diagnostic: Partial<AnchoredDiagnostic> &
    ScopedReportLocations & {
      ruleId: string;
      severity: Diagnostic["severity"];
      category: string;
      message?: string;
      why?: string;
      suggestion: string;
      file: string;
    },
): void {
  const severity = configuredDiagnosticSeverity(
    session,
    diagnostic.ruleId,
    diagnostic.file,
    diagnostic.severity,
  );
  if (!severity) return;
  const normalized = normalizeDiagnosticFromRuleCode({ ...diagnostic, severity });
  session.diagnostics.push({
    ...normalized,
    fingerprint:
      normalized.fingerprint ??
      createDiagnosticFingerprint(
        session.root,
        normalized,
        diagnostic.fingerprintAnchor === undefined ? sourceTextFor(session, normalized.file) : null,
      ),
  });
}

export function reportRuntimeInventoryUnknown(session: ScanSession): void {
  for (const scope of unresolvedRuntimeInventory(session.project))
    reportUnresolvedRuntime(session, scope);
}

function reportUnresolvedRuntime(
  session: ScanSession,
  {
    root: packageRoot,
    unresolved,
    compatibility,
    manifestPath,
  }: ReturnType<typeof unresolvedRuntimeInventory>[number],
): void {
  const packageJson = resolve(session.root, packageRoot, "package.json");
  const details = [
    ...unresolved.map(
      (item) => `${item?.owner} -> ${item?.runtime}: ${item?.reason ?? "unresolved"}`,
    ),
    ...(compatibility?.state === "unknown"
      ? [`Nuxt compatibility: ${compatibility.reason ?? "unresolved"}`]
      : []),
  ];
  if (!details.length) return;
  const dangling = unresolved.flatMap((item) => (item?.danglingLink ? [item.danglingLink] : []));
  const runtimeFix = dangling.length
    ? `Reinstall dependencies with the project package manager to recreate the dangling ${dangling.map((link) => link.path).join(", ")} link${dangling.length > 1 ? "s" : ""}, then rerun Doctor.`
    : "Install project dependencies and run Doctor from the target project package. If the project uses Yarn PnP, run Doctor through Yarn so its loader is active.";
  const compatibilityFix =
    "Make the effective future.compatibilityVersion statically provable in nuxt.config, or run pnpm nuxt doctor so the Nuxt integration can record the resolved value.";
  const compatibilityUnknown = compatibility?.state === "unknown";
  pushDiagnostic(session, {
    ruleId: "doctor/inventory/unresolved-runtime",
    severity: "warn",
    category: "inventory",
    file:
      unresolved.length || !compatibilityUnknown
        ? packageJson
        : (compatibility.file ?? packageJson),
    why: `Doctor could not resolve the governing runtime graph${packageRoot === "." ? "" : ` of ${packageRoot}`}: ${details.join("; ")}`,
    suggestion: [
      unresolved.length ? runtimeFix : undefined,
      compatibilityUnknown ? compatibilityFix : undefined,
    ]
      .filter(Boolean)
      .join(" "),
    evidence: [
      ...unresolved.map((item) =>
        item?.danglingLink
          ? {
              kind: "manifest" as const,
              summary: `${item.owner} -> ${item.runtime} goes through a symlink to ${item.danglingLink.target}, which does not exist.`,
              file: item.danglingLink.path,
            }
          : {
              kind: "manifest" as const,
              summary: `${item?.owner} -> ${item?.runtime} is unresolved.`,
              file: item?.packageJsonPath,
            },
      ),
      ...(compatibility?.state === "unknown"
        ? [
            {
              kind: "manifest" as const,
              summary: "Nuxt compatibility behavior is unresolved.",
              file: compatibility.file ?? manifestPath,
            },
          ]
        : []),
    ],
    confidence: "manifest-backed",
    analysisPhase: "manifest",
  });
}
