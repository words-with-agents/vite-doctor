import { originalPositionFor, TraceMap, type EncodedSourceMap } from "@jridgewell/trace-mapping";
import type { ViteDevServer } from "vite";
import type { RuntimeFrameworkDiagnostic } from "./core/index.js";
import {
  RUNTIME_CALL_SITE,
  VITE_HMR_TIMESTAMP,
  runtimeCallSiteKey,
} from "./core/internal/runtime-call-site.js";

/** The event `nostics/reporters/dev` sends from the browser with `import.meta.hot.send()`. */
const NOSTICS_REPORT = "nostics:report";
// A page that reports in a loop must not grow the dev server's memory or every Doctor Run.
const MAX_REPORTS = 200;
const CODE = /^[A-Za-z][\w-]{0,63}$/;

/**
 * Collects the framework diagnostics a dev server's browser clients report, one per code,
 * message, and call site, until the dev server closes or the reported file is saved.
 */
export class RuntimeDiagnosticReports {
  private readonly reports = new Map<string, RuntimeFrameworkDiagnostic>();
  private readonly invalidatedTransforms = new WeakSet<object>();
  private traces: { key: string; mappings: string; trace: TraceMap }[] = [];
  private closed = false;
  private readonly onReport = (payload: unknown) => void this.receive(payload);

  constructor(
    private readonly server: ViteDevServer,
    private readonly resolveFile: (file: string) => string,
    private readonly reported: (report: RuntimeFrameworkDiagnostic) => void,
  ) {}

  listen() {
    this.server.ws.on(NOSTICS_REPORT, this.onReport);
  }

  close() {
    this.closed = true;
    this.server.ws.off(NOSTICS_REPORT, this.onReport);
  }

  list(): RuntimeFrameworkDiagnostic[] {
    return [...this.reports.values()];
  }

  /** Drops reports located in `file`, since the saved code may no longer report them. */
  forget(file: string): boolean {
    const source = this.resolveFile(file);
    const graph = this.server.environments.client.moduleGraph;
    for (const path of file === source ? [file] : [file, source]) {
      for (const module of graph.getModulesByFile(path) ?? []) {
        if (module.transformResult) this.invalidatedTransforms.add(module.transformResult);
      }
    }
    let forgot = false;
    for (const [key, report] of this.reports) {
      if (report.location?.file !== source) continue;
      this.reports.delete(key);
      forgot = true;
    }
    return forgot;
  }

  /**
   * Decodes `map` once while reports come from the same file or alternate between two. Only the
   * two most recently used maps are kept, so a page that reports from many files does not hold
   * every decoded map in memory.
   */
  private readonly traceMap = (map: EncodedSourceMap, file: string): TraceMap => {
    const { mappings } = map;
    const key = JSON.stringify([file, map.sourceRoot, map.sources]);
    const kept = this.traces.find((entry) => entry.key === key && entry.mappings === mappings);
    const latest = kept ?? { key, mappings, trace: new TraceMap(map, file) };
    const other = this.traces.find((entry) => entry.key !== key);
    this.traces = other ? [latest, other] : [latest];
    return latest.trace;
  };

  private async receive(payload: unknown) {
    const parsed = parseReport(payload);
    if (!parsed) return;
    const site = await servedCallSite(this.server, parsed.sources[0]);
    // Checked after the lookup, because a save during it can make room for this report.
    if (this.closed || this.reports.size >= MAX_REPORTS) return;
    const report = {
      ...parsed,
      ...locate(parsed.sources, site, this.invalidatedTransforms, this.traceMap),
    };
    if (report.location) report.location.file = this.resolveFile(report.location.file);
    const where = report.location?.line
      ? [report.location.file, report.location.line, report.location.column]
      : [report.location?.file, runtimeCallSiteKey(report.sources[0])];
    const key = JSON.stringify([report.code, report.why, where]);
    if (this.reports.has(key)) return;
    this.reports.set(key, report);
    this.reported(report);
  }
}

/** Accepts only the fields of nostics' `Diagnostic.toJSON()` that Doctor reports. */
function parseReport(payload: unknown): RuntimeFrameworkDiagnostic | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  // Reads the fields as unknown; each one is checked below.
  const { name, why, fix, docs, sources } = payload as Record<string, unknown>;
  if (typeof name !== "string" || !CODE.test(name)) return undefined;
  if (typeof why !== "string" || !why.trim()) return undefined;
  if (fix !== undefined && typeof fix !== "string") return undefined;
  if (docs !== undefined && (typeof docs !== "string" || !/^https?:\/\//.test(docs)))
    return undefined;
  const sourceList: unknown = sources === undefined ? [] : sources;
  if (
    !Array.isArray(sourceList) ||
    !sourceList.every((source): source is string => typeof source === "string")
  )
    return undefined;
  return {
    code: name,
    why,
    fix: fix?.trim() || undefined,
    docs,
    sources: sourceList,
  };
}

/** Finds the client module of a reported call site, a position in the code the dev server served. */
async function servedCallSite(server: ViteDevServer, source = "") {
  const [, at, line, column] = RUNTIME_CALL_SITE.exec(source) ?? [];
  const url = at && servedUrl(at, server.config.base);
  if (!url) return undefined;
  const module = await server.environments.client.moduleGraph
    .getModuleByUrl(url)
    .catch(() => undefined);
  return module && { module, url, line: Number(line), column: Number(column) };
}

/** Maps the first reported call site back to its source file through the module's source map. */
function locate(
  sources: string[],
  site: Awaited<ReturnType<typeof servedCallSite>>,
  invalidatedTransforms: WeakSet<object>,
  traceMap: (map: EncodedSourceMap, file: string) => TraceMap,
): Pick<RuntimeFrameworkDiagnostic, "location" | "locationGap"> {
  const [source] = sources;
  if (!source) return { locationGap: "The runtime reported no call site." };
  const unmapped = `Doctor did not map the call site ${source} to a source file in the dev server's module graph.`;
  const file = site?.module.file;
  if (!file) return { locationGap: unmapped };
  const { module, url, line: generatedLine, column: generatedColumn } = site;
  const partial = (locationGap: string) => ({ location: { file }, locationGap });
  if (
    !Number.isSafeInteger(generatedLine) ||
    generatedLine < 1 ||
    !Number.isSafeInteger(generatedColumn) ||
    generatedColumn < 1
  )
    return partial(`The runtime reported invalid coordinates in ${source}.`);

  const transform = module.transformResult;
  const map = transform?.map;
  const timestamp = Number(VITE_HMR_TIMESTAMP.exec(url)?.[1] ?? 0);
  const hmrTimestamp = module.lastHMRTimestamp;
  const invalidationTimestamp = module.lastInvalidationTimestamp;
  if (
    (transform && invalidatedTransforms.has(transform)) ||
    timestamp !== hmrTimestamp ||
    timestamp < invalidationTimestamp
  )
    return partial(
      `Doctor cannot match the call site ${source} to the current dev server transform.`,
    );

  const notMapped = `The dev server's source map for ${source} does not map back to ${file}.`;
  if (!map?.mappings) return partial(notMapped);
  try {
    // SAFETY: Vite emits version 3 source maps with VLQ-encoded mappings, as TraceMap expects.
    const original = originalPositionFor(traceMap(map as EncodedSourceMap, file), {
      line: generatedLine,
      column: generatedColumn - 1,
    });
    if (original.line !== null && original.source && original.source.split("?")[0] === file)
      return { location: { file, line: original.line, column: original.column + 1 } };
  } catch {
    return partial(`Doctor could not read the dev server's source map for ${source}.`);
  }
  return partial(notMapped);
}

/** The dev server URL of a reported call site, without the origin and the Vite `base`. */
function servedUrl(at: string, base: string): string | undefined {
  let path: string;
  if (/^https?:\/\//.test(at)) {
    const url = URL.parse(at);
    if (!url) return undefined;
    path = url.pathname + url.search;
  } else if (at.startsWith("/")) path = at;
  else return undefined;
  if (base !== "/" && path.startsWith(base)) path = `/${path.slice(base.length)}`;
  return path;
}
