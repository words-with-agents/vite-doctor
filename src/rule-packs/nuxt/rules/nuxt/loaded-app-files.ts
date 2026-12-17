import { resolve } from "pathe";
import type { RuleContext } from "../../../../core/index.js";
import { toPosixPath } from "../../../../core/project-paths.js";
import { sameSource } from "./browser-global-callers/sources.js";
import {
  classifyNuxtPath,
  isExplicitlyScannedByNuxt,
  NUXT_APP_DIRS,
  nuxtSourcePath,
} from "./file-classification.js";

/**
 * Whether Nuxt can load this app file. Nuxt loads the files in its conventional directories and
 * the ones its config and modules register; any other file under the app directory, such as a
 * script another tool bundles on its own, is app code only when a loaded file imports it.
 */
export async function isLoadedByNuxtApp(ctx: RuleContext): Promise<boolean> {
  const file = toPosixPath(resolve(ctx.project.root, ctx.file.path));
  if (!isStandaloneCandidate(ctx, file)) return true;
  const graph = await ctx.inventory.importGraph();
  if (graph.restrictedSourceSelection) return true;
  const pending = new Set([file]);
  for (const path of pending) {
    for (const edge of graph.importersOf(path)) {
      if (edge.typeOnly || edge.autoImportBundle === "nitro") continue;
      const importer = toPosixPath(edge.from);
      if (
        classifyNuxtPath(ctx, importer) === "runtime-app" &&
        !isStandaloneCandidate(ctx, importer)
      )
        return true;
      pending.add(importer);
    }
  }
  return false;
}

// Without a current manifest Doctor cannot list what modules register, and a module can register
// any file that exports something, so only a script without exports is known to be unregistered.
function isStandaloneCandidate(ctx: RuleContext, file: string): boolean {
  if (classifyNuxtPath(ctx, file) !== "runtime-app") return false;
  const path = nuxtSourcePath(ctx, file)?.replace(/^app\//, "");
  if (!path) return false;
  const [directory, ...rest] = path.split("/");
  if (
    rest.length
      ? NUXT_APP_DIRS.has(directory)
      : /^(?:(?:app|error)\.vue|router\.options\.[cm]?[jt]s)$/.test(path)
  )
    return false;
  const nuxt = ctx.project.nuxt;
  if (!nuxt?.autoImportsAuthoritative) {
    const text = ctx.fs.readText(file);
    return text !== undefined && !file.endsWith(".vue") && !/\bexport\b/.test(text);
  }
  return (
    !isExplicitlyScannedByNuxt(ctx, "imports", file) &&
    !registeredAppFiles(ctx).has(file) &&
    !(nuxt.runtimeAutoImportEntries ?? [...nuxt.autoImports.values()]).some((entry) =>
      sameSource(ctx, entry.from, file),
    )
  );
}

function registeredAppFiles(ctx: RuleContext): ReadonlySet<string> {
  const key = "nuxt:registered-app-files";
  const cached = ctx.cache.get<ReadonlySet<string>>(key);
  if (cached) return cached;
  const nuxt = ctx.project.nuxt;
  const manifest = nuxt?.manifest;
  const files = new Set(
    [
      ...(manifest?.pluginFiles ?? []),
      ...(manifest?.resolvedPlugins ?? []).map((plugin) => plugin.file),
      ...(manifest?.resolvedMiddleware ?? []),
      ...(manifest?.serverAppEntryFiles ?? []),
      ...(manifest?.routerOptionsFiles ?? []),
      ...(manifest?.pages ?? []).map((page) => page.file),
      ...Object.values(manifest?.resolvedApp?.layouts ?? {}),
      manifest?.resolvedApp?.mainComponent,
      ...[...(nuxt?.components.values() ?? [])].map((component) => component.file),
    ].flatMap((path) => (path ? toPosixPath(resolve(ctx.project.root, path)) : [])),
  );
  ctx.cache.set(key, files);
  return files;
}
