import { dirname, join, relative, resolve } from "pathe";
import type { RuleFileSystem } from "../primitives.js";
import { isRecord } from "./utils.js";

const SCRIPT_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** Whether a package manifest publishes a source file, does not, or none could be read. */
export type PackageEntryStatus = "entry" | "internal" | "unknown";

/** Source candidates by package directory and target. Paths only, so an edited file cannot stale it. */
export type EntrySourceCandidates = Map<string, readonly string[]>;

export function isPackageEntry(fs: RuleFileSystem, projectRoot: string, file: string): boolean {
  return packageEntryCoverage(fs, projectRoot, file, new Map()).entry === "entry";
}

/**
 * Whether `file` is a source file that its nearest package manifest publishes: a target of
 * `exports`, `main`, `module`, `types` or `bin`, mapped from build output to source.
 */
export function packageEntryCoverage(
  fs: RuleFileSystem,
  projectRoot: string,
  file: string,
  candidates: EntrySourceCandidates,
): { entry: PackageEntryStatus; deepImportsPossible: boolean } {
  let dir = dirname(file);
  const root = resolve(projectRoot);
  while (dir.startsWith(root)) {
    const manifestPath = join(dir, "package.json");
    if (fs.stat(manifestPath)?.isFile()) {
      const manifest = fs.readJson(manifestPath);
      if (!isRecord(manifest)) break;
      return {
        entry: publishes(dir, manifest, file, candidates) ? "entry" : "internal",
        deepImportsPossible:
          typeof manifest.name === "string" &&
          manifest.private !== true &&
          manifest.exports == null,
      };
    }
    if (dir === root) break;
    dir = dirname(dir);
  }
  return { entry: "unknown", deepImportsPossible: false };
}

/**
 * Whether an enclosing package publishes `file`. A build output can identify a possible
 * entry, but cannot prove an unmatched source file is internal.
 */
export function packageEntryStatus(
  fs: RuleFileSystem,
  projectRoot: string,
  file: string,
  candidates: EntrySourceCandidates,
): PackageEntryStatus {
  const root = resolve(projectRoot);
  let internal = false;
  let unknown = false;
  for (let dir = dirname(file); dir === root || dir.startsWith(`${root}/`); dir = dirname(dir)) {
    const manifestPath = join(dir, "package.json");
    if (fs.stat(manifestPath)?.isFile()) {
      const manifest = fs.readJson(manifestPath);
      if (!isRecord(manifest)) unknown = true;
      else {
        const targets = packageEntryTargets(manifest, true);
        if (isRecord(manifest.publishConfig)) {
          targets.push(...packageEntryTargets(manifest.publishConfig, true));
          if (typeof manifest.publishConfig.directory === "string") unknown = true;
        }
        for (const { target, pattern } of targets) {
          if (target === null) continue;
          const decoded = decodeEntryTarget(target);
          if (!decoded) {
            unknown = true;
            continue;
          }
          const sources = entrySourceCandidates(dir, decoded, candidates);
          if (sources.some((source) => matchesEntry(source, file, pattern).matched)) return "entry";
          // The first candidate is the target itself.
          if (!isDirectSourceTarget(fs, dir, sources[0], pattern)) unknown = true;
        }
        internal = true;
      }
    }
    if (dir === root) break;
  }
  return internal && !unknown ? "internal" : "unknown";
}

function decodeEntryTarget(target: string): string | undefined {
  try {
    return decodeURIComponent(target);
  } catch {
    return undefined;
  }
}

function isDirectSourceTarget(fs: RuleFileSystem, dir: string, path: string, pattern: boolean) {
  if (pattern || !path.startsWith(`${dir}/`)) return false;
  const inPackage = path.slice(dir.length + 1);
  return (
    !/^(?:dist|lib|build|out|esm|cjs|es)\//.test(inPackage) &&
    (/\.(?:[cm]?ts|tsx)$/.test(path) || /^src\/.*\.[cm]?jsx?$/.test(inPackage)) &&
    !/\.d\.[cm]?ts$/.test(path) &&
    fs.stat(path)?.isFile() === true
  );
}

function publishes(
  dir: string,
  manifest: Record<string, unknown>,
  file: string,
  candidates: EntrySourceCandidates,
): boolean {
  const entries = packageEntryTargets(manifest, false);
  return entries.some((entry) => {
    if (!entry.target) return false;
    for (const candidate of entrySourceCandidates(dir, entry.target, candidates)) {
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

function entrySourceCandidates(
  dir: string,
  target: string,
  known: EntrySourceCandidates,
): readonly string[] {
  const key = `${dir}\0${target}`;
  let candidates = known.get(key);
  if (!candidates) known.set(key, (candidates = expandEntryTarget(dir, target)));
  return candidates;
}

function expandEntryTarget(dir: string, target: string): string[] {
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
