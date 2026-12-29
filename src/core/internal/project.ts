import { existsSync } from "node:fs";
import { glob } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "pathe";
import { isInsideOrSame } from "../project-paths.js";
import { projectRootPaths } from "./root-paths.js";
import type {
  AutoImportEntry,
  DoctorFramework,
  NuxtDoctorManifest,
  NuxtProjectInfo,
  ProjectInfo,
  RuntimeTarget,
  WorkspaceNuxtInventory,
  WorkspacePackage,
} from "../primitives.js";
import {
  addConsumerSsrEvidence,
  detectWorkspacePackages,
  nuxtInventoryOwner,
  owningWorkspacePackage,
  runtimeGraphPackage,
  workspaceFramework,
} from "./workspace-packages.js";
import { createNuxtProjectInventory, normalizeNuxtModuleSources } from "./nuxt-inventory.js";
import { detectNuxtModuleDefinitions } from "./nuxt-module-inventory.js";
import { ProjectFileWalk, rememberProjectFileWalk } from "./project-files.js";
import { parseScriptSync } from "./script.js";
import {
  propertyKey,
  staticString,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
  type WrapperSet,
} from "../ast.js";
import { pascalCase } from "./component-facts.js";
import { isRecord, readJson, readFileSyncIfExists } from "./utils.js";
import {
  applyRuntimeTarget,
  isNuxtManifestCurrent,
  resolveNuxtCompatibility,
  resolveRuntimeGraph,
} from "./runtime-graph.js";
import {
  autoRegisteredNuxtLayers,
  type NuxtConfigCache,
  nuxtConfigMayRegisterAutoImport,
  readNuxtConfigBuiltinImports,
  readNuxtConfigExperimentalBoolean,
  readNuxtConfigGranularCachedData,
  readNuxtConfigHydrationSsr,
  readNuxtConfigImportResolver,
  readNuxtConfigLayerSources,
  readNuxtConfigSsr,
} from "./nuxt-config.js";
import { detectProjectSource } from "./project-source.js";

export async function detectProject(
  directory: string,
  requested: "auto" | DoctorFramework = "auto",
  runtimeTarget?: RuntimeTarget,
): Promise<ProjectInfo> {
  const { root } = projectRootPaths(directory);
  const packageJson = readJson<{
    name?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    exports?: unknown;
  }>(join(root, "package.json"));
  const deps: Partial<Record<string, string>> = {
    ...packageJson?.dependencies,
    ...packageJson?.optionalDependencies,
    ...packageJson?.devDependencies,
  };
  const nuxtVersion = deps.nuxt ?? deps["@nuxt/kit"];
  const vueVersion = deps.vue ?? ">=3.5";
  const workspacePackages = await detectWorkspacePackages(root);
  const framework = requested === "auto" ? workspaceFramework(workspacePackages) : requested;
  const detectedOwner = nuxtInventoryOwner(workspacePackages);
  const graphPackage = runtimeGraphPackage(workspacePackages, framework);
  // An explicit Nuxt run with several nested Nuxt apps treats the workspace root as the owner.
  const nuxtOwnerRoot =
    framework !== "nuxt"
      ? undefined
      : (detectedOwner?.root ?? (requested === "nuxt" ? "." : undefined));
  const ssr = framework === "nuxt" || workspacePackages.some((item) => item.serverRender);
  const isMonorepo =
    workspacePackages.length > 1 ||
    existsSync(join(root, "pnpm-workspace.yaml")) ||
    existsSync(join(root, "turbo.json"));
  const owner =
    nuxtOwnerRoot === undefined
      ? undefined
      : await detectNuxtInventory(
          root,
          nuxtOwnerRoot,
          workspacePackages.find((item) => item.root === nuxtOwnerRoot)?.packages ?? deps,
          nuxtVersion,
          runtimeTarget,
        );
  const runtime = owner
    ? { graph: owner.runtimeGraph, compatibility: owner.nuxtCompatibility }
    : applyRuntimeTarget(
        resolveRuntimeGraph(root, framework, join(root, graphPackage?.root ?? ".", "package.json")),
        undefined,
        runtimeTarget,
      );
  const runGraphRoot = owner?.root ?? graphPackage?.root ?? ".";
  const workspaceRuntimeGraphs = Object.fromEntries(
    workspacePackages
      .filter(
        (item) =>
          item.root !== runGraphRoot && !(framework === "nuxt" && item.framework === "nuxt"),
      )
      .map((item) => [
        item.root,
        applyRuntimeTarget(
          resolveRuntimeGraph(root, item.framework, join(root, item.root, "package.json")),
          undefined,
          runtimeTarget,
        ).graph,
      ]),
  );
  const workspaceNuxt =
    framework === "nuxt"
      ? await Promise.all(
          workspacePackages
            .filter((item) => item.framework === "nuxt" && item.root !== nuxtOwnerRoot)
            .map((item) =>
              detectNuxtInventory(root, item.root, item.packages, nuxtVersion, runtimeTarget),
            ),
        )
      : [];
  if (requested !== "auto") workspacePackages[0].framework = requested;
  const nuxtRenders = new Map(
    [...(owner ? [owner] : []), ...workspaceNuxt].map((item) => [item.root, item.nuxt.ssr]),
  );
  addConsumerSsrEvidence(root, workspacePackages, (item) =>
    nuxtRenders.has(item.root)
      ? nuxtRenders.get(item.root) !== false
      : readNuxtConfigSsr(join(root, item.root), new Map()) !== false,
  );
  const tsconfigPath = existsSync(join(root, "tsconfig.json"))
    ? join(root, "tsconfig.json")
    : undefined;
  const walk = new ProjectFileWalk(root);
  const languages = await detectProjectSource(walk, Boolean(tsconfigPath));
  const project: ProjectInfo = {
    root: resolve(root),
    framework,
    ...(requested !== "auto" ? { requestedFramework: requested } : {}),
    ssr: ssr && owner?.nuxt.ssr !== false,
    vueVersion: runtime.graph.packages.vue?.version ?? cleanVersion(vueVersion),
    nuxtVersion: owner?.nuxtVersion,
    isMonorepo,
    packageName: packageJson?.name,
    workspacePackages,
    ...(workspaceNuxt.length ? { workspaceNuxt } : {}),
    ...(Object.keys(workspaceRuntimeGraphs).length ? { workspaceRuntimeGraphs } : {}),
    tsconfigPath,
    languages,
    nuxt: owner?.nuxt,
    nuxtModuleDefinitions: owner?.nuxtModuleDefinitions,
    runtimeGraph: runtime.graph,
    runtimeGraphRoot: runGraphRoot,
    nuxtCompatibility: runtime.compatibility,
    inventory: { packages: deps },
  };
  const unappliedConfigs = workspaceNuxt.filter((item) => item.nuxt.doctorConfig);
  const evidenceGaps: NonNullable<ProjectInfo["evidenceGaps"]> = [
    ...(owner ? missingNuxtManifestGaps(root, owner.root, owner.nuxt, workspacePackages) : []),
    ...unappliedConfigs.map((item) => ({
      source: "vite-doctor/workspace-nuxt",
      message: `Doctor options from the vite-doctor/nuxt module in ${item.root} only apply when Doctor runs from that package. Run Doctor from ${item.root} to apply them.`,
      files: [relative(root, item.nuxt.manifestPath ?? join(root, item.root))],
    })),
  ];
  if (evidenceGaps.length) project.evidenceGaps = evidenceGaps;
  rememberProjectFileWalk(project, walk);
  return project;
}

/** Nuxt Project Inventory and runtime graph of the Nuxt app at workspace package `packageRoot`. */
async function detectNuxtInventory(
  workspaceRoot: string,
  packageRoot: string,
  packageDeps: Record<string, string | undefined>,
  fallbackVersion: string | undefined,
  runtimeTarget: RuntimeTarget | undefined,
): Promise<WorkspaceNuxtInventory & Required<Pick<WorkspaceNuxtInventory, "runtimeGraph">>> {
  const appRoot = join(workspaceRoot, packageRoot);
  const declaredVersion = packageDeps.nuxt ?? packageDeps["@nuxt/kit"];
  const facts = readNuxtRunFacts(appRoot);
  const graph = resolveRuntimeGraph(workspaceRoot, "nuxt", join(appRoot, "package.json"));
  const installedVersion = graph.packages.nuxt?.version;
  const nuxt = await detectNuxt(
    appRoot,
    (facts.manifestCurrent ? facts.manifest?.nuxtVersion : undefined) ??
      installedVersion ??
      facts.manifest?.nuxtVersion ??
      declaredVersion ??
      fallbackVersion ??
      ">=4",
    packageDeps,
    facts,
  );
  const installedNitro = graph.packages.nitro;
  if (nuxt.nitroAutoImports && installedNitro?.state === "resolved")
    nuxt.nitroAutoImports.installedPackageJsonPath = installedNitro.packageJsonPath;
  const targeted = applyRuntimeTarget(
    graph,
    resolveNuxtCompatibility(appRoot, graph, facts.manifest, facts.configs, facts.manifestCurrent),
    runtimeTarget,
    appRoot,
    facts.configs,
  );
  return {
    root: packageRoot,
    nuxt,
    nuxtVersion:
      targeted.graph.packages.nuxt?.version ?? cleanVersion(fallbackVersion ?? nuxt.version),
    nuxtModuleDefinitions: await detectNuxtModuleDefinitions(appRoot, nuxt.appRoots),
    runtimeGraph: targeted.graph,
    nuxtCompatibility: targeted.compatibility,
  };
}

interface NuxtRunFacts {
  manifest: NuxtDoctorManifest | null;
  manifestPath?: string;
  manifestCurrent: boolean;
  configs: NuxtConfigCache;
}

// Created per Doctor Run, so the manifest freshness check (a recursive server directory scan) and
// nuxt.config reads run once without outliving the run.
function readNuxtRunFacts(root: string): NuxtRunFacts {
  const manifestPath = join(root, ".nuxt/doctor.manifest.json");
  const manifest = readJson<NuxtDoctorManifest>(manifestPath);
  const configs: NuxtConfigCache = new Map();
  return {
    manifest,
    manifestPath: manifest || existsSync(manifestPath) ? manifestPath : undefined,
    manifestCurrent: isNuxtManifestCurrent(root, manifest, configs),
    configs,
  };
}

async function detectNuxt(
  root: string,
  version: string,
  deps: Record<string, string | undefined>,
  { manifest, manifestPath, manifestCurrent, configs }: NuxtRunFacts,
): Promise<NuxtProjectInfo> {
  const config = readNuxtConfigText(root);
  const manifestSsr = manifestCurrent ? manifest?.ssr : undefined;
  const configSsr =
    manifestSsr === undefined ? readNuxtConfigHydrationSsr(root, configs) : undefined;
  const builtinImports = manifestPath ? null : readNuxtConfigBuiltinImports(root, configs);
  // The Nuxt module writes AutoImportEntry rows; the manifest type leaves them unknown.
  const autoImportEntries = (manifest?.autoImports ??
    coreAutoImports(builtinImports?.includeWrappers ?? false)) as AutoImportEntry[];
  const detectedAppRoots = await detectNuxtAppRoots(root);
  const appRoots = [
    ...(manifest?.layers ?? []).map((layer) => resolve(root, layer.root)),
    ...detectedAppRoots,
  ];
  const inventory = createNuxtProjectInventory(
    root,
    manifest,
    manifestPath,
    readNuxtImportsDirs(config.primary),
    manifestCurrent,
  );
  const registrations = inventory.componentRegistrationStatus
    ? inventory.resolvedComponents
    : manifest?.resolvedComponents;
  const configImportResolver = readNuxtConfigImportResolver(root, configs);
  const runtimeImportResolver = manifestCurrent && manifest?.autoImportHasResolver === true;
  return {
    version: cleanVersion(version),
    appDir: resolve(root, manifest?.appDir ?? (existsSync(join(root, "app")) ? "app" : ".")),
    resolvedAppDir:
      manifestCurrent && manifest?.appDir ? resolve(root, manifest.appDir) : undefined,
    appRoots: [...new Set(appRoots)].sort(),
    clientOnlyAppRoots: clientOnlyAppRoots(root, detectedAppRoots, manifest?.layers, configs),
    autoImportEnabled: manifest
      ? manifest.autoImportEnabled === true
      : builtinImports?.autoImport !== false,
    autoImportHasResolver: runtimeImportResolver || configImportResolver !== undefined,
    autoImportHasConfiguredResolver: runtimeImportResolver || configImportResolver === "configured",
    autoImportMayOverrideNuxtReady: nuxtConfigMayRegisterAutoImport(root, configs, "onNuxtReady"),
    autoImportsAuthoritative: manifest?.autoImportEnabled !== undefined && manifestCurrent,
    autoImports: new Map(autoImportEntries.map((entry) => [entry.as ?? entry.name, entry])),
    autoImportEntries,
    // Written by the Nuxt module as AutoImportEntry rows, like autoImports.
    runtimeAutoImportEntries: manifest?.runtimeAutoImports as AutoImportEntry[] | undefined,
    runtimeAutoImportHasResolver: manifestCurrent ? manifest?.autoImportHasResolver : undefined,
    nitroAutoImports: manifest
      ? {
          enabled: manifest.nitroAutoImportEnabled !== false,
          authoritative: manifestCurrent && manifest.nitroAutoImports !== undefined,
          // Written by the Nuxt module as AutoImportEntry rows, like autoImports.
          entries: manifest.nitroAutoImports as AutoImportEntry[] | undefined,
          scanDirs: manifest.nitroScanDirs?.map((dir) => resolve(root, dir)),
          plugins: manifest.nitroPlugins?.map((file) => resolve(root, file)),
          taskHandlers: manifest.nitroTaskHandlers?.map((file) => resolve(root, file)),
          virtualPluginMounts: manifest.nitroVirtualPluginMounts,
          aliases: manifest.nitroAliases,
          customResolver: manifest.nitroAutoImportCustomResolver,
          scan: manifest.nitroAutoImportScan,
          transform: manifest.nitroAutoImportTransform,
        }
      : undefined,
    components: nuxtComponents(
      registrations?.filter(({ name, file }) => {
        const path = relative(root, resolve(root, file));
        return (
          name === "ClientOnly" ||
          (!isAbsolute(path) &&
            !path.startsWith("../") &&
            !path.split("/").includes("node_modules"))
        );
      }) ?? (inventory.componentRegistrationStatus ? undefined : manifest?.components),
      manifestCurrent,
    ),
    componentTransformExclude: manifestCurrent
      ? readComponentTransformExclude(manifest?.componentTransformExclude)
      : undefined,
    lazyHydration:
      (manifestCurrent ? manifest?.lazyHydration : undefined) ??
      readNuxtConfigExperimentalBoolean(root, configs, "lazyHydration"),
    compilerComponentResolution:
      (manifestCurrent ? manifest?.compilerComponentResolution : undefined) ??
      readNuxtConfigExperimentalBoolean(root, configs, "compilerComponentResolution"),
    layers: manifest?.layers ?? [{ root, priority: 0 }],
    localLayerAliases: manifest?.localLayerAliases,
    productionBuildCache: manifestCurrent ? manifest?.productionBuildCache : undefined,
    asyncContext:
      (manifestCurrent ? manifest?.asyncContext : undefined) ??
      readNuxtConfigExperimentalBoolean(root, configs, "asyncContext") ??
      undefined,
    granularCachedData:
      manifestCurrent && typeof manifest?.granularCachedData === "boolean"
        ? { enabled: manifest.granularCachedData, source: "manifest" }
        : readNuxtConfigGranularCachedData(root, configs),
    routeRules:
      (manifestCurrent ? manifest?.routeRules : undefined) ?? readRouteRules(config.anyFormat),
    ssr: manifestSsr ?? (configSsr === null ? readNuxtConfigSsr(root, configs) : configSsr),
    ssrDisabled:
      manifestSsr === undefined
        ? configSsr === false && autoRegisteredNuxtLayers(root).length === 0
        : manifestSsr === false,
    hydrationSsr:
      manifestSsr ??
      (configSsr !== null && configSsr !== false && autoRegisteredNuxtLayers(root).length === 0),
    runtimeConfig: manifest?.runtimeConfig,
    serverDirs: await serverDirs(root),
    doctorConfig: manifest?.doctorConfig,
    manifestPath,
    modules: mergeDetectedModules(manifest?.modules ?? [], deps, config.anyFormat),
    installedModules: manifestCurrent ? manifest?.installedModules : undefined,
    moduleSources: normalizeNuxtModuleSources(manifest?.moduleSources ?? []),
    manifest: inventory,
  };
}

function readComponentTransformExclude(
  patterns: NuxtDoctorManifest["componentTransformExclude"],
): RegExp[] | undefined {
  if (!Array.isArray(patterns)) return undefined;
  try {
    return patterns.map(({ source, flags }) => new RegExp(source, flags));
  } catch {
    return undefined;
  }
}

function nuxtComponents(
  components: unknown[] | undefined,
  manifestCurrent: boolean,
): NuxtProjectInfo["components"] {
  const registry: NuxtProjectInfo["components"] = new Map();
  const ambiguous = new Set<string>();
  for (const component of components ?? []) {
    if (!isRecord(component)) continue;
    const { name, file, mode, global } = component;
    if (typeof name !== "string" || typeof file !== "string") continue;
    const key = pascalCase(name);
    const entry = registry.get(key);
    const globallyRegistered = manifestCurrent && global === true;
    if (
      entry &&
      (entry.file !== file || entry.mode !== mode || !!entry.global !== globallyRegistered)
    )
      ambiguous.add(key);
    registry.set(key, {
      name,
      file,
      mode: mode === "client" || mode === "server" || mode === "all" ? mode : undefined,
      ...(globallyRegistered && { global: true }),
    });
  }
  for (const key of ambiguous) registry.delete(key);
  return registry;
}

async function detectNuxtAppRoots(root: string): Promise<string[]> {
  const configs = await globFiles(root, [
    "nuxt.config.{ts,js,mjs,cjs,mts,cts}",
    "*/nuxt.config.{ts,js,mjs,cjs,mts,cts}",
    "*/*/nuxt.config.{ts,js,mjs,cjs,mts,cts}",
  ]);
  if (!configs.length) return [root];
  return [...new Set(configs.map((file) => resolve(file, "..")))].sort();
}

// The module hands nuxt.config `doctor` options and Nuxt's resolved inventory to the CLI only
// through this manifest, so without it a run silently ignores the developer's configuration.
function missingNuxtManifestGaps(
  root: string,
  packageRoot: string,
  nuxt: NuxtProjectInfo,
  workspacePackages: readonly WorkspacePackage[],
): NonNullable<ProjectInfo["evidenceGaps"]> {
  const appRoot = join(root, packageRoot);
  // A nuxt.config inside another workspace package writes its manifest to that package's .nuxt,
  // so it cannot be what this app's missing manifest is about.
  const ownAppRoots = nuxt.appRoots.filter(
    (appDir) =>
      owningWorkspacePackage(workspacePackages, relative(root, appDir)) === packageRoot ||
      isNuxtLayerAppRoot(appRoot, appDir, workspacePackages, root),
  );
  if (nuxt.manifestPath || !registersDoctorModule(appRoot, { ...nuxt, appRoots: ownAppRoots }))
    return [];
  const manifest = relative(root, join(appRoot, ".nuxt/doctor.manifest.json"));
  return [
    {
      source: "vite-doctor/nuxt",
      message: `nuxt.config registers vite-doctor/nuxt, but ${manifest} does not exist, so this Doctor Run ignored the doctor options in nuxt.config and Nuxt's resolved auto-imports, components, and server handlers. Run nuxt prepare first; it does not need a build.`,
      files: [manifest],
    },
  ];
}

function clientOnlyAppRoots(
  root: string,
  appRoots: readonly string[],
  layers: ReadonlyArray<{ root: string }> | undefined,
  configs: NuxtConfigCache,
): string[] {
  const candidates = appRoots.filter(
    (dir) => dir !== root && readNuxtConfigHydrationSsr(dir, configs) === false,
  );
  if (!candidates.length) return [];
  const layerRoots = new Set((layers ?? []).map((layer) => resolve(root, layer.root)));
  const consumers = new Set([root, ...appRoots, ...layerRoots]);
  for (const consumer of consumers) {
    const sources = readNuxtConfigLayerSources(consumer, configs);
    if (!sources) return [];
    for (const source of sources) {
      const path = resolve(consumer, source);
      const layer = /(?:^|\/)nuxt\.config\.[cm]?[jt]s$/.test(path) ? dirname(path) : path;
      layerRoots.add(layer);
      if (isInsideOrSame(layer, root)) consumers.add(layer);
    }
    for (const name of autoRegisteredNuxtLayers(consumer)) {
      const layer = join(consumer, "layers", name);
      layerRoots.add(layer);
      consumers.add(layer);
    }
  }
  return candidates.filter(
    (dir) => !layerRoots.has(dir) && !isInsideOrSame(dir, join(root, "layers")),
  );
}

function isNuxtLayerAppRoot(
  appRoot: string,
  candidateRoot: string,
  workspacePackages: readonly WorkspacePackage[],
  workspaceRoot: string,
): boolean {
  if (candidateRoot === appRoot) return false;
  const config = readNuxtConfigText(appRoot).anyFormat;
  if (!config) return false;
  const extendsValues = readNuxtExtendsValues(config);
  const candidatePackage = owningWorkspacePackage(
    workspacePackages,
    relative(workspaceRoot, candidateRoot),
  );
  const candidate = workspacePackages.find((item) => item.root === candidatePackage);
  return extendsValues.some((value) => {
    const resolved = resolve(appRoot, value);
    return resolved === candidateRoot || value === candidate?.name;
  });
}

export function readNuxtExtendsValues(config: string): string[] {
  const { program } = parseScriptSync("nuxt.config.ts", config, {
    lang: "ts",
    sourceType: "module",
  });
  const values: string[] = [];
  walk(program, (node) => {
    if (node.type !== "Property" || node.kind !== "init" || node.method || node.shorthand) return;
    if (node.key.type !== "Identifier" && node.key.type !== "Literal") return;
    if (propertyKey(node.key, node.computed) !== "extends") return;
    const { value } = node;
    const single = staticString(value);
    if (single !== undefined) values.push(single);
    else if (value.type === "ArrayExpression") {
      for (const element of value.elements) {
        const text = staticString(element);
        if (text !== undefined) values.push(text);
      }
    }
  });
  return values;
}

function registersDoctorModule(appRoot: string, nuxt: NuxtProjectInfo): boolean {
  const roots = new Set([
    appRoot,
    ...nuxt.appRoots,
    ...nuxt.layers.map((layer) => resolve(appRoot, layer.root)),
  ]);
  return [...roots].some((root) =>
    registersDoctorModuleInConfig(readNuxtConfigText(root).anyFormat),
  );
}

/** Wrappers a Nuxt config can put around its object: parentheses, `as`, `<T>` and `satisfies`. */
const CONFIG_WRAPPERS: WrapperSet = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSTypeAssertion",
  "TSSatisfiesExpression",
]);

export function registersDoctorModuleInConfig(config: string | null): boolean {
  if (!config) return false;
  const { program } = parseScriptSync("nuxt.config.ts", config, {
    lang: "ts",
    sourceType: "module",
  });
  type Scope = { parent: Scope | null; bindings: Map<string, Node> };
  const nodeScopes = new WeakMap<Node, Scope>();
  const rootScope: Scope = { parent: null, bindings: new Map() };
  const scopeNodes = new Set<string>(["BlockStatement", "TSModuleBlock", "CatchClause"]);
  walk(program, (node, parent) => {
    const outer = (parent && nodeScopes.get(parent)) || rootScope;
    const current: Scope = scopeNodes.has(node.type)
      ? { parent: outer, bindings: new Map() }
      : outer;
    nodeScopes.set(node, current);
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.init) {
      current.bindings.set(node.id.name, node.init);
    }
  });

  const resolve = (name: string, scope: Scope | null | undefined): Node | undefined => {
    for (let current = scope; current; current = current.parent) {
      const binding = current.bindings.get(name);
      if (binding) return binding;
    }
    return undefined;
  };
  const resolving = new Set<Node>();
  const viaBinding = (
    identifier: NodeOf<"Identifier">,
    scope: Scope | undefined,
    inspect: (value: Node, scope: Scope | undefined) => boolean,
  ): boolean => {
    const binding = resolve(identifier.name, scope);
    if (!binding || resolving.has(binding)) return false;
    resolving.add(binding);
    const found = inspect(binding, nodeScopes.get(binding));
    resolving.delete(binding);
    return found;
  };
  const hasDoctorModule = (value: Node, scope: Scope | undefined): boolean => {
    const text = staticString(value);
    if (text !== undefined) return text === "vite-doctor/nuxt";
    if (value.type === "Identifier") return viaBinding(value, scope, hasDoctorModule);
    if (value.type === "ArrayExpression") {
      return value.elements.some((element) =>
        element?.type === "SpreadElement"
          ? hasDoctorModule(element.argument, scope)
          : element !== null && hasDoctorModule(element, scope),
      );
    }
    return false;
  };
  const inspectConfig = (input: Node, scope: Scope | undefined): boolean => {
    const value = unwrapExpression(input, CONFIG_WRAPPERS);
    if (value.type === "Identifier") return viaBinding(value, scope, inspectConfig);
    if (value.type === "CallExpression") {
      return value.arguments.some((arg) => inspectConfig(arg, scope));
    }
    if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") {
      const { body } = value;
      if (body?.type === "BlockStatement") {
        return body.body.some((statement) =>
          statement.type === "ReturnStatement" && statement.argument
            ? inspectConfig(statement.argument, nodeScopes.get(statement))
            : false,
        );
      }
      return body ? inspectConfig(body, nodeScopes.get(body)) : false;
    }
    if (value.type !== "ObjectExpression") return false;
    return value.properties.some((property) => {
      if (property.type !== "Property" || property.kind !== "init" || property.method) return false;
      if (propertyKey(property.key, property.computed) !== "modules" || property.computed)
        return false;
      return property.shorthand
        ? hasDoctorModule(property.value, nodeScopes.get(property))
        : hasDoctorModule(property.value, scope);
    });
  };
  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") {
      if (inspectConfig(statement.declaration, nodeScopes.get(statement))) return true;
      continue;
    }
    if (statement.type === "TSExportAssignment") {
      if (inspectConfig(statement.expression, nodeScopes.get(statement))) return true;
      continue;
    }
    if (
      statement.type === "ExpressionStatement" &&
      statement.expression.type === "AssignmentExpression" &&
      statement.expression.operator === "=" &&
      statement.expression.left.type === "MemberExpression" &&
      !statement.expression.left.computed &&
      statement.expression.left.object.type === "Identifier" &&
      statement.expression.left.object.name === "module" &&
      statement.expression.left.property.type === "Identifier" &&
      statement.expression.left.property.name === "exports" &&
      inspectConfig(statement.expression.right, nodeScopes.get(statement))
    )
      return true;
  }
  return false;
}

function readNuxtConfigText(root: string): { primary: string | null; anyFormat: string | null } {
  const primary =
    readFileSyncIfExists(join(root, "nuxt.config.ts")) ??
    readFileSyncIfExists(join(root, "nuxt.config.js"));
  return {
    primary,
    anyFormat:
      primary ??
      readFileSyncIfExists(join(root, "nuxt.config.mjs")) ??
      readFileSyncIfExists(join(root, "nuxt.config.mts")) ??
      readFileSyncIfExists(join(root, "nuxt.config.cjs")) ??
      readFileSyncIfExists(join(root, "nuxt.config.cts")),
  };
}

function readRouteRules(config: string | null): Record<string, unknown> {
  if (!config?.includes("routeRules")) return {};
  return { __staticDetection: true };
}

function readNuxtImportsDirs(config: string | null): string[] {
  const importsBlock = config?.match(/\bimports\s*:\s*\{[\s\S]*?\n\s*\}/)?.[0];
  const dirsBlock = importsBlock?.match(/\bdirs\s*:\s*\[([\s\S]*?)\]/)?.[1];
  if (!dirsBlock) return [];
  return [...dirsBlock.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]).filter(Boolean);
}

const SERVER_DIRECTORIES = ["api", "routes", "middleware", "plugins"] as const;

async function serverDirs(root: string): Promise<NuxtProjectInfo["serverDirs"]> {
  const directories: NuxtProjectInfo["serverDirs"] = {
    api: [],
    routes: [],
    middleware: [],
    plugins: [],
  };
  const files = await globFiles(
    root,
    SERVER_DIRECTORIES.flatMap((directory) => [
      `server/${directory}/**/*.{ts,js,mjs,mts,cts,cjs}`,
      `app/server/${directory}/**/*.{ts,js,mjs,mts,cts,cjs}`,
    ]),
  );
  for (const file of files) {
    const path = relative(root, file).replace(/^app\//, "");
    const directory = SERVER_DIRECTORIES.find((name) => path.startsWith(`server/${name}/`));
    if (directory) directories[directory].push(file);
  }
  return directories;
}

async function globFiles(root: string, patterns: string[]): Promise<string[]> {
  const files = new Set<string>();
  for await (const entry of glob(patterns, { cwd: root })) {
    if (typeof entry === "string") files.add(resolve(root, entry));
  }
  return [...files].sort();
}

function coreAutoImports(includeWrappers: boolean): AutoImportEntry[] {
  const composables: AutoImportEntry[] = [
    "useFetch",
    "useLazyFetch",
    "useAsyncData",
    "useLazyAsyncData",
    "useHead",
    "useHeadSafe",
    "useSeoMeta",
    "useServerHead",
    "useServerHeadSafe",
    "useServerSeoMeta",
    "useRoute",
    "useRouter",
    "useRuntimeConfig",
    "useNuxtApp",
    "navigateTo",
    "defineNuxtRouteMiddleware",
    "definePageMeta",
    "useState",
  ].map((name) => ({ name, from: "#imports", kind: "nuxt" as const }));
  composables.push(
    ...["computed", "defineAsyncComponent"].map((name) => ({
      name,
      from: "vue",
      kind: "vue" as const,
    })),
  );
  return includeWrappers
    ? [
        ...composables,
        { name: "defineComponent", from: "vue", kind: "vue" },
        { name: "defineNuxtComponent", from: "#app/composables/component", kind: "nuxt" },
        { name: "defineNuxtPlugin", from: "#app/nuxt", kind: "nuxt" },
      ]
    : composables;
}

function cleanVersion(version: string): string {
  return version.replace(/^[^\d]*/, "") || version;
}

function mergeDetectedModules(
  modules: Array<{ name: string; version?: string; doctorPlugin?: string }>,
  deps: Record<string, string | undefined>,
  config: string | null,
) {
  // A module listed by name in nuxt.config reaches the manifest without its version.
  const detected = new Map(
    modules.map((module) => {
      const range = module.version ? undefined : deps[module.name];
      return [module.name, range ? { ...module, version: cleanVersion(range) } : module];
    }),
  );
  for (const [name, version] of Object.entries(deps)) {
    if (!version) continue;
    if (
      name === "nuxt" ||
      name === "docus" ||
      name === "shadcn-nuxt" ||
      name === "@vueuse/core" ||
      name.startsWith("@nuxt/") ||
      name.startsWith("@nuxtjs/") ||
      name.startsWith("nuxt-")
    ) {
      detected.set(name, detected.get(name) ?? { name, version: cleanVersion(version) });
    }
  }
  if (extendsDocus(config)) detected.set("docus", detected.get("docus") ?? { name: "docus" });
  return [...detected.values()];
}

function extendsDocus(config: string | null): boolean {
  return Boolean(config && /extends\s*:\s*(?:\[[^\]]*["']docus["']|["']docus["'])/.test(config));
}
