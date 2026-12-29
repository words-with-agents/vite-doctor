import { existsSync, readFileSync, statSync } from "node:fs";
import { getCallSites } from "node:util";
import { getLayerDirectories, resolveIgnorePatterns } from "nuxt/kit";
import type { Nuxt, NuxtApp, NuxtPage, TSReference } from "nuxt/schema";
import { isAbsolute, join, relative, resolve } from "pathe";
import { resolveAlias as resolveNitroAlias } from "pathe/utils";
import { parse } from "semver";
import type { DoctorConfig } from "../../../core/index.js";
import { nuxtAppInputSignature } from "../../../core/internal/nuxt-app-inputs.js";
import { nuxtServerInventory } from "../../../core/internal/runtime-graph.js";
import { sha256 } from "../../../core/internal/utils.js";
import type { NuxtAppInventoryInputs } from "../../../core/primitives.js";
import { appRegistration } from "./app-registration.js";
import { normalizeAutoImports } from "./auto-imports.js";
import type {
  NitroHandler,
  NitroInstanceView,
  ResolvedPageSource,
  SetupState,
} from "./evidence.js";
import { collectExtensionEntries, collectModuleSources, writeManifest } from "./manifest.js";
import { captureCssRegistrationInputs } from "./css-evidence.js";
import {
  captureNitroAutoImports,
  createNitroRegistrationResolver,
  nitroTaskEvidencePlugin,
} from "./nitro.js";
import {
  capturePageInputs,
  captureRouteDiscoveryInputs,
  clientOnlyRouteInputs,
  flattenPages,
  flattenResolvedPages,
  forgetRemovedPages,
  pageDiscoveryPatterns,
  readPageMeta,
  serializeRoutes,
} from "./pages.js";
import { toArray } from "./shared.js";

export async function setupNuxtDoctor(
  options: DoctorConfig & { __perfManifestNonce?: string },
  nuxt: Nuxt,
) {
  const { __perfManifestNonce, ...config } = options;
  const state: SetupState = {
    nuxt,
    host: nuxt,
    evidence: {
      perfManifestNonce: __perfManifestNonce,
      nitroHandlerResolutionIncomplete: false,
      prerenderRoutes: new Set<string>(),
      componentDirs: [],
      importDirs: [],
    },
    resolvedPageSources: new WeakMap(),
    pageMeta: new Map(),
    publishedPageResolution: undefined,
    nuxtRuntimeUrl: import.meta.resolve("nuxt"),
    callHook: nuxt.callHook,
  };
  const { host, evidence } = state;
  host.options.doctor = config;

  // Nuxt removes every hook when it starts closing, so the final manifest write cannot call them.
  host.hook?.("modules:done", () => captureModuleInputs(state));

  host.hook?.("nitro:init", (nitro: NitroInstanceView) => captureNitroInit(state, nitro));

  host.hook?.("imports:context", (context) => {
    evidence.autoImportContext = context;
  });

  host.hook?.("imports:extend", (imports) => {
    evidence.autoImportEntries = Array.isArray(imports) ? imports : [];
  });

  host.hook?.("pages:resolved", (pages) => capturePagesResolved(state, pages));

  host.hook?.("app:templates", (app) => {
    evidence.app = app;
  });

  // Modules registered after this one push their files into the same context.
  host.hook?.("pages:routerOptions", (context) => {
    evidence.routerOptions = context;
  });

  host.hook?.("prerender:routes", (ctx) => {
    for (const route of ctx.routes) evidence.prerenderRoutes.add(route);
  });

  host.hook?.("build:manifest", (manifest) => {
    evidence.buildManifest = {
      hasBuildManifest: true,
      chunks: Object.values(manifest).map((chunk) => ({
        file: chunk.file,
        src: chunk.src,
        isEntry: chunk.isEntry,
        isDynamicEntry: chunk.isDynamicEntry,
      })),
    };
  });

  if (host.callHook) installCallHookWrapper(state);

  host.hook?.("components:dirs", (dirs) => {
    evidence.componentDirs = dirs;
  });

  host.hook?.("builder:generateApp", async () => {
    await writeManifest(nuxt, evidence);
  });

  host.hook?.("prepare:types", async (options?: { references: TSReference[] }) => {
    // Types `defineOptions({ doctor })`, the Component Contract design-system Rules read.
    options?.references.push({ types: "vite-doctor/component-contract" });
    await writeManifest(nuxt, evidence);
  });

  host.hook?.("app:templatesGenerated", (app) => captureGeneratedApp(state, app));

  host.hook?.("close", async () => {
    await writeManifest(nuxt, evidence);
  });
}

async function captureModuleInputs(state: SetupState) {
  const { nuxt, host, evidence } = state;
  evidence.clientOnlyRouteInputs = clientOnlyRouteInputs(host);
  evidence.cssRegistrationInputs = captureCssRegistrationInputs(nuxt.options, nuxt.options.rootDir);
  evidence.moduleSources = await collectModuleSources(host);
  evidence.extensions = await collectExtensionEntries(host);
}

async function captureNitroInit(state: SetupState, nitro: NitroInstanceView) {
  const { nuxt, host, evidence } = state;
  evidence.nitroOptions = nitro.options;
  evidence.nitroMajorVersion =
    nitro.meta?.majorVersion ??
    (nitro.meta?.version ? parse(nitro.meta.version)?.major : undefined);
  evidence.resolveNitroRegistration = createNitroRegistrationResolver(nuxt.options.rootDir);
  if (!evidence.routeRulePageMtimes) capturePageInputs(host, evidence);
  evidence.nitroAutoImports = await captureNitroAutoImports(nitro, nuxt);
  const captureHandlers = () => captureNitroHandlers(state, nitro);
  await captureHandlers();
  // Nitro 3 renamed `rollup:before` to `build:config`, and skips the old name for builders other than Rollup and Vite.
  if ((nitro.meta?.majorVersion ?? 2) >= 3) {
    nitro.hooks.hook("build:config", captureHandlers);
  } else {
    nitro.hooks.hook("rollup:before", async (_nitro, config) => {
      evidence.nitroTaskHandlers = undefined;
      if (
        config &&
        nitro.options.experimental?.tasks &&
        evidence.nitroAutoImports?.nitroAutoImportEnabled
      ) {
        (config.plugins ??= []).push(nitroTaskEvidencePlugin(evidence));
      }
      await captureHandlers();
    });
  }
  nitro.hooks.hook("compiled", async () => {
    if (!nitro.options.dev) {
      evidence.nitroBuildStatic = nitro.options.static === true ? true : undefined;
      evidence.nitroBuildPreset = evidence.nitroBuildStatic ? undefined : nitro.options.preset;
    }
    await captureHandlers();
  });
}

async function captureNitroHandlers(state: SetupState, nitro: NitroInstanceView) {
  const { nuxt, host, evidence } = state;
  const hasConfiguredRoutes = Object.keys(nitro.options.routes ?? {}).length > 0;
  evidence.nitroHandlerResolutionIncomplete = hasConfiguredRoutes;
  const environments = new Set<string | undefined>([
    nitro.options.dev ? "dev" : "prod",
    nitro.options.preset,
    ...(nitro.options.preset === "nitro-prerender" ? ["prerender"] : []),
  ]);
  evidence.serverDispatchCaptured =
    (nitro.meta?.majorVersion ?? 2) < 3 &&
    (!nitro.options.baseURL || nitro.options.baseURL === "/") &&
    !hasConfiguredRoutes &&
    (!nitro.options.dev || !toArray(nitro.options.devHandlers).length);
  const handlerDirectories = new Set<string>();
  evidence.resolvedServerHandlers = [...nitro.scannedHandlers, ...nitro.options.handlers]
    .filter((handler): handler is NitroHandler => {
      if (handler.handler === undefined) return false;
      const environmentsForHandler = [handler.env].flat().filter(Boolean);
      return (
        !environmentsForHandler.length ||
        environmentsForHandler.some((env) => environments.has(env))
      );
    })
    .map((handler) => {
      const path = resolveNitroAlias(handler.handler, nitro.options.alias ?? {});
      const file = evidence.resolveNitroRegistration?.(path);
      if (!file && isAbsolute(path)) evidence.nitroHandlerResolutionIncomplete = true;
      const source = relative(nuxt.options.rootDir, file ?? handler.handler);
      const sourcePath = resolve(nuxt.options.rootDir, source);
      // A virtual module such as `#hello` has no directory: its parent would be the whole project.
      if (file || isAbsolute(handler.handler) || existsSync(sourcePath))
        handlerDirectories.add(resolve(sourcePath, ".."));
      return {
        file: source,
        route: handler.route,
        method: handler.method,
        middleware: handler.middleware,
      };
    });
  evidence.resolvedServerHandlers = expandCachedWildcards(
    evidence.resolvedServerHandlers,
    nitro.options.routeRules ?? {},
  );
  const directories = new Set<string>([
    resolve(nuxt.options.rootDir, host.options.serverDir ?? "server"),
    ...(host.options._layers ? getLayerDirectories(nuxt).map((layer) => layer.server) : []),
    ...toArray(nitro.options.scanDirs).map((directory) => resolve(String(directory))),
    ...handlerDirectories,
  ]);
  evidence.serverHandlerMtimes = Object.fromEntries(
    evidence.resolvedServerHandlers.flatMap((handler) => {
      const file = resolve(nuxt.options.rootDir, handler.file);
      return existsSync(file) ? [[file, statSync(file).mtimeMs]] : [];
    }),
  );
  evidence.serverInventory = Object.fromEntries(
    [...directories].map((directory) => [directory, nuxtServerInventory(directory)]),
  );
  await writeManifest(nuxt, evidence);
}

type ServerHandler = NonNullable<SetupState["evidence"]["resolvedServerHandlers"]>[number];

type HandlerEntry = {
  handler: ServerHandler;
  /** The position of the registered handler this entry sits at or in front of. */
  position: number;
  previous: HandlerEntry | undefined;
};

/**
 * Nitro expands wildcard handlers for cached route rules in its virtual handlers module: each path
 * goes right before the first wildcard that serves it, which can be one added by an earlier rule.
 */
function expandCachedWildcards(
  handlers: ServerHandler[],
  routeRules: NonNullable<NitroInstanceView["options"]["routeRules"]>,
): ServerHandler[] {
  const wildcard = /\/\*\*.*$/;
  const rules = Object.entries(routeRules);
  const cachedBases = new Set(
    rules
      .filter(([route, rule]) => rule.cache && wildcard.test(route))
      .map(([route]) => route.replace(wildcard, "")),
  );
  const exact = new Set<string | undefined>();
  const wildcards = new Map<string, HandlerEntry>();
  let last: HandlerEntry | undefined;
  for (const [position, handler] of handlers.entries()) {
    last = { handler, position, previous: last };
    if (handler.middleware) continue;
    exact.add(handler.route);
    if (!handler.route || !wildcard.test(handler.route)) continue;
    const base = handler.route.replace(wildcard, "");
    if (!wildcards.has(base)) wildcards.set(base, last);
  }
  for (const [path, rule] of rules) {
    if (exact.has(path)) continue;
    let cached = Boolean(rule.cache);
    let match: HandlerEntry | undefined;
    // An added wildcard precedes every shorter one at its position, so the longest base wins a tie.
    for (let end = path.lastIndexOf("/"); end >= 0; end = path.lastIndexOf("/", end - 1)) {
      const base = path.slice(0, end);
      cached ||= cachedBases.has(base);
      const entry = wildcards.get(base);
      if (entry && (!match || entry.position < match.position)) match = entry;
      if (end === 0) break;
    }
    if (!cached || !match) continue;
    const added: HandlerEntry = {
      handler: { ...match.handler, route: path, synthetic: true },
      position: match.position,
      previous: match.previous,
    };
    match.previous = added;
    if (wildcard.test(path)) wildcards.set(path.replace(wildcard, ""), added);
  }
  const expanded: ServerHandler[] = [];
  for (let entry = last; entry; entry = entry.previous) expanded.push(entry.handler);
  return expanded.reverse();
}

async function capturePagesResolved(state: SetupState, pages: NuxtPage[]) {
  const { nuxt, host, evidence, resolvedPageSources } = state;
  evidence.pages = flattenPages(pages).map((page) => ({
    path: page.path,
    file: page.file,
    name: page.name,
    mode: page.mode,
  }));
  capturePageInputs(host, evidence);
  if (!nuxt.options.experimental.scanPageMeta) return;
  const rootDir = nuxt.options.rootDir;
  const inputs = captureRouteDiscoveryInputs(nuxt, evidence.pages);
  const sources = new Map<string, ResolvedPageSource>();
  const scans: Promise<void>[] = [];
  for (const page of evidence.pages) {
    if (typeof page.file !== "string") continue;
    const file = resolve(rootDir, page.file);
    if (sources.has(file)) continue;
    try {
      const source = readFileSync(file, "utf8");
      const entry: ResolvedPageSource = { hash: sha256(source), dynamic: [] };
      sources.set(file, entry);
      scans.push(
        readPageMeta(state.pageMeta, file, nuxt.vfs[file] ?? source).then(({ dynamic }) => {
          entry.dynamic = dynamic;
        }),
      );
    } catch {
      continue;
    }
  }
  await Promise.all(scans);
  resolvedPageSources.set(pages, { sources, inputs });
}

function installCallHookWrapper(state: SetupState) {
  const { nuxt, evidence, resolvedPageSources, nuxtRuntimeUrl } = state;
  Object.defineProperty(nuxt, "callHook", {
    configurable: true,
    enumerable: true,
    get() {
      // Bind at Nuxt's method lookup, before decorators can add frames or await.
      // Public callers (including nested hooks) still receive the current delegate.
      const delegate = state.callHook;
      if (getCallSites(2, { sourceMap: false }).at(1)?.scriptName !== nuxtRuntimeUrl)
        return delegate;
      return async function (this: unknown, name: string, ...args: unknown[]) {
        // Nuxt passes only what it scanned; modules add their own imports to the same list.
        if (name === "imports:extend")
          evidence.scannedImports = normalizeAutoImports(Array.isArray(args[0]) ? args[0] : []);
        const result: unknown = await Reflect.apply(delegate, this, [name, ...args]);
        if (name === "imports:dirs")
          evidence.importDirs = Array.isArray(args[0]) ? [...args[0]] : [];
        if (name === "app:templates") {
          // Nuxt calls this hook with the app it is about to template; the wrapper only sees `unknown[]`.
          const pages = (args.at(0) as NuxtApp | undefined)?.pages;
          const resolution = pages && resolvedPageSources.get(pages);
          if (resolution !== state.publishedPageResolution) {
            evidence.routes =
              pages && resolution
                ? serializeRoutes(nuxt.options.rootDir, pages, resolution.sources)
                : undefined;
            evidence.routeDiscoveryInputs = resolution?.inputs;
            state.publishedPageResolution = resolution;
            await writeManifest(nuxt, evidence);
          }
        }
        return result;
      };
    },
    set(delegate) {
      state.callHook = delegate;
    },
  });
}

async function captureGeneratedApp(state: SetupState, app: NuxtApp) {
  const { nuxt, host, evidence } = state;
  const pagesResolved =
    Array.isArray(app.pages) ||
    nuxt.options.pages === false ||
    (typeof nuxt.options.pages === "object" && nuxt.options.pages.enabled === false);
  evidence.pages = pagesResolved
    ? await flattenResolvedPages(app.pages, nuxt, state.pageMeta)
    : undefined;
  forgetRemovedPages(state.pageMeta, nuxt.options.rootDir, evidence.pages ?? []);
  evidence.resolvedApp = {
    mainComponent: app.mainComponent ?? undefined,
    layouts: Object.fromEntries(
      Object.entries(app.layouts).map(([name, layout]) => [name, layout.file]),
    ),
    pagesResolved,
  };
  const layers = getLayerDirectories(nuxt);
  const root = nuxt.options.rootDir;
  const extensionPattern = `**/*{${nuxt.options.extensions.join(",")}}`;
  const pagePatterns = pageDiscoveryPatterns(nuxt);
  const ignore = {
    roots: layers.map((layer) => relative(root, layer.root)),
    patterns: resolveIgnorePatterns(),
    options: nuxt.options.ignoreOptions,
  };
  const ignoreFiles = layers.map((layer) => join(layer.root, ".nuxtignore"));
  const capture = (
    candidates: (string | undefined)[],
    directories: NuxtAppInventoryInputs["directories"] = [],
  ) => captureAppInventory(root, ignore, ignoreFiles, candidates, directories);
  evidence.resolvedApp.inputs = {
    pages: capture(
      [
        ...(evidence.pages?.map((page) => page.file) ?? []),
        ...entryCandidates(nuxt, layers, "router.options"),
      ],
      layers.map((layer) => ({
        directory: relative(root, layer.appPages),
        patterns: pagePatterns,
      })),
    ),
    layouts: capture(
      Object.values(evidence.resolvedApp.layouts),
      layers.map((layer) => ({
        directory: relative(root, layer.appLayouts),
        patterns: [extensionPattern],
      })),
    ),
    mainComponent: capture([
      app.mainComponent ?? undefined,
      ...entryCandidates(nuxt, layers, "App", "app"),
    ]),
  };
  Object.assign(evidence, await appRegistration(nuxt, evidence.componentDirs));
  const moduleExtensions = `{${nuxt.options.extensions.join(",")}}`;
  evidence.pluginRegistrationInputs = capture(
    [
      ...layers.map((layer) => join(layer.root, ".nuxtrc")),
      ...(host.options._installedModules ?? []).map(({ entryPath }) => entryPath),
    ],
    nuxt.options._layers.map(({ config }) => ({
      directory: relative(
        root,
        resolve(
          config.srcDir,
          (config.rootDir === root ? host.options.dir : config.dir)?.modules || "modules",
        ),
      ),
      patterns: [`*${moduleExtensions}`, `*/index${moduleExtensions}`],
    })),
  );
  await writeManifest(nuxt, evidence);
}

function entryCandidates(
  nuxt: Nuxt,
  layers: ReturnType<typeof getLayerDirectories>,
  ...names: string[]
) {
  return layers.flatMap((layer) =>
    names.flatMap((name) =>
      nuxt.options.extensions.map((extension) => join(layer.app, name + extension)),
    ),
  );
}

function captureAppInventory(
  root: string,
  ignore: NuxtAppInventoryInputs["ignore"],
  ignoreFiles: string[],
  candidates: (string | undefined)[],
  directories: NuxtAppInventoryInputs["directories"],
) {
  const files = [...new Set([...ignoreFiles, ...candidates])]
    .filter((file): file is string => typeof file === "string" && isAbsolute(file))
    .map((file) => relative(root, file));
  const inputs = { directories, files, ignore };
  const signature = nuxtAppInputSignature(root, inputs);
  return signature ? { ...inputs, signature } : undefined;
}
