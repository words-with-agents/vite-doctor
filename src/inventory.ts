import { basename, relative, resolve } from "pathe";
import type {
  ComponentUsageGraph,
  DoctorFramework,
  DoctorRunOptions,
  ImportGraph,
  NuxtProjectInfo,
} from "./core/index.js";
import { sessionAutoImportBundles } from "./core/internal/auto-import-edges.js";
import { componentUsageGraph } from "./core/internal/component-inventory.js";
import { parseSourceFiles, sourceFacts } from "./core/internal/facts.js";
import type { StagedStore } from "./core/internal/cache-store.js";
import {
  createScanSession,
  stageScanCache,
  type ScanSession,
} from "./core/internal/scan-session.js";
import { importGraphInventory } from "./core/internal/workspace-graph.js";
import type { MetadataReportFormat } from "./cli-options.js";
import { viteDoctorRunOptions } from "./doctor.js";
import { viteDoctorVersion } from "./version.js";

type InventoryRuntime = "client" | "server" | "build";

/** Project Inventory as `vite-doctor inventory` prints it. Paths are relative to `root`. */
export interface InventoryReport {
  schema: "vite-doctor.inventory/v1";
  version: string;
  root: string;
  /** The project summary, printed when the command names no file. */
  project?: ProjectInventorySummary;
  /** One file's facts, printed when the command names a file. */
  file?: FileInventory;
  /** Evidence Doctor could not establish; a missing fact is unknown, not absent. */
  gaps: Array<{ source: string; message: string; files: string[] }>;
}

interface ProjectInventorySummary {
  framework: DoctorFramework;
  packages: Array<{
    root: string;
    name?: string;
    framework: DoctorFramework;
    runtimes: Record<string, string>;
    rulePacks: string[];
  }>;
  /** Rule Packs whose Presets this run selects. */
  rulePacks: string[];
  sourceFiles: number;
  nuxt?: {
    manifest: "current" | "stale" | "missing";
    ssr: boolean;
    /** Highest priority first: the app, then each layer it extends. */
    layers: Array<{ root: string; name?: string; priority: number }>;
    entrances: Partial<Record<NuxtEntrance, number>>;
  };
  /** Project-owned bindings Nuxt or Nitro auto-imports, so code calls them without an import. */
  helpers: Array<{ name: string; file: string; bundle: "nuxt" | "nitro" }>;
  componentContracts: Array<{ file: string; contract: unknown }>;
  /** Every Doctor config key that declares something about the project, such as `guards`. */
  declarations: Record<string, unknown>;
  ruleOptions: Record<string, unknown>;
}

type NuxtEntrance =
  | "pages"
  | "layouts"
  | "components"
  | "plugins"
  | "routeMiddleware"
  | "serverRoutes"
  | "serverMiddleware";

interface FileInventory {
  path: string;
  /** Whether the file is a source file of the Doctor Run; facts below are empty when it is not. */
  analyzed: boolean;
  layer?: string;
  /** Runtimes whose bundles Doctor proved include the file; unset when it cannot tell. */
  runtimes?: InventoryRuntime[];
  /** Runtimes the file may also run in through unproven auto-import or dynamic edges. */
  possibleRuntimes?: InventoryRuntime[];
  provides: Array<{ name: string; bundle: "nuxt" | "nitro" }>;
  autoImportedBy: Array<{ file: string; name: string; bundle: "nuxt" | "nitro" }>;
  importedBy: string[];
  renderedBy: string[];
  /** Independent registered roots that reach the file through source edges, not composed Views. */
  renderRoots: Array<{ kind: "page" | "layout" | "app"; file: string; route?: string }>;
  contract?: unknown;
}

// Keys that configure the Doctor Run itself; every other key declares something about the project.
const RUN_CONFIG_KEYS = new Set([
  "extends",
  "analyses",
  "include",
  "exclude",
  "rules",
  "overrides",
  "suppressions",
  "cache",
  "score",
  "extensions",
]);

/**
 * Collects Project Inventory through the same session a Doctor Run starts with, without running
 * Rules. `file` is an absolute path inside `options.root`. Call `save` once the report is printed,
 * so a slow disk cannot delay it.
 */
export async function createInventoryReport(
  options: DoctorRunOptions,
  file?: string,
): Promise<{ report: InventoryReport; save: () => void }> {
  const session = await createScanSession(await viteDoctorRunOptions(options));
  await parseSourceFiles(session);
  let store: StagedStore | undefined;
  // A store that exists holds Rule results this run did not check, and rewriting it for a few
  // edited files costs more than parsing them again. The graphs need the memory a write takes, so
  // the write comes first and only the wait for the disk is left to `save`.
  if (!session.cache.hasStore()) {
    session.facts = await sourceFacts(session);
    store = stageScanCache(session);
  }
  try {
    return { report: await inventoryReport(session, file), save: () => store?.replace() };
  } catch (error) {
    store?.discard();
    throw error;
  }
}

async function inventoryReport(session: ScanSession, file?: string): Promise<InventoryReport> {
  const graph = await importGraphInventory(session);
  const components = await componentUsageGraph(session);
  const registrations = nuxtRegistrations(session.project.nuxt);
  const gaps = (session.project.evidenceGaps ?? []).map(({ source, message, files }) => ({
    source,
    message,
    files,
  }));
  const report: InventoryReport = {
    schema: "vite-doctor.inventory/v1",
    version: viteDoctorVersion,
    root: session.root,
    gaps,
  };
  if (file === undefined) {
    report.project = projectSummary(session, components);
    const entrances = report.project.nuxt?.entrances;
    if (entrances) {
      const unknown = ENTRANCES.filter(([, key]) => entrances[key] === undefined);
      if (unknown.length) report.gaps.push(registrationGap(unknown.map(([label]) => label)));
    }
    return report;
  }
  const path = relative(session.root, file);
  const runtimes = fileRuntimes(session, graph, components);
  report.file = fileInventory(session, graph, components, runtimes, file);
  report.gaps = gaps.filter(({ files }) => !files.length || files.includes(path));
  if (report.file.analyzed && session.project.nuxt) {
    const unknown = [
      ...(registrations.pages === undefined ? ["pages"] : []),
      ...(registrations.layouts === undefined ? ["layouts"] : []),
      ...(!registrations.mainCurrent ? ["app root"] : []),
      ...(registrations.handlers === undefined ? ["Nitro handlers"] : []),
    ];
    if (unknown.length) report.gaps.push(registrationGap(unknown, [path]));
  }
  if (report.file.possibleRuntimes) {
    report.gaps.push({
      source: "vite-doctor/inventory",
      message: runtimes?.dynamic.has(file)
        ? "Doctor cannot establish the runtime of all dynamic imports or component usages that may reach this file."
        : "Doctor does not follow auto-imports that templates read, so the app bundle may include this file.",
      files: [path],
    });
  }
  if (report.file.analyzed && !report.file.runtimes) {
    report.gaps.push({
      source: "vite-doctor/inventory",
      message:
        session.project.framework === "nuxt"
          ? "Runtimes come from the bundles a current Nuxt manifest registers. Run nuxt prepare with the Doctor module installed."
          : "Doctor establishes runtimes for Nuxt projects only.",
      files: [path],
    });
  } else if (report.file.runtimes?.length === 0 && !report.file.possibleRuntimes) {
    report.gaps.push({
      source: "vite-doctor/inventory",
      message:
        "No registered entry or supported dependency path established a runtime for this file.",
      files: [path],
    });
  }
  return report;
}

const ENTRANCES = [
  ["pages", "pages"],
  ["layouts", "layouts"],
  ["components", "components"],
  ["plugins", "plugins"],
  ["route middleware", "routeMiddleware"],
  ["server routes", "serverRoutes"],
  ["server middleware", "serverMiddleware"],
] as const;

function registrationGap(labels: string[], files: string[] = []): InventoryReport["gaps"][number] {
  return {
    source: "vite-doctor/inventory",
    message: `No current Nuxt registration evidence for ${labels.join(", ")}. Run nuxt prepare with the Doctor module installed.`,
    files,
  };
}

function nuxtRegistrations(nuxt: NuxtProjectInfo | undefined) {
  const manifest = nuxt?.manifest?.isCurrent ? nuxt.manifest : undefined;
  const nitroCurrent = Boolean(manifest?.appRegistrationIgnore);
  return {
    pages:
      manifest?.resolvedAppCurrent?.pages && manifest.resolvedApp?.pagesResolved
        ? manifest.pages
        : undefined,
    layouts: manifest?.resolvedAppCurrent?.layouts ? manifest.resolvedApp?.layouts : undefined,
    mainCurrent: manifest?.resolvedAppCurrent?.mainComponent === true,
    app: manifest?.resolvedAppCurrent?.mainComponent
      ? manifest.resolvedApp?.mainComponent
      : undefined,
    components: manifest?.resolvedComponents,
    plugins: manifest?.resolvedPlugins,
    middleware: manifest?.resolvedMiddleware,
    nitroCurrent,
    handlers: nitroCurrent
      ? manifest?.resolvedServerHandlers?.filter((handler) => !handler.synthetic)
      : undefined,
  };
}

function projectSummary(
  session: ScanSession,
  components: ComponentUsageGraph,
): ProjectInventorySummary {
  const { project, config } = session;
  const declarations = Object.fromEntries(
    Object.entries(config).filter(([key]) => !RUN_CONFIG_KEYS.has(key)),
  );
  const ruleOptions = Object.fromEntries(
    [...session.ruleConfigs]
      .filter(([, rule]) => rule.enabled && rule.options !== undefined)
      .map(([ruleId, rule]) => [ruleId, rule.options]),
  );
  return {
    framework: project.framework,
    packages: session.workspaceActivations.map((item) => ({
      root: item.root,
      ...(item.name ? { name: item.name } : {}),
      framework: item.framework,
      runtimes: Object.fromEntries(
        Object.entries(item.runtimes ?? {}).map(([name, runtime]) => [
          name,
          runtime.version ?? runtime.state,
        ]),
      ),
      rulePacks: item.rulePacks,
    })),
    rulePacks: session.rulePacks.filter((pack) => pack.selected).map((pack) => pack.name),
    sourceFiles: session.files.length,
    ...(project.nuxt ? { nuxt: nuxtSummary(session, project.nuxt) } : {}),
    helpers: helpers(session),
    componentContracts: [...components.components.values()].flatMap((node) =>
      node.facts.doctorOption && "value" in node.facts.doctorOption
        ? [{ file: node.relativePath, contract: node.facts.doctorOption.value }]
        : [],
    ),
    declarations,
    ruleOptions,
  };
}

function nuxtSummary(
  session: ScanSession,
  nuxt: NuxtProjectInfo,
): NonNullable<ProjectInventorySummary["nuxt"]> {
  const { root } = session;
  const manifest = nuxt.manifest;
  const current = Boolean(manifest?.isCurrent);
  // Entrances count the run's own files, not those Nuxt, modules, or the build directory add.
  const owned = (files: Array<string | undefined>) =>
    new Set(
      files.flatMap((file) => {
        const path = file && resolve(root, file);
        return path && session.handlesByPath.has(path) ? [path] : [];
      }),
    ).size;
  const { pages, layouts, components, plugins, middleware, handlers } = nuxtRegistrations(nuxt);
  const counts = {
    pages: pages?.map(({ file }) => file),
    layouts: layouts && Object.values(layouts),
    components: components?.map(({ file }) => file),
    plugins: plugins?.map(({ file }) => file),
    routeMiddleware: middleware,
    serverRoutes: handlers?.filter(({ middleware }) => !middleware).map(({ file }) => file),
    serverMiddleware: handlers?.filter(({ middleware }) => middleware).map(({ file }) => file),
  };
  return {
    manifest: current ? "current" : manifest?.hasManifest ? "stale" : "missing",
    ssr: nuxt.ssr !== false,
    layers: [...nuxt.layers]
      .sort((left, right) => left.priority - right.priority)
      .map((layer) => ({
        root: relative(root, layer.root) || ".",
        ...(layer.name ? { name: layer.name } : {}),
        priority: layer.priority,
      })),
    entrances: Object.fromEntries(
      Object.entries(counts).flatMap(([name, files]) => (files ? [[name, owned(files)]] : [])),
    ),
  };
}

function helpers(session: ScanSession): ProjectInventorySummary["helpers"] {
  const paths = new Map(session.facts.map((fact) => [fact.fileId, fact.relativePath]));
  return (sessionAutoImportBundles(session)?.providers ?? [])
    .map(({ name, file, bundle }) => ({ name, file: paths.get(file)!, bundle }))
    .sort(
      (left, right) =>
        left.file.localeCompare(right.file) ||
        left.name.localeCompare(right.name) ||
        left.bundle.localeCompare(right.bundle),
    );
}

interface FileRuntimes {
  proven: Map<string, Set<InventoryRuntime>>;
  possible: Map<string, Set<InventoryRuntime>>;
  dynamic: Set<string>;
}

function fileRuntimes(
  session: ScanSession,
  graph: ImportGraph,
  components: ComponentUsageGraph,
): FileRuntimes | undefined {
  const nuxt = session.project.nuxt;
  if (!nuxt?.manifest?.isCurrent) return undefined;
  const {
    app,
    layouts,
    pages,
    plugins,
    middleware,
    handlers,
    nitroCurrent,
    components: registered,
  } = nuxtRegistrations(nuxt);
  const proven = new Map<string, Set<InventoryRuntime>>();
  const possible = new Map<string, Set<InventoryRuntime>>();
  const dynamic = new Set<string>();
  const add = (runtimes: typeof proven, file: string, runtime: InventoryRuntime) => {
    let set = runtimes.get(file);
    if (!set) runtimes.set(file, (set = new Set()));
    set.add(runtime);
  };
  const paths = new Map(session.facts.map((fact) => [fact.fileId, fact.path]));
  const modules = new Set(
    (session.project.nuxtModuleDefinitions ?? []).map(({ entry }) => resolve(session.root, entry)),
  );
  const build = session.facts
    .filter(
      (fact) =>
        /^(?:nuxt|vite)\.config\.[cm]?[jt]s$/.test(basename(fact.path)) || modules.has(fact.path),
    )
    .map((fact) => fact.path);
  const appEntries = [app, ...Object.values(layouts ?? {}), ...(middleware ?? [])];
  const nitroEntries = nitroCurrent
    ? [
        ...(handlers ?? []).map(({ file }) => file),
        ...(nuxt.nitroAutoImports?.plugins ?? []),
        ...(nuxt.nitroAutoImports?.taskHandlers ?? []),
      ]
    : [];
  const registeredComponents = new Set(registered?.map(({ file }) => resolve(session.root, file)));
  const collect = (
    runtime: InventoryRuntime,
    entries: Array<string | undefined>,
    bundle?: "nuxt" | "nitro",
  ) => {
    const roots = entries.flatMap((file) => (file ? [resolve(session.root, file)] : []));
    const walk = (uncertain: boolean, seeds = roots) =>
      reach(seeds, (file) => [
        ...graph
          .importsOf(file)
          .flatMap((edge) =>
            edge.to &&
            !edge.typeOnly &&
            (edge.kind !== "auto-import" || edge.autoImportBundle === bundle) &&
            (edge.kind !== "dynamic-import" || uncertain) &&
            edge.specifier !== "#components"
              ? [edge.to]
              : [],
          ),
        ...(bundle === "nuxt"
          ? (components.components.get(file)?.renders ?? []).flatMap((edge) =>
              edge.target &&
              edge.resolvedBy === "nuxt-components" &&
              edge.nuxtRuntimeBinding &&
              registeredComponents.has(edge.target) &&
              (edge.nuxtMode !== "client" || runtime === "client") &&
              (edge.nuxtMode !== "server" || runtime === "server") &&
              (runtime !== "server" ||
                (!edge.clientOnlySlot && (!edge.unknownSsrSlot || uncertain)))
                ? [edge.target]
                : [],
            )
          : []),
      ]);
    const reached = walk(false);
    for (const file of reached) add(proven, file, runtime);
    for (const file of walk(true)) {
      if (reached.has(file)) continue;
      add(possible, file, runtime);
      dynamic.add(file);
    }
    return walk;
  };
  const appWalks = (["client", "server"] as const)
    .filter((runtime) => runtime !== "server" || nuxt.ssr !== false)
    .map((runtime) => {
      const entries = [...(pages ?? []), ...(plugins ?? [])].filter(({ file, mode }) => {
        const effectiveMode = mode ?? /\.(client|server)\.[^./]+$/.exec(file ?? "")?.[1];
        return (
          (!effectiveMode || effectiveMode === "all" || effectiveMode === runtime) &&
          !(
            runtime === "server" &&
            file &&
            nuxt.manifest?.clientOnlyRoutePages?.includes(resolve(session.root, file))
          )
        );
      });
      return {
        runtime,
        walk: collect(runtime, [...appEntries, ...entries.map(({ file }) => file)], "nuxt"),
      };
    });
  const unread = (sessionAutoImportBundles(session)?.providers ?? []).flatMap(
    ({ file, bundle }) => {
      const path = paths.get(file);
      return bundle === "nuxt" && path && !proven.has(path) ? [path] : [];
    },
  );
  for (const { runtime, walk } of appWalks)
    for (const file of walk(false, unread)) add(possible, file, runtime);
  collect("server", nitroEntries, "nitro");
  collect("build", build);
  return { proven, possible, dynamic };
}

function reach(entries: string[], dependencies: (file: string) => string[]): Set<string> {
  const seen = new Set(entries);
  const queue = [...entries];
  for (const file of queue) {
    for (const target of dependencies(file)) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}

function fileInventory(
  session: ScanSession,
  graph: ImportGraph,
  components: ComponentUsageGraph,
  runtimes: FileRuntimes | undefined,
  file: string,
): FileInventory {
  const { root } = session;
  const path = relative(root, file);
  const analyzed = session.handlesByPath.has(file) && graph.files.includes(file);
  const layer = session.project.nuxt?.layers
    .filter((item) => file.startsWith(`${item.root}/`))
    .sort((left, right) => right.root.length - left.root.length)[0];
  const importers = graph.importersOf(file).filter((edge) => !edge.typeOnly);
  const node = components.components.get(file);
  const fileId = session.facts.find((fact) => fact.path === file)?.fileId;
  const order = ["client", "server", "build"] as const;
  const possible = order.filter(
    (runtime) =>
      runtimes?.possible.get(file)?.has(runtime) && !runtimes.proven.get(file)?.has(runtime),
  );
  return {
    path,
    analyzed,
    ...(layer ? { layer: relative(root, layer.root) || "." } : {}),
    ...(analyzed && runtimes
      ? { runtimes: order.filter((runtime) => runtimes.proven.get(file)?.has(runtime)) }
      : {}),
    ...(analyzed && possible.length ? { possibleRuntimes: possible } : {}),
    provides: (sessionAutoImportBundles(session)?.providers ?? [])
      .filter((provider) => provider.file === fileId)
      .map(({ name, bundle }) => ({ name, bundle })),
    autoImportedBy: importers
      .filter((edge) => edge.kind === "auto-import")
      .map((edge) => ({
        file: relative(root, edge.from),
        name: edge.specifier,
        bundle: edge.autoImportBundle ?? "nuxt",
      })),
    importedBy: [
      ...new Set(
        importers
          .filter((edge) => edge.kind !== "auto-import")
          .map((edge) => relative(root, edge.from)),
      ),
    ],
    renderedBy: [...new Set(node?.callers.map((edge) => relative(root, edge.from)))],
    renderRoots: renderRoots(session, graph, components, file),
    ...(node?.facts.doctorOption && "value" in node.facts.doctorOption
      ? { contract: node.facts.doctorOption.value }
      : {}),
  };
}

/** The page, layout, and app roots that reach `file` through imports and template usages. */
function renderRoots(
  session: ScanSession,
  graph: ImportGraph,
  components: ComponentUsageGraph,
  file: string,
): FileInventory["renderRoots"] {
  const { root } = session;
  const { pages, layouts, app } = nuxtRegistrations(session.project.nuxt);
  const roots = new Map<string, { kind: "page" | "layout" | "app"; route?: string }>();
  for (const page of pages ?? []) {
    if (!page.file) continue;
    const route = page.fullPath ?? page.path;
    roots.set(resolve(root, page.file), { kind: "page", ...(route ? { route } : {}) });
  }
  for (const layout of Object.values(layouts ?? {}))
    roots.set(resolve(root, layout), { kind: "layout" });
  if (app) roots.set(resolve(root, app), { kind: "app" });
  const seen = new Set([file]);
  const queue = [file];
  const found: FileInventory["renderRoots"] = [];
  for (const current of queue) {
    const view = roots.get(current);
    if (view) found.push({ ...view, file: relative(root, current) });
    const users = [
      ...graph
        .importersOf(current)
        .filter((edge) => !edge.typeOnly && edge.autoImportBundle !== "nitro")
        .map((edge) => edge.from),
      ...(components.components.get(current)?.callers.map((edge) => edge.from) ?? []),
    ];
    for (const user of users) {
      if (seen.has(user)) continue;
      seen.add(user);
      queue.push(user);
    }
  }
  const order = { app: 0, layout: 1, page: 2 };
  return found.sort(
    (left, right) => order[left.kind] - order[right.kind] || left.file.localeCompare(right.file),
  );
}

export function formatInventoryReport(
  report: InventoryReport,
  format: MetadataReportFormat,
): string {
  if (format === "json") return `${JSON.stringify(report, null, 2)}\n`;
  if (format === "agent") return `${JSON.stringify({ ...report, status: "ready" })}\n`;
  const lines = report.file
    ? fileLines(report.file)
    : report.project
      ? projectLines(report.root, report.project)
      : [];
  if (report.gaps.length) {
    lines.push("Evidence gaps:");
    for (const gap of report.gaps)
      lines.push(`  ${gap.message}${gap.files.length ? ` (${listed(gap.files, 5)})` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

function projectLines(root: string, project: ProjectInventorySummary): string[] {
  const lines = [`Project Inventory of ${root}`];
  for (const item of project.packages) {
    const runtimes = Object.entries(item.runtimes)
      .map(([name, version]) => `${name} ${version}`)
      .join(", ");
    lines.push(
      `  ${item.root === "." ? "project" : item.root}: ${item.framework}${runtimes ? ` (${runtimes})` : ""}`,
    );
  }
  lines.push(`  Rule Packs: ${project.rulePacks.join(", ") || "none"}`);
  lines.push(`  source files: ${project.sourceFiles}`);
  if (project.nuxt) {
    const { nuxt } = project;
    lines.push(`  Nuxt manifest: ${nuxt.manifest}, SSR ${nuxt.ssr ? "on" : "off"}`);
    lines.push(
      `  layers, highest priority first: ${nuxt.layers
        .map((layer) => (layer.name ? `${layer.root} (${layer.name})` : layer.root))
        .join(", ")}`,
    );
    const entrances = nuxt.entrances;
    lines.push(
      `  entrances: ${ENTRANCES.map(([label, key]) => `${entrances[key] ?? "unknown"} ${label}`).join(", ")}`,
    );
  }
  if (project.helpers.length) {
    lines.push("  auto-imported helpers:");
    const byFile = new Map<string, string[]>();
    for (const helper of project.helpers) {
      const names = byFile.get(helper.file) ?? [];
      names.push(helper.bundle === "nitro" ? `${helper.name} (server)` : helper.name);
      byFile.set(helper.file, names);
    }
    for (const [file, names] of [...byFile].slice(0, HELPER_FILES))
      lines.push(`    ${file}: ${names.join(", ")}`);
    if (byFile.size > HELPER_FILES)
      lines.push(`    ${byFile.size - HELPER_FILES} more files; --format json lists them all`);
  }
  for (const { file, contract } of project.componentContracts)
    lines.push(`  component contract: ${file} ${JSON.stringify(contract)}`);
  for (const [key, value] of Object.entries(project.declarations))
    lines.push(`  declared ${key}: ${JSON.stringify(value)}`);
  for (const [ruleId, options] of Object.entries(project.ruleOptions))
    lines.push(`  rule options ${ruleId}: ${JSON.stringify(options)}`);
  lines.push("vite-doctor inventory <file> prints one file's runtimes, importers, and Views.");
  return lines;
}

const HELPER_FILES = 30;

function fileLines(file: FileInventory): string[] {
  const lines = [file.path];
  if (!file.analyzed) {
    lines.push("  not a source file of the Doctor Run");
    return lines;
  }
  if (file.layer) lines.push(`  layer: ${file.layer}`);
  if (file.runtimes) {
    const possible = file.possibleRuntimes ? `; possibly ${file.possibleRuntimes.join(", ")}` : "";
    lines.push(`  runtimes: ${file.runtimes.join(", ") || "none reached"}${possible}`);
  }
  if (file.provides.length)
    lines.push(
      `  auto-imports: ${file.provides.map(({ name, bundle }) => (bundle === "nitro" ? `${name} (server)` : name)).join(", ")}`,
    );
  if (file.autoImportedBy.length)
    lines.push(
      `  auto-imported by: ${listed(
        file.autoImportedBy.map(({ file: from, name }) => `${from} (${name})`),
        20,
      )}`,
    );
  if (file.importedBy.length) lines.push(`  imported by: ${listed(file.importedBy, 20)}`);
  if (file.renderedBy.length) lines.push(`  rendered by: ${listed(file.renderedBy, 20)}`);
  if (file.renderRoots.length)
    lines.push(
      `  render roots: ${listed(
        file.renderRoots.map((root) =>
          root.route ? `${root.route} (${root.file})` : `${root.kind} ${root.file}`,
        ),
        20,
      )}`,
    );
  if (file.contract !== undefined)
    lines.push(`  component contract: ${JSON.stringify(file.contract)}`);
  return lines;
}

function listed(items: string[], limit: number): string {
  return items.length > limit
    ? `${items.slice(0, limit).join(", ")}, and ${items.length - limit} more`
    : items.join(", ");
}
