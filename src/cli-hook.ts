import { existsSync, mkdirSync, readFileSync } from "node:fs";
import type { cac } from "cac";
import { dirname, relative, resolve } from "pathe";
import type { Confidence, DoctorSeverity } from "./core/index.js";
import { writeFileAtomic } from "./core/internal/atomic-write.js";
import { assertCacheDirectory, assertCachePath } from "./core/internal/cache-directory.js";
import { isPathInside } from "./core/internal/fix-application.js";
import { findNuxtConfig } from "./core/internal/nuxt-config.js";
import { SEVERITIES } from "./core/internal/report-order.js";
import { isRecord, sha256 } from "./core/internal/utils.js";
import { doctorProcessRequested, requestThroughDoctorProcess } from "./doctor-process/client.js";
import { DOCTOR_PROCESS_ENV } from "./doctor-process/protocol.js";
import { declarativeConfig } from "./cli-config.js";
import { doctorProcessEntry } from "./cli-commands.js";
import { captureStdout, writeStdout } from "./cli-stdout.js";
import {
  printHookConfig,
  renderHookReply,
  type HookEvent,
  type HookHost,
  type HookReply,
  type HookReplyOptions,
} from "hookreply";
import { hookHosts, parseHookEvent } from "./hook/host.js";

const DEFAULT_TIMEOUT_SECONDS = 30;
/** Diagnostics an edit hook may interrupt the agent with: the ones Doctor proved. */
const EDIT_CONFIDENCE = new Set<Confidence>(["proven", "manifest-backed"]);
const MAX_LISTED = 10;

interface HookOptions {
  baseline?: string;
  server: boolean;
}

/** What the hook remembers about one session, in Doctor's cache directory. */
interface SessionState {
  /** Errors Doctor reported when the session started; Stop blocks only on others. */
  start?: { errors: string[] };
  /** Highest severity reported by PostToolUse for each fingerprint. */
  seen: Partial<Record<string, DoctorSeverity>>;
}

interface ReportedDiagnostic {
  fingerprint: string;
  code: string;
  severity: DoctorSeverity;
  confidence?: Confidence;
  message: string;
  remediation?: string;
  docs?: string;
  location: { path: string; line?: number; column?: number };
}

/** `vite-doctor hook`: answers the hook events of an agent host, such as Claude Code or Codex. */
export function addHookCommand(
  cli: ReturnType<typeof cac>,
  cwd: string,
  setExitCode: (code: number) => void,
): void {
  const command = cli
    .command("hook", "Answer an agent hook event (Claude Code or Codex) read from stdin.")
    .option("--print-config <host>", "Print the hooks config to paste: claude or codex.")
    .option("--baseline <file>", "Let Stop pass errors recorded in this baseline.")
    .option(
      "--timeout <seconds>",
      `Let the agent continue when Doctor takes longer (default: ${DEFAULT_TIMEOUT_SECONDS}).`,
    )
    .option(
      "--server",
      `Run through the long-lived Doctor process (or set ${DOCTOR_PROCESS_ENV}=1).`,
    )
    .option("--no-server", "Run in this process even when the Doctor process is enabled.")
    .action(async (options) => {
      if (options.printConfig !== undefined) {
        const host = String(options.printConfig);
        if (!isHookHost(host)) throw new Error(`Unknown hook host: ${host}. Use claude or codex.`);
        const { command, commandWindows } = hookCommands(host, cwd);
        writeStdout(printHookConfig(host, command, { timeout: 60, commandWindows }));
        return;
      }
      const timeout = Number(options.timeout ?? DEFAULT_TIMEOUT_SECONDS);
      if (!(timeout > 0)) throw new Error("--timeout must be a positive number of seconds.");
      if (process.stdin.isTTY) {
        throw new Error("vite-doctor hook reads a hook event from stdin. Run it from a hook.");
      }
      const reply = await answerWithin(timeout, async () => {
        const event = parseHookEvent(await readStdin());
        const answer = await answerHookEvent(event, cwd, {
          baseline: typeof options.baseline === "string" ? options.baseline : undefined,
          server: options.server ?? doctorProcessRequested([]),
        });
        return answer && renderHookReply(event.host, event, answer);
      });
      if (!reply) return;
      writeStdout(reply.stdout);
      setExitCode(reply.exitCode);
    });
  for (const option of command.options) if (option.negated) option.config.default = undefined;
}

function isHookHost(host: string): host is HookHost {
  return (hookHosts as readonly string[]).includes(host);
}

function hookCommands(host: HookHost, root: string): { command: string; commandWindows?: string } {
  if (host === "claude")
    return { command: `"$CLAUDE_PROJECT_DIR"/node_modules/.bin/vite-doctor hook` };
  const powerShellRoot = `'${root.replaceAll("'", "''")}'`;
  return {
    command: `cd ${shellQuote(root)} && ./node_modules/.bin/vite-doctor hook`,
    commandWindows: `Set-Location -LiteralPath ${powerShellRoot} -ErrorAction Stop; & '.\\node_modules\\.bin\\vite-doctor.cmd' hook`,
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * A hook must never stop the agent because Doctor failed: an error or a timeout prints one line on
 * stderr and answers nothing.
 */
async function answerWithin(
  seconds: number,
  answer: () => Promise<HookReply | undefined>,
): Promise<HookReply | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HookTimeout()), seconds * 1000);
  });
  try {
    return await Promise.race([answer(), timedOut]);
  } catch (error) {
    if (error instanceof HookTimeout) {
      failHookOpen(`Doctor took longer than ${seconds} s`);
      // A Doctor Run cannot be cancelled, and the host waits for this process to exit.
      process.exit(0);
    }
    failHookOpen(error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

class HookTimeout extends Error {}

/**
 * Exit 2 tells a host to block, so a hook that fails, even on a typo in its own flags, exits 0 with
 * one line on stderr and the agent carries on.
 */
export function failHookOpen(error: unknown): number {
  const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
  process.stderr.write(`vite-doctor hook: ${reason}; the agent continues without Doctor.\n`);
  return 0;
}

async function answerHookEvent(
  event: HookEvent,
  root: string,
  options: HookOptions,
): Promise<HookReplyOptions | undefined> {
  if (event.event === "session-start") {
    await recordSessionStart(event, root, options);
    const run = await doctor(["inventory", "--format", "text"], root, options.server);
    if (run.exitCode !== 0) throw new Error(run.stdout.trim() || "vite-doctor inventory failed");
    return { context: run.stdout.trimEnd() };
  }
  if (event.event === "post-edit") return answerEdit(event, root, options);
  if (event.event === "stop" && !event.stopHookActive) return answerStop(event, root, options);
  return undefined;
}

/**
 * Remembers where the session started, so Stop can tell the agent's errors from ones that were
 * already there. Resumed and compacted sessions keep their first record.
 */
async function recordSessionStart(event: HookEvent, root: string, options: HookOptions) {
  const file = sessionFile(root, event.sessionId);
  const state = readState(file);
  if (state.start) return;
  const report = await doctorReport([".", "--severity", "error"], root, options.server);
  writeState(file, { ...state, start: { errors: report.map(({ fingerprint }) => fingerprint) } });
}

/**
 * With a start record, Stop compares a whole-project run with it rather than scoping to Git: a
 * file the agent restored to HEAD has no changed lines but can bring an error back.
 */
async function answerStop(event: HookEvent, root: string, options: HookOptions) {
  const { start } = readState(sessionFile(root, event.sessionId));
  const baseline = options.baseline ? ["--baseline", options.baseline, "--new-only"] : [];
  const scope = start ? [] : ["--changed"];
  const report = await doctorReport(
    [".", ...scope, "--severity", "error", ...baseline],
    root,
    options.server,
  );
  const known = new Set(start?.errors);
  const errors = report.filter(
    (diagnostic) => diagnostic.confidence === "proven" && !known.has(diagnostic.fingerprint),
  );
  if (!errors.length) return undefined;
  const command = ["vite-doctor .", ...scope].join(" ");
  if (!start) {
    return {
      context: describe(
        `Doctor proved ${count(errors.length, "error")} on lines changed relative to Git HEAD. Without a SessionStart record Doctor cannot tell whether this session added ${errors.length === 1 ? "it" : "them"}, so it does not block:`,
        errors,
        command,
      ),
    };
  }
  return {
    block: {
      reason: describe(
        `Doctor proved ${count(errors.length, "error")} that ${errors.length === 1 ? "was" : "were"} not there when this session started. Fix ${errors.length === 1 ? "it" : "them"} before you stop:`,
        errors,
        command,
      ),
    },
  };
}

/** PostToolUse never blocks and only repeats a finding when its severity rises. */
async function answerEdit(event: HookEvent, root: string, options: HookOptions) {
  const files = event.files
    .map((file) => resolve(event.cwd ?? root, file))
    .filter((file) => file !== root && isPathInside(root, file) && existsSync(file))
    .map((file) => relative(root, file));
  if (!files.length) return undefined;
  const report = await doctorReport([".", "--severity", "warn"], root, options.server, files);
  const stateFile = sessionFile(root, event.sessionId);
  const state = readState(stateFile);
  const fresh = report.filter((diagnostic) => {
    const previous = state.seen[diagnostic.fingerprint];
    return (
      diagnostic.confidence !== undefined &&
      EDIT_CONFIDENCE.has(diagnostic.confidence) &&
      (previous === undefined ||
        SEVERITIES.indexOf(diagnostic.severity) < SEVERITIES.indexOf(previous))
    );
  });
  if (!fresh.length) return undefined;
  const shown = fresh.slice(0, MAX_LISTED);
  writeState(stateFile, {
    ...state,
    seen: {
      ...state.seen,
      ...Object.fromEntries(shown.map(({ fingerprint, severity }) => [fingerprint, severity])),
    },
  });
  return {
    context: describe(
      `Doctor found ${count(fresh.length, "problem")} in the files you just edited:`,
      fresh,
      files.some((file) => file.includes(","))
        ? "vite-doctor ."
        : `vite-doctor . --files ${shellQuote(files.join(","))}`,
    ),
  };
}

function describe(intro: string, diagnostics: ReportedDiagnostic[], command: string): string {
  const lines = [intro];
  for (const diagnostic of diagnostics.slice(0, MAX_LISTED)) {
    const { path, line, column } = diagnostic.location;
    const where = line === undefined ? path : `${path}:${line}:${column}`;
    lines.push(`- ${where} ${diagnostic.code} (${diagnostic.severity}): ${diagnostic.message}`);
    if (diagnostic.remediation) lines.push(`  Fix: ${diagnostic.remediation}`);
    if (diagnostic.docs) lines.push(`  Docs: ${diagnostic.docs}`);
  }
  const hidden = diagnostics.length - MAX_LISTED;
  if (hidden > 0) lines.push(`${count(hidden, "more")}: run \`${command}\` for the full report.`);
  return lines.join("\n");
}

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 || noun === "more" ? "" : "s"}`;
}

async function doctorReport(
  args: string[],
  root: string,
  server: boolean,
  affectedFiles?: string[],
): Promise<ReportedDiagnostic[]> {
  const run = await doctor([...args, "--format", "json"], root, server, affectedFiles);
  const report = parseJson(run.stdout) as
    | { diagnostics?: ReportedDiagnostic[]; error?: { message: string } }
    | undefined;
  if (run.exitCode !== 2 && Array.isArray(report?.diagnostics)) return report.diagnostics;
  throw new Error(
    report?.error?.message ??
      (run.stdout.trim().split("\n")[0] || `Doctor exited with ${run.exitCode}`),
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * One Doctor Run path: the warm Doctor process when enabled, this process otherwise. The hook runs
 * here rather than in the Doctor process because only this process can read the host's stdin.
 */
async function doctor(args: string[], root: string, server: boolean, affectedFiles?: string[]) {
  if (server) {
    const result = await requestThroughDoctorProcess(args, root, {
      entry: doctorProcessEntry(),
      affectedFiles,
    });
    if (result) {
      let stdout = "";
      for (const [fd, chunk] of result.output) {
        const bytes = Buffer.from(chunk, "base64");
        if (fd === 1) stdout += bytes.toString("utf8");
        else process.stderr.write(bytes);
      }
      return { exitCode: result.exitCode, stdout };
    }
  }
  const { main } = await import("./cli-main.js");
  return captureStdout(() => main(args, root, { affectedFiles }));
}

/**
 * Where the hook remembers what it told one session, inside Doctor's cache directory. The default
 * directory depends on the framework, and detecting it would cost the hook a project scan, so a
 * Nuxt config is enough to pick Nuxt's.
 */
function sessionFile(root: string, sessionId: string): string {
  const dir = resolve(
    root,
    declarativeConfig(root)?.config.cache?.dir ??
      (findNuxtConfig(root) ? ".nuxt/doctor/cache" : ".vite-doctor/cache"),
  );
  assertCacheDirectory(root, dir);
  const file = resolve(dir, "hook-sessions", `${sha256(sessionId).slice(0, 16)}.json`);
  assertCachePath(root, dirname(file));
  assertCachePath(root, file);
  return file;
}

function readState(file: string): SessionState {
  if (!existsSync(file)) return { seen: {} };
  const parsed = parseJson(readFileSync(file, "utf8"));
  if (!isRecord(parsed)) return { seen: {} };
  const start =
    isRecord(parsed.start) &&
    Array.isArray(parsed.start.errors) &&
    parsed.start.errors.every((entry): entry is string => typeof entry === "string")
      ? { errors: parsed.start.errors }
      : undefined;
  const seen: Partial<Record<string, DoctorSeverity>> = {};
  if (isRecord(parsed.seen)) {
    for (const [key, value] of Object.entries(parsed.seen)) {
      if (typeof value === "string" && SEVERITIES.includes(value as DoctorSeverity)) {
        seen[key] = value as DoctorSeverity;
      }
    }
  }
  return start ? { start, seen } : { seen };
}

function writeState(file: string, state: SessionState): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(state));
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}
