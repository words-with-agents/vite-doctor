import {
  defineDoctorExtension,
  cacheStatus,
  cleanCache,
  type CacheStatus,
  runDoctor,
  type Diagnostic,
  type DoctorConfig,
  type DoctorExtension,
  type DoctorFramework,
  type DoctorRunOptions,
  type DoctorRunResult,
  type NuxtDoctorManifest,
  type ProjectInfo,
  type RulePack,
} from "./core/index.js";
import {
  collectRulePacks,
  resolveExtensionRegistrations,
  resolveProjectDoctorConfig,
} from "./core/internal/scan-session.js";
import {
  diagnosticsOnly,
  loadInactiveRuleIds,
  resolveBuiltinExtensions,
  ruleSelectors,
} from "./core/internal/scan-rule-config.js";
import {
  activatingWorkspacePackages,
  projectWorkspacePackages,
} from "./core/internal/applicability.js";
import { registerBuiltinFileRules } from "./core/internal/file-rule-shards.js";
import { projectRootPaths } from "./core/internal/root-paths.js";
import { isRecord, readJson } from "./core/internal/utils.js";
import {
  declaredWorkspacePackages,
  nuxtInventoryOwner,
  nuxtOwnerRoot,
  packageFrameworks,
  workspaceFramework,
} from "./core/internal/workspace-packages.js";
import { pathToFileURL } from "node:url";
import { isAbsolute, join } from "pathe";
import { doctorInternalDiagnostics } from "./core/internal-diagnostic-handles.js";
import { viteRulePack } from "./rules.js";
import { MCP_PACKAGES } from "./rule-packs/mcp/packages.js";
import { viteDoctorVersion } from "./version.js";

interface OptionalBuiltinPack {
  extensionName: string;
  packName: string;
  alias: string;
  prefix: string;
  activation: RulePack["activation"];
  load: () => Promise<RulePack>;
}

const PACKAGE_PACK: OptionalBuiltinPack = {
  extensionName: "vite-doctor/builtin-package",
  packName: "vite-doctor/package",
  alias: "package",
  prefix: "package/",
  activation: false,
  load: async () => (await import("./rule-packs/package/index.js")).packageRulePack,
};

const CORE_OPTIONAL_PACKS: readonly OptionalBuiltinPack[] = [
  {
    extensionName: "vite-doctor/builtin-typescript",
    packName: "vite-doctor/typescript",
    alias: "typescript",
    prefix: "typescript/",
    activation: { languages: ["typescript"] },
    load: async () => (await import("./rule-packs/typescript/index.js")).typescriptRulePack,
  },
  {
    extensionName: "vite-doctor/builtin-design-system",
    packName: "vite-doctor/design-system",
    alias: "design-system",
    prefix: "design-system/",
    activation: { packages: ["tailwindcss", "@nuxt/ui"] },
    load: async () => (await import("./rule-packs/design-system/index.js")).default,
  },
  {
    extensionName: "vite-doctor/builtin-pinia",
    packName: "vite-doctor/pinia",
    alias: "pinia",
    prefix: "pinia/",
    activation: { packages: ["pinia", "@pinia/nuxt"] },
    load: async () => (await import("./rule-packs/pinia/index.js")).piniaRulePack,
  },
  {
    extensionName: "vite-doctor/builtin-mcp",
    packName: "vite-doctor/mcp",
    alias: "mcp",
    prefix: "mcp/",
    activation: { packages: MCP_PACKAGES },
    load: async () => (await import("./rule-packs/mcp/index.js")).mcpRulePack,
  },
  {
    extensionName: "vite-doctor/builtin-vitest",
    packName: "vite-doctor/vitest",
    alias: "vitest",
    prefix: "vitest/",
    activation: { packages: ["vitest"] },
    load: async () => (await import("./rule-packs/vitest/index.js")).vitestRulePack,
  },
];

const H3_PACK: OptionalBuiltinPack = {
  extensionName: "vite-doctor/builtin-h3",
  packName: "vite-doctor/h3",
  alias: "h3",
  prefix: "h3/",
  activation: { runtimes: ["h3"] },
  load: async () => (await import("./rule-packs/h3/index.js")).h3RulePack,
};

const FRAMEWORK_PACK_KEYS = new Set([
  "vite",
  "vite-doctor/vite",
  "vue",
  "vite-doctor/vue",
  "nitro",
  "vite-doctor/nitro",
  "nuxt",
  "vite-doctor/nuxt",
  "nuxt-content",
  "vite-doctor/nuxt-content",
  "nuxt-ui",
  "vite-doctor/nuxt-ui",
  "nuxt-scripts",
  "vite-doctor/nuxt-scripts",
  "vueuse",
  "vite-doctor/vueuse",
  "nuxt-image",
  "vite-doctor/nuxt-image",
  "nuxthub",
  "vite-doctor/nuxthub",
  "nuxt-better-auth",
  "vite-doctor/nuxt-better-auth",
  "docus",
  "vite-doctor/docus",
]);

async function loadOptionalExtension(pack: OptionalBuiltinPack): Promise<DoctorExtension> {
  return defineDoctorExtension({ name: pack.extensionName, rulePacks: [await pack.load()] });
}

function finalizeBuiltinExtensions(extensions: DoctorExtension[]): DoctorExtension[] {
  const versioned = extensions.map((extension) => ({
    ...extension,
    version: extension.version ?? viteDoctorVersion,
    rulePacks: extension.rulePacks?.map(withDistributionVersion),
  }));
  registerBuiltinFileRules(versioned);
  return versioned;
}

function optionalPacksNeeded(
  packs: readonly OptionalBuiltinPack[],
  project: ProjectInfo,
  config: DoctorConfig,
  options: DoctorRunOptions,
): Set<OptionalBuiltinPack> {
  const needed = new Set<OptionalBuiltinPack>();
  const byKey = new Map<string, OptionalBuiltinPack>();
  for (const pack of packs) {
    byKey.set(pack.packName, pack);
    byKey.set(pack.alias, pack);
    if (
      activatingWorkspacePackages(
        {
          name: pack.packName,
          version: viteDoctorVersion,
          activation: pack.activation,
          rules: [],
          presets: { recommended: [] },
        },
        project,
      ).length > 0
    ) {
      needed.add(pack);
    }
  }
  const addAll = () => {
    for (const pack of packs) needed.add(pack);
  };
  const inspectExtends = (entries: unknown) => {
    const list = typeof entries === "string" ? [entries] : Array.isArray(entries) ? entries : [];
    for (const entry of list) {
      if (typeof entry !== "string" || entry === "auto" || entry === "strict") continue;
      const slash = entry.lastIndexOf("/");
      const key = slash === -1 ? entry : entry.slice(0, slash);
      const match = byKey.get(key);
      if (match) needed.add(match);
      else if (!FRAMEWORK_PACK_KEYS.has(key)) addAll();
    }
  };
  const inspectRuleMap = (rules: unknown) => {
    if (!isRecord(rules)) return;
    for (const [ruleId, value] of Object.entries(rules)) {
      if (value === "off") continue;
      for (const pack of packs) {
        if (ruleId.startsWith(pack.prefix)) needed.add(pack);
      }
    }
  };
  inspectExtends(options.extends);
  inspectExtends(config.extends);
  inspectRuleMap(config.rules);
  if (Array.isArray(config.overrides)) {
    for (const override of config.overrides) {
      if (!isRecord(override)) continue;
      inspectExtends(override.extends);
      inspectRuleMap(override.rules);
    }
  }
  for (const selector of ruleSelectors(options.rules)) {
    const slash = selector.indexOf("/");
    const head = slash === -1 ? selector : selector.slice(0, slash);
    if (/[*?[\]{}]/.test(head)) {
      addAll();
      break;
    }
    for (const pack of packs) {
      if (selector.startsWith(pack.prefix)) needed.add(pack);
    }
  }
  return needed;
}

export async function resolveRunBuiltinExtensions(
  project: ProjectInfo,
  config: DoctorConfig,
  options: DoctorRunOptions,
  inactivePacks?: Map<DoctorExtension, string>,
): Promise<DoctorExtension[]> {
  const explicitFramework =
    options.framework && options.framework !== "auto" ? options.framework : undefined;
  const frameworks = explicitFramework
    ? new Set<DoctorFramework>([explicitFramework])
    : new Set(projectWorkspacePackages(project).flatMap(packageFrameworks));
  const optional = frameworks.has("nuxt")
    ? [PACKAGE_PACK, ...CORE_OPTIONAL_PACKS]
    : [PACKAGE_PACK, ...CORE_OPTIONAL_PACKS, H3_PACK];
  const needed = optionalPacksNeeded(optional, project, config, options);
  const loadedOptional = new Map(
    await Promise.all(
      [...needed].map(async (pack) => [pack, await loadOptionalExtension(pack)] as const),
    ),
  );
  const extensions: DoctorExtension[] = [];
  const packageExt = loadedOptional.get(PACKAGE_PACK);
  if (packageExt) extensions.push(packageExt);
  extensions.push(
    defineDoctorExtension({ name: "vite-doctor/builtin-vite", rulePacks: [viteRulePack] }),
  );
  for (const pack of CORE_OPTIONAL_PACKS) {
    const ext = loadedOptional.get(pack);
    if (ext) extensions.push(ext);
  }
  if (frameworks.has("nuxt")) {
    const { nuxtDoctorExtensions } = await import("./rule-packs/nuxt/rules/index.js");
    extensions.push(...nuxtDoctorExtensions());
  } else {
    const frameworkLoads: Promise<DoctorExtension>[] = [];
    if (frameworks.has("vue")) {
      frameworkLoads.push(
        import("./rule-packs/vue/rules.js").then(({ vueRulePack }) =>
          defineDoctorExtension({ name: "vite-doctor/builtin-vue", rulePacks: [vueRulePack] }),
        ),
      );
    }
    if (frameworks.has("nitro")) {
      frameworkLoads.push(
        import("./rule-packs/nitro/index.js").then(({ nitroRulePack }) =>
          defineDoctorExtension({ name: "vite-doctor/builtin-nitro", rulePacks: [nitroRulePack] }),
        ),
      );
    }
    extensions.push(...(await Promise.all(frameworkLoads)));
    const h3Ext = loadedOptional.get(H3_PACK);
    if (h3Ext) extensions.push(h3Ext);
  }
  const resolved = finalizeBuiltinExtensions(extensions);
  // Keep inactive identities in the same first-registration-wins order as loaded extensions.
  if (inactivePacks) {
    for (const pack of optional) {
      if (needed.has(pack)) continue;
      const extension = { name: pack.extensionName };
      inactivePacks.set(extension, pack.packName);
      resolved.push(extension);
    }
  }
  return resolved;
}

export async function viteDoctorRulePacks(options: DoctorRunOptions = {}) {
  const registry = await collectRulePacks(
    [
      ...(await viteDoctorExtensions(options)),
      ...(options.extensions ?? []),
      ...(await hostDoctorExtensions(options)),
    ],
    options.config?.extensions,
  );
  return registry.packs;
}

export async function prepareViteDoctorEvidenceSources(options: DoctorRunOptions) {
  const runOptions = await viteDoctorRunOptions(options);
  const extensions = await resolveExtensionRegistrations(
    runOptions.extensions,
    runOptions.config?.extensions ?? [],
  );
  return {
    sources: extensions.flatMap(({ extension }) => extension.sources ?? []),
    runOptions: {
      ...runOptions,
      config: runOptions.config?.extensions
        ? {
            ...runOptions.config,
            extensions: extensions
              .filter(({ fromConfig }) => fromConfig)
              .map(({ extension }) => extension),
          }
        : runOptions.config,
      extensions: extensions
        .filter(({ fromConfig }) => !fromConfig)
        .map(({ extension }) => extension),
    },
  };
}

export async function viteDoctorExtensions(
  options: DoctorRunOptions = {},
): Promise<DoctorExtension[]> {
  const { frameworks } = await requestedFrameworks(options);
  const [packageExt, ...coreOptional] = await Promise.all([
    loadOptionalExtension(PACKAGE_PACK),
    ...CORE_OPTIONAL_PACKS.map(loadOptionalExtension),
  ]);
  const extensions: DoctorExtension[] = [
    packageExt,
    defineDoctorExtension({ name: "vite-doctor/builtin-vite", rulePacks: [viteRulePack] }),
    ...coreOptional,
  ];
  if (frameworks.has("nuxt")) {
    const { nuxtDoctorExtensions } = await import("./rule-packs/nuxt/rules/index.js");
    extensions.push(...nuxtDoctorExtensions());
  } else {
    const extra: Promise<DoctorExtension>[] = [];
    if (frameworks.has("vue")) {
      extra.push(
        import("./rule-packs/vue/rules.js").then(({ vueRulePack }) =>
          defineDoctorExtension({ name: "vite-doctor/builtin-vue", rulePacks: [vueRulePack] }),
        ),
      );
    }
    if (frameworks.has("nitro")) {
      extra.push(
        import("./rule-packs/nitro/index.js").then(({ nitroRulePack }) =>
          defineDoctorExtension({ name: "vite-doctor/builtin-nitro", rulePacks: [nitroRulePack] }),
        ),
      );
    }
    extra.push(loadOptionalExtension(H3_PACK));
    extensions.push(...(await Promise.all(extra)));
  }
  return finalizeBuiltinExtensions(extensions);
}

export async function runViteDoctor(options: DoctorRunOptions) {
  return runPreparedViteDoctor(await viteDoctorRunOptions(options));
}

/** Runs Rules uncached for callers that read only the Diagnostics. */
export async function collectViteDoctorDiagnostics(
  options: Omit<DoctorRunOptions, "cache">,
): Promise<Diagnostic[]> {
  const prepared = {
    ...(await viteDoctorRunOptions({ ...options, cache: false })),
    [diagnosticsOnly]: true,
  };
  return (await runDoctor(prepared)).diagnostics;
}

export async function runPreparedViteDoctor(options: DoctorRunOptions) {
  const result = await runDoctor(options);
  return { ...result, version: viteDoctorVersion };
}

export async function viteDoctorRunOptions(options: DoctorRunOptions) {
  return {
    ...options,
    [loadInactiveRuleIds]: allFrameworkRuleIds,
    [resolveBuiltinExtensions]: resolveRunBuiltinExtensions,
    extensions: [...(options.extensions ?? []), ...(await hostDoctorExtensions(options))],
  };
}

async function allFrameworkRuleIds(): Promise<ReadonlySet<string>> {
  // Substring selectors can match inactive rules without naming their pack.
  const extensions = await viteDoctorExtensions({ framework: "nuxt" });
  return new Set(
    extensions.flatMap(
      ({ rulePacks }) => rulePacks?.flatMap(({ rules }) => rules.map(({ meta }) => meta.id)) ?? [],
    ),
  );
}

export async function hostDoctorExtensions(
  options: DoctorRunOptions = {},
): Promise<DoctorExtension[]> {
  if (!options.hostExtensions || (await requestedFrameworks(options)).framework !== "nuxt") {
    return [];
  }
  const root = options.root ?? process.cwd();
  const packages = await declaredWorkspacePackages(root);
  const owner = nuxtInventoryOwner(packages)?.root ?? ".";
  const nuxtRoots = [
    owner,
    ...packages
      .filter((item) => item.framework === "nuxt" && item.root !== owner)
      .map((item) => item.root),
  ];
  const entries = new Set(
    nuxtRoots.flatMap(
      (packageRoot) =>
        readJson<Pick<NuxtDoctorManifest, "extensions">>(
          join(root, packageRoot, ".nuxt/doctor.manifest.json"),
        )?.extensions ?? [],
    ),
  );
  return Promise.all([...entries].map(loadHostExtensionEntry));
}

async function loadHostExtensionEntry(entry: string): Promise<DoctorExtension> {
  if (!isAbsolute(entry)) {
    throw doctorInternalDiagnostics.DOC0029({
      entry,
      reason: "host inventory must record an absolute module path.",
    });
  }
  let module: { default?: unknown };
  try {
    module = await import(pathToFileURL(entry).href);
  } catch (error) {
    throw doctorInternalDiagnostics.DOC0029({
      entry,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  const extension = module.default;
  if (!isDoctorExtension(extension)) {
    throw doctorInternalDiagnostics.DOC0029({
      entry,
      reason: "the default export is not a Doctor Extension.",
    });
  }
  return extension;
}

function isDoctorExtension(value: unknown): value is DoctorExtension {
  return (
    typeof value === "object" && value !== null && "name" in value && typeof value.name === "string"
  );
}

export async function cleanViteDoctorCache(
  root: string,
  config?: DoctorConfig,
  requestedFramework?: DoctorFramework,
): Promise<void> {
  cleanCache(root, await resolveCacheConfig(root, config, requestedFramework));
}

export async function viteDoctorCacheStatus(
  root: string,
  config?: DoctorConfig,
  requestedFramework?: DoctorFramework,
): Promise<CacheStatus> {
  return cacheStatus(root, await resolveCacheConfig(root, config, requestedFramework));
}

/** The config a Doctor Run resolves, without detecting the rest of the project. */
async function resolveCacheConfig(
  directory: string,
  config?: DoctorConfig,
  requestedFramework?: DoctorFramework,
): Promise<DoctorConfig> {
  const { root } = projectRootPaths(directory);
  const packages = await declaredWorkspacePackages(root);
  const framework = requestedFramework ?? workspaceFramework(packages);
  const ownerRoot = nuxtOwnerRoot(packages, framework, requestedFramework);
  const manifest =
    ownerRoot === undefined
      ? null
      : readJson<NuxtDoctorManifest>(join(root, ownerRoot, ".nuxt/doctor.manifest.json"));
  return resolveProjectDoctorConfig({ framework, nuxt: manifest ?? undefined }, config);
}

export function shouldFailDoctorRun(result: DoctorRunResult, maxWarnings?: number) {
  return (
    result.summary.blocker > 0 ||
    result.summary.error > 0 ||
    (maxWarnings !== undefined && result.summary.warn > maxWarnings)
  );
}

/**
 * An explicit framework selects exactly its Rule Packs. Otherwise every workspace package
 * contributes its framework, and Activation scopes each Rule Pack to the packages that need it.
 */
async function requestedFrameworks(
  options: DoctorRunOptions,
): Promise<{ framework: DoctorFramework; frameworks: Set<DoctorFramework> }> {
  if (options.framework && options.framework !== "auto") {
    return { framework: options.framework, frameworks: new Set([options.framework]) };
  }
  const packages = await declaredWorkspacePackages(options.root ?? process.cwd());
  return {
    framework: workspaceFramework(packages),
    frameworks: new Set(packages.flatMap(packageFrameworks)),
  };
}

function withDistributionVersion<T extends { version: string }>(item: T): T {
  return { ...item, version: viteDoctorVersion };
}
