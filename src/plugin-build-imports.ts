import { isAbsolute } from "pathe";
import { isBuiltin } from "node:module";
import type { Plugin } from "vite";
import type { HostImportResolver } from "./core/internal/host-imports.js";
import type { HookContext, HookParameters, PluginState } from "./plugin-build.js";
import { hookEnvironment } from "./plugin-surface.js";

export type CachedResolution = { id: string; external: boolean | "absolute" | "relative" };
type Observations = Map<string, Map<string, string | CachedResolution | undefined>>;
export type BuildImports = Record<"static" | "dynamic" | "shared", Observations>;
export type BuildContext = HookContext<"buildEnd">;

const workerQueryMeta = "vite-doctor:worker-query";
const workerRequest = /[?&](?:worker|sharedworker)(?:&|$)/;
const workerFileRequest = /[?&]worker_file&type=/;

export function trackWorkerQueries(plugins: readonly Plugin[]) {
  const worker = plugins.find(({ name }) => name === "vite:worker");
  if (!worker) return;
  const load = worker.load;
  const loadHandler = typeof load === "object" ? load.handler : load;
  if (loadHandler) {
    const handler: NonNullable<typeof loadHandler> = async function (id, ...args) {
      const result = await loadHandler.call(this, id, ...args);
      if (!workerRequest.test(id)) return result;
      return typeof result === "string"
        ? result && markWorkerQuery({ code: result })
        : result?.code
          ? markWorkerQuery(result)
          : result;
    };
    worker.load = typeof load === "object" ? { ...load, handler } : handler;
  }
  const transform = worker.transform;
  const transformHandler = typeof transform === "object" ? transform.handler : transform;
  if (transformHandler) {
    const handler: NonNullable<typeof transformHandler> = async function (code, id, ...args) {
      const result = await transformHandler.call(this, code, id, ...args);
      if (!workerRequest.test(id) || workerFileRequest.test(id)) return result;
      return typeof result === "string"
        ? result && markWorkerQuery({ code: result })
        : result?.code
          ? markWorkerQuery(result)
          : result;
    };
    worker.transform = typeof transform === "object" ? { ...transform, handler } : handler;
  }
}

function markWorkerQuery<T extends { code?: unknown; meta?: object | null }>(result: T) {
  return { ...result, meta: { ...result.meta, [workerQueryMeta]: true } };
}

export function buildImportResolver(
  context: BuildContext,
  observed: BuildImports,
): HostImportResolver {
  const staticModules = new Map<string, Map<string, string | undefined>>();
  const dynamicModules = new Map<string, Map<string, string | undefined>>();
  const vueModules = new Map<string, readonly string[]>();
  function modulesOf(importer: string): readonly string[] {
    if (!importer.endsWith(".vue")) return [importer];
    let modules = vueModules.get(importer);
    if (!modules) {
      const imported = context.getModuleInfo(importer)?.importedIds ?? [];
      modules = [importer, ...imported.filter((id) => vueScriptOwner(id) === importer)];
      vueModules.set(importer, modules);
    }
    return modules;
  }
  function edges(id: string, walkDynamic?: typeof import("./core/internal/facts.js").walkAstFacts) {
    const dynamic = walkDynamic !== undefined;
    const modules = dynamic ? dynamicModules : staticModules;
    let imports = modules.get(id);
    if (imports) return imports;
    modules.set(id, (imports = new Map()));
    const info = context.getModuleInfo(id);
    if (!info?.code) return imports;
    const sources = new Set<string>();
    let program: ReturnType<BuildContext["parse"]>;
    try {
      program = context.parse(info.code);
    } catch {
      return imports;
    }
    if (walkDynamic) {
      walkDynamic(program, (node) => {
        if (
          node.type === "ImportExpression" &&
          node.source.type === "Literal" &&
          typeof node.source.value === "string"
        )
          sources.add(node.source.value);
      });
    } else {
      for (const statement of program.body) {
        if (
          (statement.type === "ImportDeclaration" ||
            statement.type === "ExportNamedDeclaration" ||
            statement.type === "ExportAllDeclaration") &&
          typeof statement.source?.value === "string"
        )
          sources.add(statement.source.value);
      }
    }
    const resolutions = new Set(dynamic ? info.dynamicallyImportedIds : info.importedIds);
    const resolutionKey = dynamic ? "dynamicallyImportedIdResolutions" : "importedIdResolutions";
    const cached: unknown = Reflect.get(info, resolutionKey);
    const cachedResolutions = new Set<unknown>(Array.isArray(cached) ? cached : undefined);
    const recorded = (dynamic ? observed.dynamic : observed.static).get(id);
    for (const source of sources) {
      const observation = recorded?.has(source)
        ? recorded.get(source)
        : observed.shared.get(id)?.get(source);
      const resolved =
        typeof observation === "string"
          ? observation
          : observation && !observation.external && cachedResolutions.has(observation)
            ? observation.id
            : undefined;
      imports.set(
        source,
        resolved && resolutions.has(resolved) && context.getModuleInfo(resolved)?.code != null
          ? resolved
          : undefined,
      );
    }
    return imports;
  }

  return async (source, importer, kind) => {
    if (kind === "type-only") return;
    // facts.js loads oxc-parser, which a serve-mode Doctor Run keeps off the main thread.
    const walkDynamic =
      kind === "dynamic-import"
        ? (await import("./core/internal/facts.js")).walkAstFacts
        : undefined;
    const matches = new Set<string | undefined>();
    for (const id of modulesOf(importer)) {
      const imports = edges(id, walkDynamic);
      if (imports.has(source)) matches.add(imports.get(source));
    }
    if (matches.size !== 1) return;
    const id = matches.values().next().value;
    if (kind === "worker" && (!id || context.getModuleInfo(id)?.meta[workerQueryMeta] !== true))
      return;
    return id;
  };
}

function vueScriptOwner(id: string) {
  const queryStart = id.indexOf("?");
  if (queryStart < 0) return;
  const file = id.slice(0, queryStart);
  if (!file.endsWith(".vue")) return;
  const query = new URLSearchParams(id.slice(queryStart + 1));
  if (query.has("vue") && query.get("type") === "script" && !query.has("src")) return file;
}

export async function resolveId(
  state: PluginState,
  context: HookContext<"resolveId">,
  ...[source, importer, resolveContext]: HookParameters<"resolveId">
) {
  const env = hookEnvironment(context);
  const key = env ?? state.config;
  const buildImports = key && state.buildImports.get(key);
  const kind = "kind" in resolveContext ? resolveContext.kind : undefined;
  const imports =
    kind === "dynamic-import"
      ? buildImports?.dynamic
      : kind === "import-statement"
        ? buildImports?.static
        : kind === undefined
          ? buildImports?.shared
          : undefined;
  const observeImport =
    imports &&
    importer &&
    isAbsolute(importer) &&
    (!/[?#\0]/.test(importer) || vueScriptOwner(importer)) &&
    !importer.split("/").includes("node_modules");
  const inspectStub =
    state.inspectBuild &&
    context.meta.rolldownVersion &&
    env?.config.consumer === "client" &&
    env.config.command === "build" &&
    importer &&
    isBuiltin(source);
  if (!importer || (!observeImport && !inspectStub)) return;
  const resolution = await context.resolve(source, importer, { ...resolveContext, skipSelf: true });
  if (observeImport) {
    let sources = imports.get(importer);
    if (!sources) imports.set(importer, (sources = new Map()));
    const id = resolution && !resolution.external ? resolution.id : undefined;
    const previous = sources.get(source);
    if (!sources.has(source) || (previous && typeof previous !== "string")) {
      sources.set(source, id);
    } else if (previous !== id) {
      sources.set(source, undefined);
    }
  }
  if (inspectStub && resolution && !resolution.external) {
    let resolutions = state.stubResolutions.get(env);
    if (!resolutions) state.stubResolutions.set(env, (resolutions = new Map()));
    resolutions.set(`${importer}\0${source}`, resolution.id);
  }
  return resolution;
}
