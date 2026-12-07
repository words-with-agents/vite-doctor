import { join, relative, resolve } from "pathe";
import { literalValueOf } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import { readExportedNuxtOption } from "../../../../core/internal/nuxt-config.js";
import { workspaceViewRoot } from "../../../../core/internal/workspace-nuxt.js";

const defaultTemplatePath = /^components\/(?:OgImage|OgImageTemplate|OgImageCommunity|og-image)\//;
const rendererTemplateSuffix = /\.(?:satori|browser|takumi)\.vue$/;

export async function isServerOnlyOgImageTemplate(ctx: RuleContext): Promise<boolean> {
  if (!hasOgImageTemplateRegistration(ctx, ctx.file.path)) return false;
  const graph = await ctx.inventory.importGraph();
  return !graph
    .importersOf(ctx.file.path)
    .some((edge) => !edge.typeOnly && edge.clientReachable !== false);
}

export function hasOgImageTemplateRegistration(ctx: RuleContext, file: string): boolean {
  const nuxt = ctx.project.nuxt;
  if (!nuxt) return false;
  if (nuxt.ssrDisabled || nuxt.manifest?.componentIslands === false) return false;

  const root = join(ctx.project.root, workspaceViewRoot(ctx.project) ?? ".");
  const registration = defaultTemplateRegistration(ctx, root);
  if (registration === "disabled") return false;
  const inPrimaryApp = defaultTemplatePath.test(relative(nuxt.appDir, file));
  const components = nuxt.manifest?.resolvedComponents;
  if (components) {
    if (
      !inPrimaryApp &&
      !nuxt.layers.some(
        ({ root: layerRoot, srcDir }) =>
          srcDir !== undefined &&
          defaultTemplatePath.test(relative(resolve(root, layerRoot, srcDir), file)),
      )
    )
      return false;
    const registrations = components.filter((entry) => resolve(root, entry.file) === file);
    return (
      registrations.length > 0 &&
      registrations.every(
        ({ name, mode }) =>
          mode === "server" &&
          !components.some((entry) => entry.name === name && entry.mode === "client"),
      )
    );
  }
  return (
    inPrimaryApp &&
    (registration === "all" ||
      (registration === "renderer-only" && rendererTemplateSuffix.test(file)))
  );
}

type DefaultRegistration = "all" | "renderer-only" | "disabled" | false;

function defaultTemplateRegistration(ctx: RuleContext, root: string): DefaultRegistration {
  const key = `nuxt:og-image-registration:${root}`;
  const cached = ctx.cache.get<DefaultRegistration>(key);
  if (cached !== undefined) return cached;
  const registered = readDefaultRegistration(ctx, root);
  ctx.cache.set(key, registered);
  return registered;
}

function readDefaultRegistration(ctx: RuleContext, root: string): DefaultRegistration {
  for (const extension of ["ts", "mts", "js", "mjs", "cjs", "cts"]) {
    const file = join(root, `nuxt.config.${extension}`);
    const text = ctx.fs.readText(file);
    if (text === undefined) continue;
    const read = (option: string, nested?: string) =>
      readExportedNuxtOption(file, text, option, nested);
    const modules = read("modules");
    const ogImage = read("ogImage");
    const enabled = read("ogImage", "enabled");
    const islands = read("experimental", "componentIslands");
    const ssr = read("ssr");
    if (literalValueOf(ogImage) === false || literalValueOf(enabled) === false) return "disabled";
    const active =
      modules?.type === "ArrayExpression" &&
      modules.elements.some(
        (entry: { type?: string; value?: unknown } | null) =>
          entry?.type === "Literal" &&
          (entry.value === "nuxt-og-image" || entry.value === "@nuxtjs/seo"),
      ) &&
      (ogImage === undefined || ogImage?.type === "ObjectExpression") &&
      (enabled === undefined || literalValueOf(enabled) === true) &&
      read("ogImage", "componentDirs") === undefined &&
      (ssr === undefined || literalValueOf(ssr) === true);
    if (!active) return false;
    const islandsValue = literalValueOf(islands);
    if (islandsValue === false) return "renderer-only";
    return islands === undefined || islandsValue === true || islandsValue === "auto"
      ? "all"
      : false;
  }
  return false;
}
