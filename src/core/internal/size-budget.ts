import { existsSync } from "node:fs";
import { resolve } from "pathe";
import type { Diagnostic } from "../primitives.js";
import { isRecord, readFileSyncIfExists, sha256 } from "./utils.js";

/**
 * What a size-budget Diagnostic reports in `data.budget`. `subject` names what was measured, such
 * as `file` or an SFC block. A group identifies blocks with the same attributes; their bodies
 * distinguish them within that group.
 */
interface SizeBudget {
  measured: number;
  subject: string;
  sketch?: string;
  group?: string;
}

/** A budget as a baseline records it: the largest `measured` a finding may have and still count as recorded. */
export interface RecordedBudget {
  ceiling: number;
  subject: string;
  sketch?: string;
  group?: string;
}

const SKETCH_SIZE = 12;
const SKETCH_DIGITS = 6;
const SAME_FILE = 0.5;

/** Lines as an editor counts them: a final newline ends the last line instead of starting one. */
export function lineCount(text: string): number {
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

function budgetOf(diagnostic: Pick<Diagnostic, "data">): SizeBudget | undefined {
  const budget: unknown = diagnostic.data?.budget;
  return isRecord(budget) &&
    typeof budget.measured === "number" &&
    typeof budget.subject === "string"
    ? { measured: budget.measured, subject: budget.subject, ...budgetEvidence(budget) }
    : undefined;
}

function budgetEvidence(budget: Record<string, unknown>) {
  return {
    ...(typeof budget.sketch === "string" ? { sketch: budget.sketch } : {}),
    ...(typeof budget.group === "string" ? { group: budget.group } : {}),
  };
}

/** The smallest hashes of the subject's distinct lines. */
function contentSketch(text: string): string {
  const lines = new Set(text.split("\n").map((line) => line.trim()));
  lines.delete("");
  return [...lines]
    .map((line) => sha256(line).slice(0, SKETCH_DIGITS))
    .sort()
    .slice(0, SKETCH_SIZE)
    .join("");
}

export function measuredBudget(measured: number, subject: string, text: string, group?: string) {
  return {
    measured,
    subject,
    sketch: `${sha256(text)}:${contentSketch(text)}`,
    ...(group === undefined ? {} : { group }),
  };
}

function sketchHashes(sketch: string): string[] {
  const hashes = sketch.slice(sketch.indexOf(":") + 1);
  return hashes.match(new RegExp(`.{${SKETCH_DIGITS}}`, "g")) ?? [];
}

function sameContent(a: string, b: string): number {
  if (a === b && a.includes(":")) return 2;
  const left = new Set(sketchHashes(a));
  const right = new Set(sketchHashes(b));
  const smallest = [...new Set([...left, ...right])].sort().slice(0, SKETCH_SIZE);
  if (!smallest.length) return 0;
  return smallest.filter((hash) => left.has(hash) && right.has(hash)).length / smallest.length;
}

export function readRecordedBudget(entry: unknown): RecordedBudget | undefined {
  if (!isRecord(entry)) return undefined;
  const { budget, data } = entry;
  // A Doctor JSON report used as a baseline carries what the Rule measured, not a ceiling.
  const reported = isRecord(data) ? budgetOf({ data }) : undefined;
  if (reported) {
    const { measured, ...evidence } = reported;
    return { ceiling: measured, ...evidence };
  }
  if (
    isRecord(budget) &&
    typeof budget.ceiling === "number" &&
    typeof budget.subject === "string"
  ) {
    return {
      ceiling: budget.ceiling,
      subject: budget.subject,
      ...budgetEvidence(budget),
    };
  }
  return undefined;
}

/** The budget a baseline update records for `diagnostic`: its measure becomes the ceiling. */
export function recordBudget(diagnostic: Diagnostic): RecordedBudget | undefined {
  const budget = budgetOf(diagnostic);
  if (!budget) return undefined;
  const { measured, ...evidence } = budget;
  const sketch = sketchFor(diagnostic, budget);
  return { ceiling: measured, ...evidence, ...(sketch === undefined ? {} : { sketch }) };
}

function sketchFor(diagnostic: Diagnostic, budget: SizeBudget): string | undefined {
  if (budget.sketch !== undefined) return budget.sketch;
  if (budget.subject !== "file") return undefined;
  const text = readFileSyncIfExists(diagnostic.file);
  return text === null ? undefined : contentSketch(text);
}

interface BudgetLedgerEntry {
  fingerprint: string;
  ruleId?: string;
  file?: string;
  budget?: RecordedBudget;
}

export interface BudgetLedgerBaseline {
  projectRoot: string;
  entries: readonly BudgetLedgerEntry[];
}

function indexBaseline({ projectRoot, entries }: BudgetLedgerBaseline) {
  const byFingerprint = new Map<string, BudgetLedgerEntry>();
  for (const entry of entries) {
    const { fingerprint } = entry;
    if (!byFingerprint.has(fingerprint)) byFingerprint.set(fingerprint, entry);
  }
  return { projectRoot, byFingerprint };
}

/**
 * Decides whether a budget Diagnostic is within a recorded ceiling. Use the fingerprint for
 * unique subjects at the same path, and content evidence for repeated blocks or missing paths.
 */
export class BudgetLedger {
  private readonly ceilings = new Map<string, number>();
  private readonly contentMatches = new Map<string, { ceiling: number; from: string }>();
  private readonly keyed = new Set<string>();
  private readonly ambiguous = new Set<string>();

  constructor(
    baselines: readonly BudgetLedgerBaseline[],
    diagnostics: readonly Diagnostic[],
    fingerprintAt: (diagnostic: Diagnostic, projectRoot: string) => string | undefined,
  ) {
    let indexed: ReturnType<typeof indexBaseline>[] | undefined;
    const unmatched: Diagnostic[] = [];
    for (const diagnostic of diagnostics) {
      const budget = budgetOf(diagnostic);
      if (!budget) continue;
      indexed ??= baselines.map(indexBaseline);
      if (budget.group !== undefined) {
        if (!this.keyBlock(indexed, diagnostic, budget, fingerprintAt)) unmatched.push(diagnostic);
        continue;
      }
      let found = false;
      for (const { projectRoot, byFingerprint } of indexed) {
        const fingerprint = fingerprintAt(diagnostic, projectRoot);
        if (fingerprint === undefined) continue;
        const entry = byFingerprint.get(fingerprint);
        if (!entry) continue;
        found = true;
        this.ceilings.set(
          diagnostic.fingerprint ?? "",
          Math.max(this.ceilings.get(diagnostic.fingerprint ?? "") ?? 0, ledgerCeiling(entry)),
        );
      }
      if (!found) unmatched.push(diagnostic);
    }
    if (unmatched.length) this.matchContent(baselines, unmatched);
  }

  /** Whether a recorded entry covers `diagnostic`; undefined when it is not a budget Diagnostic. */
  allows(diagnostic: Diagnostic): boolean | undefined {
    const budget = budgetOf(diagnostic);
    if (!budget) return undefined;
    const key = diagnostic.fingerprint ?? "";
    const ceiling = this.ceilings.get(key) ?? this.contentMatches.get(key)?.ceiling;
    return ceiling !== undefined && budget.measured <= ceiling;
  }

  /**
   * Fingerprints of entries that still stand for a finding, so they are not resolved: those
   * matched by content, and those whose candidates tie, which cannot be told apart but are not gone.
   */
  claimed(): Set<string> {
    return new Set([
      ...[...this.contentMatches.values()].map(({ from }) => from),
      ...this.keyed,
      ...this.ambiguous,
    ]);
  }

  /**
   * A block of a group takes the ceiling of the entry with its own fingerprint (group and
   * occurrence) when the recorded content is exactly its content. Identical blocks are told apart
   * by occurrence, and a reordered or edited block does not borrow another block's ceiling.
   */
  private keyBlock(
    baselines: readonly ReturnType<typeof indexBaseline>[],
    diagnostic: Diagnostic,
    budget: SizeBudget,
    fingerprintAt: (diagnostic: Diagnostic, projectRoot: string) => string | undefined,
  ): boolean {
    let found = false;
    for (const { projectRoot, byFingerprint } of baselines) {
      const fingerprint = fingerprintAt(diagnostic, projectRoot);
      if (fingerprint === undefined) continue;
      const entry = byFingerprint.get(fingerprint);
      const recorded = entry?.budget;
      if (
        !entry ||
        !recorded?.sketch ||
        recorded.sketch !== budget.sketch ||
        recorded.group !== budget.group
      )
        continue;
      found = true;
      this.keyed.add(entry.fingerprint);
      this.ceilings.set(
        diagnostic.fingerprint ?? "",
        Math.max(this.ceilings.get(diagnostic.fingerprint ?? "") ?? 0, recorded.ceiling),
      );
    }
    return found;
  }

  private matchContent(
    baselines: readonly BudgetLedgerBaseline[],
    diagnostics: readonly Diagnostic[],
  ): void {
    const recorded = new RecordedContent(
      baselines.flatMap(({ projectRoot, entries }) =>
        entries.flatMap(({ fingerprint, ruleId, file, budget }) =>
          budget?.sketch && file && !this.keyed.has(fingerprint)
            ? [
                {
                  fingerprint,
                  ruleId,
                  path: resolve(projectRoot, file),
                  budget,
                  sketch: budget.sketch,
                },
              ]
            : [],
        ),
      ),
    );
    const candidates: ContentMatch[] = [];
    const missing = new Map<string, boolean>();
    for (const diagnostic of diagnostics) {
      const budget = budgetOf(diagnostic);
      const sketch = budget && sketchFor(diagnostic, budget);
      if (!budget || !sketch || !diagnostic.fingerprint) continue;
      for (const entry of recorded.similarTo(sketch)) {
        if (
          entry.ruleId !== diagnostic.ruleId ||
          entry.budget.group !== budget.group ||
          (budget.group === undefined && entry.budget.subject !== budget.subject)
        )
          continue;
        const { path } = entry;
        const samePath = path === diagnostic.file;
        if (samePath) {
          if (budget.group === undefined) continue;
        } else {
          if (!missing.has(path)) missing.set(path, !existsSync(path));
          if (!missing.get(path)) continue;
        }
        const similarity = sameContent(sketch, entry.sketch);
        if (similarity < SAME_FILE) continue;
        candidates.push({
          key: diagnostic.fingerprint,
          from: entry.fingerprint,
          ceiling: entry.budget.ceiling,
          score: similarity + (samePath ? 3 : 0),
        });
      }
    }
    const bestByFinding = uniqueBest(candidates, "key");
    const bestByEntry = uniqueBest(candidates, "from");
    for (const { match, tied } of bestByFinding.values()) {
      const other = bestByEntry.get(match.from);
      if (!tied && other?.match === match && !other.tied) this.contentMatches.set(match.key, match);
    }
    for (const { key, from, score } of candidates) {
      const finding = bestByFinding.get(key);
      const entry = bestByEntry.get(from);
      if (
        score === finding?.match.score &&
        (finding.tied || (score === entry?.match.score && entry.tied))
      )
        this.ambiguous.add(from);
    }
  }
}

interface RecordedSketch {
  fingerprint: string;
  ruleId?: string;
  path: string;
  budget: RecordedBudget;
  sketch: string;
}

/** Recorded entries by the hashes in their sketches, to find those `sameContent` can accept. */
class RecordedContent {
  private readonly positions = new Map<string, number[]>();

  constructor(private readonly entries: readonly RecordedSketch[]) {
    for (const [position, { sketch }] of entries.entries()) {
      for (const key of sketchKeys(sketch)) {
        const positions = this.positions.get(key);
        if (positions) positions.push(position);
        else this.positions.set(key, [position]);
      }
    }
  }

  /**
   * Every entry that can score `SAME_FILE` against `sketch`, in recorded order, and some that
   * cannot. Such an entry shares at least `shared` keys, so it has one of the rarest keys even
   * when `shared - 1` are left out. Leaving out the commonest skips lines most files have.
   */
  similarTo(sketch: string): RecordedSketch[] {
    const keys = sketchKeys(sketch);
    const shared = Math.ceil(Math.min(keys.length, SKETCH_SIZE) * SAME_FILE);
    const rarest = keys
      .map((key) => this.positions.get(key) ?? [])
      .sort((a, b) => a.length - b.length)
      .slice(0, keys.length - shared + 1);
    return [...new Set(rarest.flat())]
      .sort((a, b) => a - b)
      .flatMap((position) => this.entries[position] ?? []);
  }
}

// Two texts without lines match only when their sketches are identical.
function sketchKeys(sketch: string): string[] {
  const hashes = sketchHashes(sketch);
  return hashes.length ? [...new Set(hashes)] : [sketch];
}

interface ContentMatch {
  key: string;
  from: string;
  ceiling: number;
  score: number;
}

function uniqueBest(candidates: ContentMatch[], groupBy: "key" | "from") {
  const best = new Map<string, { match: ContentMatch; tied: boolean }>();
  for (const match of candidates) {
    const key = match[groupBy];
    const previous = best.get(key);
    if (!previous || match.score > previous.match.score) best.set(key, { match, tied: false });
    else if (match.score === previous.match.score) previous.tied = true;
  }
  return best;
}

// An entry without a ceiling, such as a plain fingerprint list, records the finding itself.
function ledgerCeiling(entry: BudgetLedgerEntry): number {
  return entry.budget?.ceiling ?? Number.POSITIVE_INFINITY;
}
