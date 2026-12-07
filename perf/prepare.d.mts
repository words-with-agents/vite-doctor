export interface PreparedApp {
  dir: string;
  status: "ok" | "failed" | "unsupported";
  registration: "corpus" | "lab";
  seconds?: number;
  reason?: string;
  manifestDigest?: string;
}
export interface PreparedState {
  name: string;
  sha: string;
  doctor: string;
  doctorBuild?: string;
  preparedAt: string;
  status?: "ok" | "failed";
  reason?: string;
  install: {
    status: "ok" | "failed" | "skipped";
    packageManager?: string;
    seconds?: number;
    reason?: string;
  };
  nuxtApps: PreparedApp[];
}
export function labLayerDir(labDir: string, corpus: string, appDir: string): string;
export function installPlan(
  files: string[],
  manifest?: unknown,
  available?: { bunVersion?: string; corepackPrefix?: string },
): { name: string; command: string[]; env?: Record<string, string> } | undefined;
export function preparedStatus(
  state: PreparedState,
): { status: "ok"; reason?: string } | { status: "failed"; reason: string };
export const manifestPath: string;
export function stepTimeout(minutes: string): number;
export function doctorBuild(dist: string): string;
type ManifestSnapshot = { stamp: string; digest: string; nonce?: string };
export function manifestSnapshot(file: string): ManifestSnapshot | undefined;
export function preparedManifest(
  before: ManifestSnapshot | undefined,
  after: ManifestSnapshot | undefined,
  nonce?: string,
): { manifestDigest?: string } | undefined;
export function manifestProvenance(
  root: string,
  state: PreparedState,
  doctorCommit: string,
  build: string,
): string[];
export function precisionIncomplete(
  report: { status?: string },
  exitCode: number | null,
  provenanceNotes: string[],
): boolean;
export function nuxtApps(files: string[]): { dir: string; config: string }[];
export function describePrepared(state: PreparedState | undefined): {
  summary: string;
  notes: string[];
};
