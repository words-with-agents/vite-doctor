import { dirname, join, relative, resolve } from "pathe";
import type { RuleFileSystem } from "../primitives.js";
import { isRecord } from "./utils.js";

const SCRIPT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** Whether a package manifest publishes a source file, does not, or none could be read. */
export type PackageEntryStatus = "entry" | "internal" | "unknown";

export function isPackageEntry(fs: RuleFileSystem, projectRoot: string, file: string): boolean {
  return entryStatus(fs, projectRoot, file, false) === "entry";
}

/**
 * Whether `file` is a source file that its nearest package manifest publishes: a target of
 * `exports`, `main`, `module`, `types` or `bin`, mapped from build output to source.
 */
export function packageEntryStatus(
  fs: RuleFileSystem,
  projectRoot: string,
  file: string,
): PackageEntryStatus {
  return entryStatus(fs, projectRoot, file, true);
}

function entryStatus(
  fs: RuleFileSystem,
  projectRoot: string,
  file: string,
  forCallerCoverage: boolean,
): PackageEntryStatus {
  let dir = dirname(file);
  const root = resolve(projectRoot);
  while (dir === root || dir.startsWith(`${root}/`)) {
    const manifestPath = join(dir, "package.json");
    if (fs.stat(manifestPath)?.isFile()) {
      const manifest = fs.readJson(manifestPath);
      if (!isRecord(manifest)) return "unknown";
      if (publishes(dir, manifest, file, forCallerCoverage)) return "entry";
      if (
        forCallerCoverage &&
        typeof manifest.name === "string" &&
        manifest.private !== true &&
        manifest.exports == null
      )
        return "unknown";
      return "internal";
    }
    if (dir === root) break;
    dir = dirname(dir);
  }
  return "unknown";
}

function publishes(
  dir: string,
  manifest: Record<string, unknown>,
  file: string,
  forCallerCoverage: boolean,
): boolean {
  const entries = packageEntryTargets(manifest, forCallerCoverage);
  return entries.some((entry) => {
    if (!entry.target) return false;
    for (const candidate of entrySourceCandidates(dir, entry.target)) {
      const match = matchesEntry(candidate, file, entry.pattern);
      if (!match.matched) continue;
      if (entry.key) {
        const concreteKey = entry.key.replaceAll("*", match.subpath);
        const selected = entries
          .flatMap((item) => (item.key && matchesSubpath(item.key, concreteKey) ? [item.key] : []))
          .sort(compareExportKeys)
          .at(0);
        if (selected !== entry.key) continue;
      }
      return true;
    }
    return false;
  });
}

function packageEntryTargets(
  manifest: Record<string, unknown>,
  forCallerCoverage: boolean,
): Array<{ key: string | null; target: string | null; pattern: boolean }> {
  const targets: Array<{ key: string | null; target: string | null; pattern: boolean }> = [];
  const collect = (value: unknown, key: string | null, pattern: boolean) => {
    if (typeof value === "string" || value === null)
      targets.push({ key, target: typeof value === "string" ? value : null, pattern });
    else if (Array.isArray(value)) {
      for (const item of value) {
        const before = targets.length;
        collect(item, key, pattern);
        if (!forCallerCoverage && targets.slice(before).some((entry) => entry.target !== null))
          break;
      }
    } else if (value && typeof value === "object") {
      for (const [condition, target] of Object.entries(value)) {
        collect(target, key, pattern);
        if (!forCallerCoverage && condition === "default") break;
      }
    }
  };
  const exports = manifest.exports;
  if (exports != null) {
    if (
      typeof exports === "object" &&
      !Array.isArray(exports) &&
      Object.keys(exports).some((key) => key.startsWith("."))
    ) {
      for (const [key, target] of Object.entries(exports)) {
        const before = targets.length;
        collect(target, key, key.split("*").length === 2);
        if (targets.length === before)
          targets.push({ key, target: null, pattern: key.split("*").length === 2 });
      }
    } else collect(exports, ".", false);
  }
  // Tools that predate `exports`, and a package without it, still resolve these.
  for (const field of ["main", "module", "types", "typings"]) collect(manifest[field], null, false);
  const { bin } = manifest;
  for (const target of isRecord(bin) ? Object.values(bin) : [bin]) collect(target, null, false);
  return targets;
}

function matchesEntry(
  candidate: string,
  file: string,
  pattern: boolean,
): { matched: boolean; subpath: string } {
  if (!pattern || !candidate.includes("*")) return { matched: candidate === file, subpath: "" };
  const parts = candidate.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const [first, ...rest] = parts;
  const expression = first + "(?<subpath>.+)" + rest.join("\\k<subpath>");
  const match = new RegExp(`^${expression}$`).exec(file);
  return { matched: Boolean(match), subpath: match?.groups?.subpath ?? "" };
}

function compareExportKeys(a: string, b: string): number {
  const aStar = a.indexOf("*");
  const bStar = b.indexOf("*");
  if (aStar === -1) return bStar === -1 ? 0 : -1;
  if (bStar === -1) return 1;
  return bStar - aStar || b.length - a.length;
}

function matchesSubpath(pattern: string, subpath: string): boolean {
  const expression = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${expression}$`).test(subpath);
}

function entrySourceCandidates(dir: string, target: string): string[] {
  const path = resolve(dir, target);
  const stem = path.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "");
  const sourceStem = resolve(
    dir,
    relative(dir, stem).replace(/^(?:dist|lib|build|out|esm|cjs|es)(?=\/)/, "src"),
  );
  return [
    path,
    ...[stem, sourceStem].flatMap((base) => SCRIPT_EXTENSIONS.map((ext) => base + ext)),
  ];
}
