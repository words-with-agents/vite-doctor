import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ProjectInfo } from "../project-info.js";

const LOCKFILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
]);
const BUILD_CONFIG = /^(vite|nuxt|nitro|rollup|webpack)\.config\.[cm]?[jt]s$/;
export const NESTED_PROJECT_GAP_SOURCE = "vite-doctor/nested-project";

export function isNestedProjectMarker(name: string): boolean {
  return LOCKFILES.has(name) || BUILD_CONFIG.test(name);
}

export function nestedProjectMatcher(root: string, project: ProjectInfo) {
  const declared = new Set(project.workspacePackages?.map(({ root }) => root));
  const owners = new Map<string, string | undefined>([["", undefined]]);

  function owner(directory: string): string | undefined {
    if (owners.has(directory)) return owners.get(directory);
    const path = directory.split(sep).join("/");
    const boundary = declared.has(path)
      ? undefined
      : hasProjectMarkers(join(root, directory))
        ? path
        : owner(parent(directory));
    owners.set(directory, boundary);
    return boundary;
  }

  return (file: string): string | undefined => {
    const path = relative(root, file);
    if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) return undefined;
    return owner(parent(path));
  };
}

function parent(path: string): string {
  const slash = path.lastIndexOf(sep);
  return slash === -1 ? "" : path.slice(0, slash);
}

function hasProjectMarkers(directory: string): boolean {
  try {
    return (
      statSync(join(directory, "package.json"), { throwIfNoEntry: false })?.isFile() === true &&
      readdirSync(directory, { withFileTypes: true }).some(
        (entry) =>
          isNestedProjectMarker(entry.name) &&
          (entry.isFile() ||
            (entry.isSymbolicLink() &&
              statSync(join(directory, entry.name), { throwIfNoEntry: false })?.isFile())),
      )
    );
  } catch {
    return false;
  }
}

export function clearNestedProjectGaps(project: ProjectInfo): void {
  delete project.nestedProjects;
  if (!project.evidenceGaps?.some((gap) => gap.source === NESTED_PROJECT_GAP_SOURCE)) return;
  const otherGaps = project.evidenceGaps.filter((gap) => gap.source !== NESTED_PROJECT_GAP_SOURCE);
  if (otherGaps.length) project.evidenceGaps = otherGaps;
  else delete project.evidenceGaps;
}

export function addNestedProjectGaps(project: ProjectInfo, skipped: Set<string>): void {
  if (!skipped.size) return;
  const nestedProjects = [...new Set([...(project.nestedProjects ?? []), ...skipped])].sort();
  clearNestedProjectGaps(project);
  project.nestedProjects = nestedProjects;
  project.evidenceGaps = [
    ...(project.evidenceGaps ?? []),
    ...nestedProjects.map((path) => ({
      source: NESTED_PROJECT_GAP_SOURCE,
      message: `This Doctor Run skipped files owned by ${path}, which has its own package.json and is not a declared workspace package. Run Doctor from ${path} to scan it with its own Rule Packs.`,
      files: [`${path}/package.json`],
    })),
  ];
}
