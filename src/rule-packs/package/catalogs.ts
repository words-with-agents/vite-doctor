import { isMap, isScalar } from "yaml";
import type { RuleContext, SourceRange } from "../../core/primitives.js";
import { catalogName, inRunScope, packageWorkspace } from "./manifests.js";

export function* catalogDependencies(ctx: RuleContext) {
  const workspace = packageWorkspace(ctx);
  if (!workspace.pnpm) return;
  for (const item of workspace.packages) {
    if (!inRunScope(item)) continue;
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ] as const) {
      for (const [name, specifier] of Object.entries(item.manifest[field] ?? {})) {
        yield { item, field, name, specifier, catalog: catalogName(specifier) };
      }
    }
  }
}

export function catalogOverride(selector: string, specifier: unknown) {
  if (typeof specifier !== "string") return;
  const catalog = catalogName(specifier);
  if (!catalog) return;
  // A selector may include a parent and a version range, e.g. parent>@org/d@>=2.
  const dependency = selector.split(/(?<!@)>(?=[@a-zA-Z_])/).at(-1)!;
  const at = dependency.indexOf("@", 1);
  return { catalog, name: at < 0 ? dependency : dependency.slice(0, at), specifier };
}

export function catalogEvidence(file: string, range: SourceRange, summary: string) {
  return {
    file,
    range,
    confidence: "manifest-backed" as const,
    evidence: [{ kind: "manifest" as const, file, range, summary }],
  };
}

export function* catalogEntries(ctx: RuleContext) {
  const { root, pnpm, catalogs } = packageWorkspace(ctx);
  if (!pnpm || root !== ctx.project.root) return;
  const { file, text, document } = pnpm;
  const nested = document.getIn(["catalog", "entries"], true);
  const defaultEntries = isMap(nested) ? nested : document.get("catalog", true);
  for (const catalog of catalogs.keys()) {
    const entries =
      catalog === "default" && document.has("catalog")
        ? defaultEntries
        : document.getIn(["catalogs", catalog], true);
    if (!isMap(entries)) continue;
    for (const { key, value } of entries.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        !isScalar(value) ||
        !value.range ||
        typeof value.value !== "string"
      )
        continue;
      const range = ctx.helpers.rangeFromOffsets(file, text, key.range[0], value.range[1]);
      yield { catalog, name: String(key.value), version: value.value, file, range };
    }
  }
}
