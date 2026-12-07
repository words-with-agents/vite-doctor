export type Judgment = "correct" | "debatable" | "false";
export interface FindingKey {
  corpus: string;
  code: string;
  file: string;
  line?: number;
  column?: number;
  message: string;
}
export interface Verdict extends FindingKey {
  evidence?: string;
  verdict: Judgment;
  cluster: string;
  reason: string;
  reader: string;
  doctor: string;
}
export interface Finding extends FindingKey {
  rule?: string;
  severity?: string;
  confidence?: string;
  sites?: Pick<FindingKey, "file" | "line" | "column" | "message">[];
}
export interface AuditRow {
  code: string;
  findings: number;
  read: number;
  unread: number;
  correct: number;
  debatable: number;
  false: number;
  falsePercent: number | undefined;
}
export const judgments: Judgment[];
export function findingKey(finding: FindingKey): string;
export function findingEvidence(finding: Finding, sha: string | undefined): string | undefined;
export function parseVerdict(entry: unknown, where: string): Verdict;
export function parseVerdictFile(
  text: string,
  file: { corpus: string; code: string; where: string },
): Verdict[];
export function mergeVerdicts(
  existing: Verdict[],
  added: Verdict[],
): { replaced: number; text: string };
export function joinVerdicts(
  inventory: { corpora: { name: string; sha?: string; error?: string }[]; findings: Finding[] },
  verdicts: Verdict[],
): { rows: AuditRow[]; unread: Finding[]; stale: Verdict[] };
export function overMaxFalse(rows: AuditRow[], maxFalse: number): AuditRow[];
export function auditTable(rows: AuditRow[]): string;
export function todoEntry<F extends Finding>(
  finding: F,
  doctor: string,
  readSource: (file: string) => string | undefined,
  sha: string | undefined,
): F & { doctor: string; evidence?: string; source?: { line: number; text: string }[] };
