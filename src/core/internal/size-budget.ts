import { existsSync } from "node:fs";
import { resolve } from "pathe";
import type { Diagnostic } from "../primitives.js";
import { isRecord, readFileSyncIfExists, sha256 } from "./utils.js";

/**
 * What a size-budget Diagnostic reports in `data.budget`. `subject` names what was measured, such
 * as `file` or an SFC block, and stays the same when the file is renamed.
 */
interface SizeBudget {
  measured: number;
  subject: string;
}

/** A budget as a baseline records it: the largest `measured` a finding may have and still count as recorded. */
export interface RecordedBudget {
  ceiling: number;
  subject: string;
  /** Lets the budget follow its file to a new path. */
  sketch?: string;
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
    ? { measured: budget.measured, subject: budget.subject }
    : undefined;
}

/** The smallest hashes of a file's distinct lines. Two versions of one file share most of them. */
function contentSketch(text: string): string {
  const lines = new Set(text.split("\n").map((line) => line.trim()));
  lines.delete("");
  return [...lines]
    .map((line) => sha256(line).slice(0, SKETCH_DIGITS))
    .sort()
    .slice(0, SKETCH_SIZE)
    .join("");
}

function sketchHashes(sketch: string): string[] {
  return sketch.match(new RegExp(`.{${SKETCH_DIGITS}}`, "g")) ?? [];
}

function sameContent(a: string, b: string): number {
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
  if (reported) return { ceiling: reported.measured, subject: reported.subject };
  if (
    isRecord(budget) &&
    typeof budget.ceiling === "number" &&
    typeof budget.subject === "string"
  ) {
    return {
      ceiling: budget.ceiling,
      subject: budget.subject,
      ...(typeof budget.sketch === "string" ? { sketch: budget.sketch } : {}),
    };
  }
  return undefined;
}

/** The budget a baseline update records for `diagnostic`: its measure becomes the ceiling. */
export function recordBudget(diagnostic: Diagnostic): RecordedBudget | undefined {
  const budget = budgetOf(diagnostic);
  if (!budget) return undefined;
  const text = readFileSyncIfExists(diagnostic.file);
  return {
    ceiling: budget.measured,
    subject: budget.subject,
    ...(text === null ? {} : { sketch: contentSketch(text) }),
  };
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

/**
 * Decides whether a budget Diagnostic is within a recorded ceiling. A finding matches the entry
 * with its fingerprint, and a finding in a file no entry names matches the entry of a file that
 * no longer exists and has the same content, so a rename keeps its ceiling.
 */
export class BudgetLedger {
  private readonly ceilings = new Map<string, number>();
  private readonly renamed = new Map<string, { ceiling: number; from: string }>();

  constructor(
    baselines: readonly BudgetLedgerBaseline[],
    diagnostics: readonly Diagnostic[],
    fingerprintAt: (diagnostic: Diagnostic, projectRoot: string) => string | undefined,
  ) {
    const unmatched: Diagnostic[] = [];
    for (const diagnostic of diagnostics) {
      if (!budgetOf(diagnostic)) continue;
      let found = false;
      for (const { projectRoot, entries } of baselines) {
        const fingerprint = fingerprintAt(diagnostic, projectRoot);
        const entry = entries.find((candidate) => candidate.fingerprint === fingerprint);
        if (!entry) continue;
        found = true;
        this.ceilings.set(
          diagnostic.fingerprint ?? "",
          Math.max(this.ceilings.get(diagnostic.fingerprint ?? "") ?? 0, ledgerCeiling(entry)),
        );
      }
      if (!found) unmatched.push(diagnostic);
    }
    if (unmatched.length) this.matchRenames(baselines, unmatched);
  }

  /** Whether a recorded entry covers `diagnostic`; undefined when it is not a budget Diagnostic. */
  allows(diagnostic: Diagnostic): boolean | undefined {
    const budget = budgetOf(diagnostic);
    if (!budget) return undefined;
    const key = diagnostic.fingerprint ?? "";
    const ceiling = this.ceilings.get(key) ?? this.renamed.get(key)?.ceiling;
    return ceiling !== undefined && budget.measured <= ceiling;
  }

  /** Fingerprints of entries whose budget moved to another path, so they are not resolved. */
  claimed(): Set<string> {
    return new Set([...this.renamed.values()].map(({ from }) => from));
  }

  private matchRenames(
    baselines: readonly BudgetLedgerBaseline[],
    diagnostics: readonly Diagnostic[],
  ): void {
    const candidates: { key: string; from: string; ceiling: number; score: number }[] = [];
    for (const diagnostic of diagnostics) {
      const budget = budgetOf(diagnostic);
      const text = budget ? readFileSyncIfExists(diagnostic.file) : null;
      if (!budget || text === null) continue;
      const sketch = contentSketch(text);
      for (const { projectRoot, entries } of baselines) {
        for (const entry of entries) {
          if (
            entry.ruleId !== diagnostic.ruleId ||
            entry.budget?.subject !== budget.subject ||
            !entry.budget.sketch ||
            !entry.file ||
            existsSync(resolve(projectRoot, entry.file))
          )
            continue;
          const score = sameContent(sketch, entry.budget.sketch);
          if (score >= SAME_FILE)
            candidates.push({
              key: diagnostic.fingerprint ?? "",
              from: entry.fingerprint,
              ceiling: entry.budget.ceiling,
              score,
            });
        }
      }
    }
    const taken = new Set<string>();
    for (const { key, from, ceiling } of candidates.sort((a, b) => b.score - a.score)) {
      if (taken.has(from) || this.renamed.has(key)) continue;
      taken.add(from);
      this.renamed.set(key, { ceiling, from });
    }
  }
}

// An entry without a ceiling, such as a plain fingerprint list, records the finding itself.
function ledgerCeiling(entry: BudgetLedgerEntry): number {
  return entry.budget?.ceiling ?? Number.POSITIVE_INFINITY;
}
