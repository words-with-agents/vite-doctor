import { statSync } from "node:fs";
import type { DoctorReportFormat, DoctorRunOptions } from "./core/index.js";
import { selectDoctorPresentation } from "./core/internal/agent-runtime.js";
import { doctorBugGuide } from "./agent-guide.js";
import { CliConfigError } from "./cli-config.js";
import { errorCode, stringOrUndefined } from "./core/internal/utils.js";
import { writeStdout } from "./cli-stdout.js";
import { viteDoctorVersion } from "./version.js";

export type MetadataReportFormat = Exclude<DoctorReportFormat, "sarif">;

const reportFormats: readonly DoctorReportFormat[] = ["text", "json", "sarif", "agent"];
export const runReportFormats = new Set(reportFormats);
const metadataFormats = new Set<MetadataReportFormat>(["text", "json", "agent"]);
const frameworks = new Set<NonNullable<DoctorRunOptions["framework"]>>([
  "auto",
  "vite",
  "vue",
  "nitro",
  "nuxt",
]);
const severities = new Set<NonNullable<DoctorRunOptions["severity"]>>(["error", "warn", "info"]);

export interface CliSurfaceOptions {
  affectedFiles?: string[];
  /** Trust host code as the Nuxt Doctor Command does. */
  hostExtensions?: boolean;
}

export const hostExtensionsHelp =
  "Trust host Doctor Extensions and the project's Nitro auto-import scanner.";

export function applyHostExtensions(
  options: DoctorRunOptions,
  surface: CliSurfaceOptions,
  flags: Record<string, unknown>,
): void {
  if (surface.hostExtensions || flags.hostExtensions) options.hostExtensions = true;
}

/** The `--format` value as a report format, or undefined when the flag is unset. */
export function formatFlag(
  value: unknown,
  supported: ReadonlySet<DoctorReportFormat>,
): DoctorReportFormat | undefined {
  const explicit = stringOrUndefined(value);
  if (explicit === undefined) return undefined;
  const format = reportFormats.find((candidate) => candidate === explicit);
  if (!format) {
    throw new Error(
      `Unknown report format ${JSON.stringify(explicit)}. Expected ${[...supported].join(", ")}.`,
    );
  }
  if (!supported.has(format)) {
    throw new Error(
      `Report format ${JSON.stringify(explicit)} is not available here. Expected ${[...supported].join(", ")}.`,
    );
  }
  return format;
}

export function metadataFormat(value: unknown): MetadataReportFormat {
  // The format is either the validated flag or the automatic choice, which is text or agent.
  return selectDoctorPresentation(formatFlag(value, metadataFormats))
    .format as MetadataReportFormat;
}

/** The report format of a failed invocation, read from `--format` before cac parses it. */
export function requestedFormat(args: string[]): DoctorReportFormat {
  let explicit: string | undefined;
  for (const [index, arg] of args.entries()) {
    if (arg === "--format") explicit = args.at(index + 1);
    else if (arg.startsWith("--format=")) explicit = arg.slice("--format=".length);
  }
  return selectDoctorPresentation(reportFormats.find((format) => format === explicit)).format;
}

// Doctor words its own usage failures as plain errors; these three only come from a bug.
function isInternalError(error: unknown): boolean {
  return (
    error instanceof RangeError || error instanceof TypeError || error instanceof ReferenceError
  );
}

/** Writes a CLI failure in the report format the invocation asked for and returns exit code 2. */
export function reportCliError(args: string[], error: unknown): number {
  const config = error instanceof CliConfigError;
  writeCliError(error instanceof Error ? error.message : String(error), requestedFormat(args), {
    kind: config ? "config" : isInternalError(error) ? "internal" : "invocation",
    file: config ? error.file : undefined,
    code: errorCode(error),
  });
  return 2;
}

type CliFailure = { kind: "invocation" | "config" | "internal"; file?: string; code?: string };

function failedNext(failure: CliFailure, format: DoctorReportFormat) {
  if (failure.kind === "config") return { action: "fix-config", file: failure.file };
  if (failure.kind === "internal")
    return { action: "report-bug", guide: doctorBugGuide.description };
  return {
    action: "correct-invocation",
    command: format === "agent" ? "vite-doctor --help --format agent" : "vite-doctor --help",
  };
}

export function writeCliError(
  message: string,
  format: DoctorReportFormat,
  failure: CliFailure = { kind: "invocation" },
): void {
  if (format === "json" || format === "agent") {
    const indentation = format === "agent" ? undefined : 2;
    writeStdout(
      `${JSON.stringify(
        {
          schema: format === "agent" ? "vite-doctor.agent/v3" : "vite-doctor.report/v4",
          status: "failed",
          error: { kind: failure.kind, message, file: failure.file, code: failure.code },
          next: failedNext(failure, format),
        },
        null,
        indentation,
      )}\n`,
    );
    return;
  }
  if (format === "sarif") {
    writeStdout(
      `${JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { name: "Vite Doctor", semanticVersion: viteDoctorVersion } },
            invocations: [
              {
                executionSuccessful: false,
                toolExecutionNotifications: [
                  {
                    level: "error",
                    message: { text: message },
                    properties: failure.code ? { diagnosticCode: failure.code } : undefined,
                  },
                ],
              },
            ],
            results: [],
          },
        ],
      })}\n`,
    );
    return;
  }
  const text = failure.kind === "internal" ? `Vite Doctor crashed: ${message}` : message;
  const line = failure.code ? `[${failure.code}] ${text}` : text;
  const needsHelp = failure.kind === "invocation" && !/(?:^|[^\w-])--help(?![\w-])/.test(message);
  process.stderr.write(needsHelp ? `${line}\nRun vite-doctor --help for options.\n` : `${line}\n`);
}

export function isDirectory(path: string): boolean {
  return Boolean(statSync(path, { throwIfNoEntry: false })?.isDirectory());
}

export function validateReportBudget(
  flags: Record<string, unknown>,
  format: DoctorReportFormat,
): void {
  if (flags.maxChars === undefined) return;
  if (flags.full) throw new Error("--full cannot be combined with --max-chars.");
  if (format === "json" || format === "sarif") {
    throw new Error(
      `--max-chars applies to text and agent reports; ${format} reports are always complete.`,
    );
  }
  const maxChars = Number(flags.maxChars);
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new Error("--max-chars must be a positive integer.");
  }
}

export async function validateCliRunOptions(options: DoctorRunOptions): Promise<void> {
  const [
    { DOCTOR_ANALYSES, isDoctorAnalysis, parseAnalysesFlag },
    { assertBaselineOptions },
    { diagnosticCodePrefix },
  ] = await Promise.all([
    import("./core/internal/analyses.js"),
    import("./core/internal/baseline.js"),
    import("./core/diagnostic-constants.js"),
  ]);
  assertBaselineOptions(options);
  if (options.updateBaseline && !options.baseline)
    throw new Error("--update-baseline requires --baseline <file>.");
  if (options.allowRaise) {
    if (!options.updateBaseline) throw new Error("--allow-raise requires --update-baseline.");
    const invalid = options.allowRaise.find((code) => !diagnosticCodePrefix(code));
    if (invalid !== undefined || !options.allowRaise.length)
      throw new Error(
        `--allow-raise takes Diagnostic Codes such as H30006, not ${JSON.stringify(invalid ?? "")}.`,
      );
  }
  if (options.framework !== undefined && !frameworks.has(options.framework)) {
    throw new Error(
      `Unknown framework ${JSON.stringify(options.framework)}. Expected ${[...frameworks].join(", ")}.`,
    );
  }
  if (options.severity !== undefined && !severities.has(options.severity)) {
    throw new Error(
      `Unknown severity ${JSON.stringify(options.severity)}. Expected ${[...severities].join(", ")}.`,
    );
  }
  if (
    options.maxWarnings !== undefined &&
    (!Number.isInteger(options.maxWarnings) || options.maxWarnings < 0)
  ) {
    throw new Error("--max-warnings must be a non-negative integer.");
  }
  const requestedAnalyses = parseAnalysesFlag(options.analyses);
  if (options.analyses !== undefined && !requestedAnalyses.length) {
    throw new Error("--analyses must select at least one analysis.");
  }
  const unknownAnalyses = requestedAnalyses.filter((item) => !isDoctorAnalysis(item));
  if (unknownAnalyses.length) {
    throw new Error(
      `Unknown analysis ${JSON.stringify(unknownAnalyses[0])}. Expected ${DOCTOR_ANALYSES.join(", ")}.`,
    );
  }
}
