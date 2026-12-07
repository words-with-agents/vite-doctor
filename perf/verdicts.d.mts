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
  verdict: Judgment;
  cluster: string;
  reason: string;
  reader: string;
  doctor: string;
}
export interface Finding extends FindingKey {
  rule?: string;
  sites?: { file?: string; line?: number; column?: number; message?: string }[];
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
  inventory: { corpora: { name: string; error?: string }[]; findings: Finding[] },
  verdicts: Verdict[],
): { rows: AuditRow[]; unread: Finding[]; stale: Verdict[] };
export function overMaxFalse(rows: AuditRow[], maxFalse: number): AuditRow[];
export function auditTable(rows: AuditRow[]): string;
export function todoEntry<F extends Finding>(
  finding: F,
  doctor: string,
  readSource: (file: string) => string | undefined,
): F & { doctor: string; source?: { line: number; text: string }[] };
