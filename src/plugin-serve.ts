import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { basename, dirname, relative, resolve } from "pathe";
import type { Plugin, ViteDevServer } from "vite";
import type { DoctorExtensionInput } from "./core/index.js";
import type { HostImportResolver } from "./core/internal/host-imports.js";
import { isNestedProjectMarker } from "./core/internal/nested-projects.js";
import { projectRootPaths } from "./core/internal/root-paths.js";
import type { ViteDoctorSurfaceOptions } from "./plugin.js";
import {
  diffStates,
  formatDelta,
  mergeAffectedRun,
  needsNestedGapRecheck,
  stateFromRun,
  type DiagnosticState,
} from "./plugin-delta.js";
import type {
  SurfaceRunInput,
  SurfaceRunOutcome,
  SurfaceWorkerMessage,
  SurfaceWorkerResolution,
} from "./plugin-run.js";
import { RuntimeDiagnosticReports } from "./plugin-runtime-diagnostics.js";
import {
  surfaceConfig,
  surfaceExtensions,
  surfaceRoot,
  surfaceRunInput,
  withHostPresentation,
} from "./plugin-surface.js";
import { isStrictlyInside } from "./core/project-paths.js";

/**
 * A serve-mode Doctor Run belongs to one dev server and starts once that server listens, so it
 * never delays startup. Runs whose inputs can cross a thread boundary execute in a worker; Doctor
 * Extension objects cannot, so those runs stay on the main thread after listening.
 *
 * After the first report, saves rerun Doctor on `affectedFiles` or refresh the whole Git-scoped
 * report. Only the Diagnostics that changed are logged. The dev server watcher is
 * shared by every Vite environment and fires even with HMR off, so a save reruns Doctor once,
 * where `hotUpdate` would fire per environment.
 *
 * Framework diagnostics that browser clients report over the HMR channel join every later run as
 * Runtime Evidence, and a new one reruns its file, or the whole project when it has no file.
 */
export class ServeDoctorRun {
  private closed = false;
  private state: DiagnosticState | undefined;
  private active: ActiveRun | undefined;
  private pending = emptyChanges();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly onFileEvent = (file: string) => this.fileChanged(file);
  private readonly runtimeDiagnostics: RuntimeDiagnosticReports;
  private readonly paths: ReturnType<typeof projectRootPaths>;
  private readonly resolveFile: (file: string) => string;

  constructor(
    readonly server: ViteDevServer,
    private readonly options: ViteDoctorSurfaceOptions,
  ) {
    const hostPaths = projectRootPaths(server.config.root);
    const root = surfaceRoot(server.config, options);
    this.paths = root === server.config.root ? hostPaths : projectRootPaths(root);
    this.resolveFile = (file) => hostPaths.resolvePath(this.paths.resolvePath(resolve(file)));
    this.runtimeDiagnostics = new RuntimeDiagnosticReports(server, this.resolveFile, (report) =>
      this.runtimeDiagnosticReported(report.location?.file),
    );
  }

  startAfterListening() {
    const { middlewareMode } = this.server.config.server;
    const host =
      this.server.httpServer ??
      (typeof middlewareMode === "object" ? middlewareMode.server : undefined);
    const start = () =>
      setImmediate(() => {
        if (this.closed) return;
        this.server.watcher.add(packageInputs(this.paths.root));
        for (const event of WATCHED_EVENTS) this.server.watcher.on(event, this.onFileEvent);
        this.runtimeDiagnostics.listen();
        void this.execute({ changed: [] }, true);
      });
    if (host && !host.listening) host.once("listening", start);
    else start();
  }

  cancel() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const event of WATCHED_EVENTS) this.server.watcher.off(event, this.onFileEvent);
    this.runtimeDiagnostics.close();
    this.active?.stop();
  }

  private fileChanged(path: string) {
    const file = this.resolveFile(path);
    const forgot = this.runtimeDiagnostics.forget(resolve(path));
    const kind = this.hotUpdateKind(file);
    if (!kind) {
      if (forgot) this.schedule(undefined);
      return;
    }
    this.pending.changed.add(file);
    this.schedule(kind === "source" ? file : undefined);
  }

  private runtimeDiagnosticReported(file: string | undefined) {
    this.pending.reported = true;
    this.schedule(file && this.hotUpdateKind(file) === "source" ? file : undefined);
  }

  private hotUpdateKind(file: string) {
    const config = surfaceConfig(this.server.config, this.options);
    return hotUpdateKind(
      this.paths.root,
      this.paths.resolvePath(config?.cache?.dir ?? ".vite-doctor/cache"),
      file,
    );
  }

  /** A method, not a field read, so the check after an await sees a timer set meanwhile. */
  private isScheduled() {
    return this.timer !== undefined;
  }

  /** Queues a rerun of `file`, or of the whole project without one. */
  private schedule(file: string | undefined) {
    if (file) this.pending.files.add(file);
    else this.pending.full = true;
    // A rerun that has not reported yet would miss this save, so it restarts with it.
    const active = this.active;
    if (active && !active.initial && !active.stale) {
      if (active.affected) {
        for (const affected of active.affected) this.pending.files.add(affected);
      } else this.pending.full = true;
      for (const changed of active.changed) this.pending.changed.add(changed);
      if (active.reported) this.pending.reported = true;
      active.stop();
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), HOT_UPDATE_DEBOUNCE_MS);
  }

  private async flush() {
    this.timer = undefined;
    // A main-thread run cannot be interrupted, so the next run waits for it instead of stacking.
    if (this.active) await this.active.done;
    if (this.closed || this.isScheduled() || this.active) return;
    const { files, full, changed, reported } = this.pending;
    this.pending = emptyChanges();
    // A Git-scoped run cannot prove a Diagnostic disappeared by checking only saved files.
    const affected =
      full || !this.state || this.options.changed || this.options.since ? undefined : files;
    await this.execute({ affected, changed: [...changed], reported });
  }

  private async execute(batch: RunBatch, initial = false) {
    const { config } = this.server;
    let base: ReturnType<typeof surfaceRunInput>;
    try {
      base = surfaceRunInput(config, this.options);
    } catch (error) {
      config.logger.error(
        `Vite Doctor could not start the Doctor Run: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    const input: SurfaceRunInput = batch.affected
      ? { ...base, options: { ...base.options, affectedFiles: [...batch.affected] } }
      : base;
    input.frameworkDiagnostics = this.runtimeDiagnostics.list();
    const extensions = surfaceExtensions(config, this.options);
    const resolveImport: HostImportResolver = async (source, importer) => {
      const ids = await Promise.all(
        Object.values(this.server.environments).map(async (environment) => {
          const { depsOptimizer, pluginContainer } = environment;
          const lookup = () => pluginContainer.resolveId(source, importer);
          const result = await (depsOptimizer
            ? withoutDiscovery(environment.plugins, lookup)
            : lookup());
          return result && !result.external ? result.id : undefined;
        }),
      );
      const [id] = ids;
      return id && ids.every((candidate) => candidate === id) ? id : undefined;
    };
    const done = Promise.withResolvers<void>();
    const run: ActiveRun = {
      ...batch,
      initial,
      stale: false,
      done: done.promise,
      stop() {
        run.stale = true;
        void run.worker?.terminate();
      },
    };
    // A function, not a field read, so checks after an await see a stop() that ran meanwhile.
    const stale = () => run.stale;
    this.active = run;
    let outcome: SurfaceRunOutcome | undefined;
    let resultBatch = batch;
    try {
      // Once a run has succeeded, later runs log only what changed and never read the report.
      const reportInput = this.state ? input : await withHostPresentation(input);
      const runDoctor = async (input: SurfaceRunInput) => {
        if (stale()) return;
        if (canRunInWorker(input, extensions)) return this.runInWorker(input, run, resolveImport);
        const { runSurfaceDoctor } = await import("./plugin-run.js");
        if (!stale()) return runSurfaceDoctor(input, extensions, resolveImport);
      };
      outcome = await runDoctor(reportInput);
      if (outcome && batch.affected && this.state && needsNestedGapRecheck(this.state, outcome)) {
        outcome = await runDoctor({ ...reportInput, options: base.options });
        resultBatch = { ...batch, affected: undefined };
      }
    } catch (error) {
      if (!run.stale && !this.closed) {
        const message = error instanceof Error ? error.message : String(error);
        config.logger.error(`Vite Doctor could not finish the Doctor Run: ${message}`, {
          error: error instanceof Error ? error : undefined,
        });
      }
      return;
    } finally {
      if (this.active === run) this.active = undefined;
      done.resolve();
    }
    if (outcome && !run.stale && !this.closed) this.record(resultBatch, outcome);
  }

  private record(batch: RunBatch, outcome: SurfaceRunOutcome) {
    const previous = this.state;
    const next =
      previous && batch.affected
        ? mergeAffectedRun(previous, batch.affected, outcome)
        : stateFromRun(outcome);
    this.state = next;
    if (!previous) {
      this.logReport(outcome);
      return;
    }
    const log = formatDelta(diffStates(previous, next), next, {
      root: this.paths.root,
      changed: batch.changed,
      reported: batch.reported,
      mode: this.options.mode ?? "error",
      maxWarnings: this.options.maxWarnings,
    });
    if (log) this.server.config.logger[log.level](log.message);
  }

  private runInWorker(input: SurfaceRunInput, run: ActiveRun, resolveImport: HostImportResolver) {
    return new Promise<SurfaceRunOutcome | undefined>((resolvePromise, reject) => {
      const worker = new Worker(workerUrl, { workerData: input });
      run.worker = worker;
      worker.unref();
      worker.on("message", (message: SurfaceWorkerMessage) => {
        if ("request" in message) {
          const { request, source, importer } = message;
          const reply = (resolution: SurfaceWorkerResolution) => {
            if (!run.stale) worker.postMessage(resolution);
          };
          if (!run.stale)
            void resolveImport(source, importer).then(
              (id) => reply({ request, id }),
              (error: unknown) => reply({ request, error: String(error) }),
            );
        } else if ("error" in message) reject(new Error(message.error));
        else if (!run.stale) {
          run.worker = undefined;
          worker.postMessage("flush");
          resolvePromise(message.outcome);
        }
      });
      worker.once("error", reject);
      worker.once("exit", () => resolvePromise(undefined));
    });
  }

  private logReport(outcome: SurfaceRunOutcome) {
    const { logger } = this.server.config;
    if (!outcome.report) return;
    if (outcome.shouldFail && (this.options.mode ?? "error") === "error")
      logger.error(outcome.report);
    else if (outcome.hasFindings) logger.warn(outcome.report);
    else logger.info(outcome.report);
  }
}

interface RunBatch {
  /** Files the run reports, or undefined for a full Doctor Run. */
  affected?: ReadonlySet<string>;
  /** Files whose change started the run. */
  changed: string[];
  /** A framework diagnostic reported at runtime started the run. */
  reported?: boolean;
}

interface ActiveRun extends RunBatch {
  initial: boolean;
  stale: boolean;
  worker?: Worker;
  done: Promise<void>;
  stop(): void;
}

function emptyChanges() {
  return {
    files: new Set<string>(),
    /** A changed file feeds Project Inventory for every file, so the next run is a full run. */
    full: false,
    changed: new Set<string>(),
    reported: false,
  };
}

const WATCHED_EVENTS = ["add", "change", "unlink"] as const;
const HOT_UPDATE_DEBOUNCE_MS = 100;

const doctorLookup = new AsyncLocalStorage<{ active: boolean }>();
const guarded = new WeakSet<Plugin>();
const resolvers = new Set([
  "vite:pre-alias",
  "vite:resolve",
  "vite:resolve-dev",
  "builtin:vite-resolve",
]);

// Only Vite's own resolvers should see scan mode. User plugins need normal alias
// resolution, including nested this.resolve calls, while app requests run concurrently.
async function withoutDiscovery<T>(
  plugins: readonly Plugin[],
  lookup: () => Promise<T>,
): Promise<T> {
  for (const plugin of plugins) {
    const hook = plugin.resolveId;
    if (!hook || !resolvers.has(plugin.name) || guarded.has(plugin)) continue;
    const handler = typeof hook === "function" ? hook : hook.handler;
    const resolveId: typeof handler = function (source, importer, options) {
      const lookupOptions = doctorLookup.getStore()?.active
        ? Object.create(Object.getPrototypeOf(options), {
            ...Object.getOwnPropertyDescriptors(options),
            scan: { value: true, enumerable: true, writable: true, configurable: true },
          })
        : options;
      return handler.call(this, source, importer, lookupOptions);
    };
    plugin.resolveId = typeof hook === "function" ? resolveId : { ...hook, handler: resolveId };
    guarded.add(plugin);
  }
  const scope = { active: true };
  try {
    return await doctorLookup.run(scope, lookup);
  } finally {
    scope.active = false;
  }
}

const SOURCE_FILE = /\.(?:vue|[cm]?[jt]sx?|mdc?)$/;
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git"]);

/**
 * A saved source file reruns Doctor for itself, except HTML, whose Rule queries can run from
 * other files. Package manifests and nested project markers can change the scope of the whole run.
 */
function hotUpdateKind(
  root: string,
  cache: string,
  file: string,
): "source" | "inventory" | undefined {
  const name = basename(file);
  // Finding the workspace root reads the disk, so only a save that could be one of its files does.
  if (PACKAGE_INPUTS.includes(name) && packageInputs(root).includes(file)) return "inventory";
  if (!isStrictlyInside(file, root)) return undefined;
  if (
    relative(root, file)
      .split("/")
      .some((name) => IGNORED_DIRECTORIES.has(name))
  )
    return undefined;
  // Doctor writes its cache during a run, which must not schedule another run.
  if (isStrictlyInside(file, cache)) return undefined;
  if (name === "package.json" || isNestedProjectMarker(name) || name.endsWith(".html"))
    return "inventory";
  return SOURCE_FILE.test(file) ? "source" : undefined;
}

const PACKAGE_INPUTS = ["pnpm-workspace.yaml", "pnpm-lock.yaml"];

function packageInputs(root: string): string[] {
  let directory = root;
  while (!existsSync(resolve(directory, "pnpm-workspace.yaml"))) {
    const parent = dirname(directory);
    if (parent === directory) {
      directory = root;
      break;
    }
    directory = parent;
  }
  return PACKAGE_INPUTS.map((name) => resolve(directory, name));
}

const workerUrl = new URL("./plugin-worker.mjs", import.meta.url);

function canRunInWorker(input: SurfaceRunInput, extensions: DoctorExtensionInput[]) {
  if (extensions.length > 0 || !existsSync(fileURLToPath(workerUrl))) return false;
  try {
    structuredClone(input);
    return true;
  } catch {
    return false;
  }
}
