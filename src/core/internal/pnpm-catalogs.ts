import { join } from "pathe";
import { catalogName, catalogSpecifier, readCatalogs, type Catalogs } from "pnpm-catalog/analysis";
import { parse } from "yaml";
import type { RuleContext } from "../primitives.js";

export function resolveCatalog(ctx: RuleContext, name: string, declaration: string) {
  const catalog = catalogName(declaration);
  if (!catalog) return declaration;
  const file = join(ctx.project.root, "pnpm-workspace.yaml");
  const key = `pnpm:catalogs:${file}`;
  let catalogs = ctx.cache.get<Catalogs>(key);
  if (!catalogs) {
    const text = ctx.fs.readText(file);
    let config: unknown;
    try {
      if (text !== undefined) config = parse(text);
    } catch {
      // A malformed workspace cannot prove which runtime version the package supports.
    }
    catalogs = readCatalogs(config);
    ctx.cache.set(key, catalogs);
  }
  return catalogSpecifier(catalogs, catalog, name);
}
