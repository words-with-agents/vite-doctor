import { existsSync, statSync } from "node:fs";
import { resolve as resolveNativePath } from "node:path";
import { fileURLToPath } from "node:url";
import type { cac } from "cac";
import { isAbsolute, relative, resolve } from "pathe";
import type { CacheStatus, DoctorRunOptions } from "./core/index.js";
import { applyDoctorOptions } from "./core/internal/cli.js";
import type { DoctorProcessStatus } from "./doctor-process/client.js";
import { DOCTOR_PROCESS_ENV } from "./doctor-process/protocol.js";
import {
  attributeCliConfigError,
  declarativeConfig,
  loadCliConfig,
  loadCliRulePacks,
} from "./cli-config.js";
import {
  applyHostExtensions,
  hostExtensionsHelp,
  isDirectory,
  metadataFormat,
  validateCliRunOptions,
  writeCliError,
  type CliSurfaceOptions,
  type MetadataReportFormat,
} from "./cli-options.js";
import { writeStdout } from "./cli-stdout.js";
import { stringOrUndefined } from "./core/internal/utils.js";

/**
 * The commands that describe Doctor or the project rather than run Rules: migrate, inventory,
 * rules, explain, cache, server.
 */
export function addMetadataCommands(
  cli: ReturnType<typeof cac>,
  cwd: string,
  surface: CliSurfaceOptions,
  setExitCode: (code: number) => void,
): void {
  const inventory = cli
    .command("inventory [path]", "Print the Project Inventory of the project or one file.")
    .option("--config <path>", "Explicitly load an executable Doctor config.")
    .option("--host-extensions", hostExtensionsHelp)
    .option("--framework <framework>", "Framework override: vite, vue, nitro, or nuxt.")
    .option("--format <format>", "Output: text, json, or agent.")
    .option("--no-cache", "Neither read nor write the persistent analysis cache.")
    .option(
      "--server",
      `Run through the long-lived Doctor process (or set ${DOCTOR_PROCESS_ENV}=1).`,
    )
    .option("--no-server", "Run in this process even when the Doctor process is enabled.")
    .action(async (path = ".", options) => {
      const format = metadataFormat(options.format);
      const target = resolve(cwd, path);
      const stats = statSync(target, { throwIfNoEntry: false });
      const root = stats?.isDirectory() ? target : resolve(cwd);
      const local = relative(root, target);
      if (
        !stats ||
        (stats.isFile() && (local === ".." || local.startsWith("../") || isAbsolute(local)))
      ) {
        writeCliError(
          stats
            ? `${target} is outside ${root}. Run vite-doctor inventory from the project root.`
            : `No file or directory found at ${target}`,
          format,
        );
        setExitCode(2);
        return;
      }
      const runOptions: DoctorRunOptions = { root, format };
      applyDoctorOptions(runOptions, options);
      applyHostExtensions(runOptions, surface, options);
      await validateCliRunOptions(runOptions);
      const explicitConfig = stringOrUndefined(options.config);
      runOptions.config = await loadCliConfig(root, explicitConfig);
      const { createInventoryReport, formatInventoryReport } = await import("./inventory.js");
      const { report, save } = await createInventoryReport(
        runOptions,
        stats.isFile() ? target : undefined,
      ).catch(async (error: unknown) => {
        throw attributeCliConfigError(
          error,
          runOptions,
          explicitConfig ? resolve(root, explicitConfig) : (await declarativeConfig(root))?.file,
        );
      });
      // A reader that closes the pipe early, such as `head`, ends the process inside the write.
      process.once("exit", save);
      // A pipe can still have buffered output when the synchronous cache write starts.
      await new Promise<void>((done) => writeStdout(formatInventoryReport(report, format), done));
      process.off("exit", save);
      save();
    });
  for (const option of inventory.options) if (option.negated) option.config.default = undefined;
  cli
    .command("migrate [path]", "Evaluate source against a future runtime graph.")
    .option("--to <target>", "Explicit target: nuxt@5, nitro@3, or h3@2.")
    .option("--format <format>", "Output: text, json, or agent.")
    .action(async (path = ".", options) => {
      const format = metadataFormat(options.format);
      const root = resolve(cwd, path);
      if (!isDirectory(root)) {
        writeCliError(`No readable directory found at ${root}`, format);
        setExitCode(2);
        return;
      }
      const { createMigrationReport, formatMigrationReport } = await import("./migration.js");
      const report = await createMigrationReport(root, options.to ? [options.to] : []);
      writeStdout(formatMigrationReport(report, format));
      setExitCode(report.target.blockedScopes?.length ? 3 : report.summary.errors > 0 ? 1 : 0);
    });
  cli
    .command("rules", "List available Doctor rules.")
    .option("--config <path>", "Explicitly load an executable Doctor config.")
    .option("--host-extensions", hostExtensionsHelp)
    .option("--format <format>", "Output: text, json, or agent.")
    .option("--framework <framework>", "Framework override.")
    .action(async (options) => {
      const format = metadataFormat(options.format);
      const runOptions: DoctorRunOptions = { root: cwd, format };
      applyDoctorOptions(runOptions, options);
      applyHostExtensions(runOptions, surface, options);
      await validateCliRunOptions(runOptions);
      const packs = await loadCliRulePacks(cwd, stringOrUndefined(options.config), runOptions);
      const { createRulesReport } = await import("./core/index.js");
      writeStdout(createRulesReport(packs, format));
    });
  cli
    .command("explain <diagnostic>", "Explain a Doctor Diagnostic Code or Rule.")
    .option("--config <path>", "Explicitly load an executable Doctor config.")
    .option("--host-extensions", hostExtensionsHelp)
    .option("--format <format>", "Output: text, json, or agent.")
    .option("--framework <framework>", "Framework override.")
    .action(async (diagnostic: string, options) => {
      const format = metadataFormat(options.format);
      const runOptions: DoctorRunOptions = { root: cwd, format };
      applyDoctorOptions(runOptions, options);
      applyHostExtensions(runOptions, surface, options);
      await validateCliRunOptions(runOptions);
      const packs = await loadCliRulePacks(cwd, stringOrUndefined(options.config), runOptions);
      const { explainRule } = await import("./core/index.js");
      const report = explainRule(packs, diagnostic, format);
      if (!report) {
        writeCliError(`Unknown Diagnostic Code or Rule: ${diagnostic}`, format);
        setExitCode(2);
        return;
      }
      writeStdout(report);
    });
  cli
    .command("cache <action>", "Show (status) or remove (clean) the Doctor cache.")
    .option("--config <path>", "Explicitly load an executable Doctor config.")
    .option("--framework <framework>", "Framework override: vite, vue, nitro, or nuxt.")
    .option("--format <format>", "Output for cache status: text, json, or agent.")
    .action(async (action: string, options) => {
      if (action === "status") {
        const format = metadataFormat(options.format);
        const runOptions: DoctorRunOptions = { root: cwd };
        applyDoctorOptions(runOptions, options);
        await validateCliRunOptions(runOptions);
        const { viteDoctorCacheStatus } = await import("./doctor.js");
        const status = await viteDoctorCacheStatus(
          cwd,
          await loadCliConfig(cwd, stringOrUndefined(options.config)),
          runOptions.framework === "auto" ? undefined : runOptions.framework,
        );
        writeStdout(formatCacheStatus(status, format));
        return;
      }
      if (action === "clean") {
        const runOptions: DoctorRunOptions = { root: cwd };
        applyDoctorOptions(runOptions, options);
        await validateCliRunOptions(runOptions);
        const { cleanViteDoctorCache } = await import("./doctor.js");
        await cleanViteDoctorCache(
          cwd,
          await loadCliConfig(cwd, stringOrUndefined(options.config)),
          runOptions.framework === "auto" ? undefined : runOptions.framework,
        );
        writeStdout("Doctor cache cleaned\n");
        return;
      }
      throw new Error(`Unknown cache action: ${action}. Use status or clean.`);
    });
  cli
    .command(
      "server <action> [path]",
      "Show (status) or stop (stop) the long-lived Doctor process.",
    )
    .option("--format <format>", "Output for server status: text, json, or agent.")
    .action(async (action: string, path = ".", options) => {
      const root = resolveNativePath(cwd, path);
      const client = await import("./doctor-process/client.js");
      if (action === "status") {
        const format = metadataFormat(options.format);
        const status = await client.doctorProcessStatus(root, doctorProcessEntry());
        writeStdout(formatServerStatus(status, format));
        return;
      }
      if (action === "stop") {
        const result = await client.stopDoctorProcess(root);
        writeStdout(
          result.stopped
            ? `Doctor process ${result.pid} stopped\n`
            : `No Doctor process is running for ${root}\n`,
        );
        return;
      }
      throw new Error(`Unknown server action: ${action}. Use status or stop.`);
    });
}

function formatCacheStatus(status: CacheStatus, format: MetadataReportFormat): string {
  if (format === "json") return `${JSON.stringify(status, null, 2)}\n`;
  if (format === "agent")
    return `${JSON.stringify({ schema: "vite-doctor.cache/v1", status: "ready", cache: status })}\n`;
  const state = !status.exists
    ? "missing"
    : status.version === undefined
      ? "unreadable, rebuilt on the next run"
      : status.compatible
        ? "current"
        : "written by another Doctor build, rebuilt on the next run";
  const lines = [`Doctor cache: ${status.path}`, `  state: ${state}`];
  if (status.version !== undefined) {
    lines.push(
      `  size: ${(status.bytes / 1024).toFixed(1)} KiB, written ${status.writtenAt}`,
      `  entries: ${status.files} files, ${status.ruleResults.file} file Rule results, ${status.ruleResults.run} run Rule results, ${status.inputs} Rule inputs${status.graph ? ", workspace graph summary" : ""}`,
    );
  }
  const last = status.lastWrite;
  if (last) {
    lines.push(
      `  last write: ${last.files} files, ${last.filesRead} read, ${last.filesParsed} parsed, ${last.ruleResultsReused} Rule results reused, ${last.ruleResultsComputed} computed, ${last.ruleResultsUncacheable} not cacheable${last.graphReused ? ", graph reused" : ""}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function formatServerStatus(status: DoctorProcessStatus, format: MetadataReportFormat): string {
  if (format === "json") return `${JSON.stringify(status, null, 2)}\n`;
  if (format === "agent")
    return `${JSON.stringify({ schema: "vite-doctor.server/v1", status: "ready", server: status })}\n`;
  const { state, activity } = status;
  if (!status.running || !state || !activity) {
    return `Doctor process for ${status.root}: not running\n  enable it with --server or ${DOCTOR_PROCESS_ENV}=1\n`;
  }
  const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${[
    `Doctor process for ${status.root}: running`,
    `  pid ${activity.pid}, Doctor ${state.version}, Node.js ${state.node}`,
    `  started ${state.startedAt}, stops after ${Math.round(state.idleTimeoutMs / 1000)} s idle`,
    `  runs: ${activity.runs}${activity.lastRunAt ? `, last ${activity.lastRunAt}` : ""}${activity.queued ? `, ${activity.queued} queued` : ""}`,
    `  memory: rss ${mib(activity.rssBytes)}, heap ${mib(activity.heapUsedBytes)}`,
    status.current
      ? "  current: yes, this CLI reuses it"
      : "  current: no, the next Doctor Run replaces it (Doctor, Node.js, config, or environment differ)",
    `  socket: ${state.socket}`,
    `  log: ${state.log}`,
  ].join("\n")}\n`;
}

export function doctorProcessEntry(): URL | undefined {
  const entry = new URL("./doctor-process.mjs", import.meta.url);
  return existsSync(fileURLToPath(entry)) ? entry : undefined;
}
