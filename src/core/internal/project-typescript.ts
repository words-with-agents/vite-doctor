import { relative, resolve } from "pathe";
import type { ProjectInfo } from "../project-info.js";
import { loadProjectTypeScript, loadVueCompilerSfc } from "./lazy-parsers.js";

const TYPESCRIPT_GAP_SOURCE = "vite-doctor/typescript";

/** Record that `path`, absolute or relative to the project root, needed the project's `typescript`, which the project does not install. */
export function recordMissingTypeScript(project: ProjectInfo, path: string): void {
  const file = relative(project.root, resolve(project.root, path));
  const gaps = project.evidenceGaps ?? [];
  const known = gaps.find((gap) => gap.source === TYPESCRIPT_GAP_SOURCE);
  if (known) {
    if (!known.files.includes(file)) known.files.push(file);
    return;
  }
  project.evidenceGaps = [
    ...gaps,
    {
      source: TYPESCRIPT_GAP_SOURCE,
      message:
        "Doctor could not find typescript in the analyzed project, so it could not read tsconfig or resolve imported types. Install typescript in the project.",
      files: [file],
    },
  ];
}

/**
 * Let Vue's compiler resolve imported types with the project's `typescript`. Vue keeps the first
 * module it loads for the whole process. Returns `false` when the project has none.
 */
export function registerProjectTypeScript(root: string): boolean {
  const typescript = loadProjectTypeScript(root);
  if (typescript) loadVueCompilerSfc().registerTS(() => typescript);
  return typescript !== undefined;
}
