import type { DoctorConfig, DoctorRunOptions } from "../config.js";
import { doctorInternalDiagnostics } from "../internal-diagnostic-handles.js";
import type { DoctorAnalysis } from "../primitives.js";

export const DOCTOR_ANALYSES: readonly DoctorAnalysis[] = ["dead-code", "graph", "dupes", "health"];

export function isDoctorAnalysis(value: unknown): value is DoctorAnalysis {
  return DOCTOR_ANALYSES.includes(value as DoctorAnalysis);
}

export function validateConfigAnalyses(analyses: unknown, nuxtConfigManifest?: string): void {
  if (analyses === undefined) return;
  if (Array.isArray(analyses) && Array.from(analyses).every(isDoctorAnalysis)) return;
  throw Object.assign(
    doctorInternalDiagnostics.DOC0035({
      field: "analyses",
      reason: `\`analyses\` must be an array of ${DOCTOR_ANALYSES.join(", ")}.`,
    }),
    { nuxtConfigManifest },
  );
}

export function parseAnalysesFlag(value: string | undefined): string[] {
  return (
    value
      ?.split(",")
      .map((item) => item.trim())
      .filter(Boolean) ?? []
  );
}

/**
 * `--analyses` selects exactly those analyses and skips file Rules. Without it, the config's
 * `analyses` run next to the file Rules.
 */
export function selectedAnalyses(session: {
  options: DoctorRunOptions;
  config: DoctorConfig;
}): Set<string> {
  return new Set(
    session.options.analyses === undefined
      ? session.config.analyses
      : parseAnalysesFlag(session.options.analyses),
  );
}
