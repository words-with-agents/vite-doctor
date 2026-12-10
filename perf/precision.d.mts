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
  messagePrefix?: string;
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
export interface Declaration {
  guards?: unknown[];
  options?: unknown;
}
export function precisionConfig(
  labelsList: {
    code: string;
    rule: string;
    analysis?: string;
    declarations?: Record<string, Declaration>;
  }[],
  preset: "auto" | "strict" | undefined,
  corpus?: string,
): {
  extends: string;
  analyses?: string[];
  guards?: unknown[];
  rules?: Record<string, string | [string, unknown]>;
};
export function unmeasuredReason(counts: {
  positives: unknown[];
  controls: unknown[];
}): string | undefined;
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
): { checked: L[]; skipped: L[] };
export interface MergedLabels {
  code: string;
  rule: string;
  analysis?: string;
  declarations?: Record<string, Declaration>;
  positives: Label[];
  controls: Label[];
}
export function mergeLabels(
  code: string,
  files: { shape: string; labels: unknown }[],
): MergedLabels;
