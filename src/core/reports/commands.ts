import { relative, resolve } from "pathe";
import type { DoctorReportFormat, DoctorRunResult } from "../primitives.js";
import type { DoctorReportContext } from "./shared.js";

export interface RunCommand {
  /** Project path from `context.cwd`; without it the command runs from `project.cwd` as `.`. */
  root?: string;
  /** Rule selectors; `undefined` repeats the caller's, `null` drops them. */
  rules?: string | null;
  full?: boolean;
  format?: DoctorReportFormat;
}

/**
 * The `vite-doctor` command that reruns this Doctor Run. It never repeats flags that change files
 * or the Report Budget (`--fix`, `--unsafe-fix`, `--update-baseline`, `--watch`, `--max-chars`).
 */
export function runArguments(
  result: DoctorRunResult,
  context: DoctorReportContext,
  command: RunCommand,
): string[] {
  const options = context.runOptions;
  // A focused command changes the Rule selection, so the saved report no longer compares.
  const comparison = command.rules === undefined ? result.comparison : undefined;
  const framework = comparison ? (options?.framework ?? "auto") : agentFramework(result, context);
  const args = ["vite-doctor", command.root ?? ".", "--framework", framework];
  if (result.scope.mode === "changed") {
    if (result.scope.base) args.push("--since", result.scope.base);
    else args.push("--changed");
  }
  if (comparison && options?.affectedFiles)
    args.push("--files", pathArgument(options.affectedFiles.join(",") || ","));
  if (result.extends === "strict") args.push("--strict");
  else if (options?.extends === "auto") args.push("--extends", "auto");
  else if (Array.isArray(result.extends) && result.extends.length)
    args.push("--extends", result.extends.join(","));
  if (context.configFile) args.push("--config", context.configFile);
  if (options?.hostExtensions) args.push("--host-extensions");
  const rules = command.rules === undefined ? options?.rules : command.rules;
  if (rules) args.push("--rules", rules);
  for (const [flag, value] of [
    ["--severity", options?.severity],
    ["--analyses", options?.analyses],
    ["--baseline", options?.baseline],
    ["--max-warnings", options?.maxWarnings],
  ] as const) {
    if (value !== undefined) args.push(flag, String(value));
  }
  for (const source of result.evidenceSources ?? []) args.push(...source.args);
  if (options?.baseline && options.baselinePerPackage) args.push("--baseline-per-package");
  if (options?.newOnly) args.push("--new-only");
  if (options?.profile) args.push("--profile");
  if (options?.cache !== undefined) args.push(options.cache ? "--cache" : "--no-cache");
  if (comparison) {
    const { against } = comparison;
    const file =
      command.root === undefined && context.cwd
        ? relative(result.root, resolve(context.cwd, against))
        : against;
    args.push("--compare", pathArgument(file));
  }
  if (command.full) args.push("--full");
  if (command.format) args.push("--format", command.format);
  return args;
}

function pathArgument(path: string): string {
  return path.startsWith("-") || Number.isFinite(Number(path)) ? `./${path}` : path;
}

export const REDACTED_NOTE =
  "Doctor redacts flag values that can carry secrets, such as tokens in headers or URLs. Replace each <redacted> with the value you ran with.";

// Workspace runs derive Rule Packs from every workspace package, which pinning the resolved
// framework would replace with that framework's packs alone.
export function agentFramework(result: DoctorRunResult, context: DoctorReportContext): string {
  const requested = context.runOptions?.framework;
  if (requested && requested !== "auto") return requested;
  return (result.workspacePackages?.length ?? 0) > 1 ? "auto" : result.framework;
}
