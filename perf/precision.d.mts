export interface Finding {
  corpus: string;
  file: string;
  line?: number;
  message?: string;
}
export interface Label {
  corpus: string;
  file: string;
  line?: number;
  note?: string;
}
export const sampleSize: number;
export function checkLabels(
  labels: { positives?: Label[]; controls?: Label[] },
  findings: Finding[],
): {
  positives: { label: Label; reported: boolean }[];
  controls: { label: Label; reported: Finding[] }[];
  ok: boolean;
};
export function sampleFindings(findings: Finding[], seed: string, limit?: number): Finding[];
export function precisionConfig(
  labelsList: { rule: string; analysis?: string }[],
  preset: "auto" | "strict" | undefined,
): { extends: string; analyses?: string[]; rules?: Record<string, string> };
export function precisionRules(
  labelsList: { rule: string }[],
  preset: "auto" | "strict" | undefined,
): string[];
export function precisionTable(
  results: {
    labels: { code: string; rule: string };
    findings: unknown[];
    checked: ReturnType<typeof checkLabels>;
    unchecked: Label[];
  }[],
): string;
export function labelsInPreset<L extends { rule: string }>(
  labelsList: L[],
  packs: {
    rules: { meta: { id: string } }[];
    presets: Record<string, string[] | undefined>;
    activation?: unknown;
  }[],
  preset: "auto" | "strict",
  options?: { includeWorkspaceAnalyses?: boolean },
): { checked: L[]; skipped: L[] };
