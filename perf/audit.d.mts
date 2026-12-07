export interface Cluster {
  shape: string;
  corpus: string;
  findings: number;
  read: number;
  correct: number;
  debatable: number;
  false: number;
}
export interface Audit {
  doctor: string;
  preset: "auto" | "strict";
  clusters: Cluster[];
}
export interface AuditRow {
  code: string;
  findings: number;
  read: number;
  correct: number;
  debatable: number;
  false: number;
  falsePercent: number | undefined;
  unread: Cluster[];
}
export function validateAudit(
  audit: unknown,
  where: string,
  knownCorpus?: (corpus: string) => boolean,
): void;
export function auditRows(labelsList: { code: string; audit?: Audit }[]): AuditRow[];
export function overMaxFalse(rows: AuditRow[], maxFalse: number): AuditRow[];
export function auditTable(rows: AuditRow[]): string;
