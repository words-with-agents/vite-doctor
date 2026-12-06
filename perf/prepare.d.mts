export interface PreparedApp {
  dir: string;
  status: "ok" | "failed";
  registration: "corpus" | "lab";
  seconds?: number;
  reason?: string;
}
export interface PreparedState {
  name: string;
  sha: string;
  doctor: string;
  preparedAt: string;
  install: {
    status: "ok" | "failed" | "skipped";
    packageManager?: string;
    seconds?: number;
    reason?: string;
  };
  nuxtApps: PreparedApp[];
}
export function installPlan(files: string[]): { name: string; command: string[] } | undefined;
export function nuxtApps(files: string[]): { dir: string; config: string }[];
export function describePrepared(
  state: PreparedState | undefined,
  doctorCommit: string,
): { summary: string; notes: string[] };
