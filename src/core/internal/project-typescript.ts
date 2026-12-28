import tsManifest from "typescript/package.json" with { type: "json" };
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "pathe";
import type { ProjectInfo } from "../project-info.js";
import type { RuleFileSystem } from "../primitives.js";
import { verifyTypeScript } from "./lazy-parsers.js";

const TYPESCRIPT_GAP_SOURCE = "vite-doctor/typescript";

// A static scan can read the project's version, but only Doctor's matching compiler is trusted.
function resolveCompiler(root: string, loaders: Map<string, ReturnType<typeof verifyTypeScript>>) {
  try {
    const lookup = createRequire(join(resolve(root), "package.json"));
    const manifest = lookup.resolve("typescript/package.json");
    const { name, version } = JSON.parse(readFileSync(manifest, "utf8"));
    if (name === "typescript" && version === tsManifest.version) {
      if (!loaders.has(manifest)) loaders.set(manifest, verifyTypeScript(manifest));
      return loaders.get(manifest);
    }
  } catch {
    // Missing or unreadable metadata leaves type evidence incomplete.
  }
  return undefined;
}

// Resolve per directory, but verify a hoisted compiler only once per Doctor Run.
// Cache hits need the verification result without initializing TypeScript.
export class ProjectCompilers {
  private readonly loaders = new Map<string, ReturnType<typeof verifyTypeScript>>();
  private readonly roots = new Map<string, ReturnType<typeof verifyTypeScript>>();

  resolve(root: string) {
    if (!this.roots.has(root)) this.roots.set(root, resolveCompiler(root, this.loaders));
    return this.roots.get(root);
  }
}

const frames = new WeakMap<RuleFileSystem, { compilers: ProjectCompilers; log: string[] }>();

export function bindProjectCompilers(
  fs: RuleFileSystem,
  compilers: ProjectCompilers,
  log: string[],
) {
  frames.set(fs, { compilers, log });
}

/** The compilers and Rule input log behind a Rule's `ctx.fs`. */
export function projectFrame(fs: RuleFileSystem) {
  return frames.get(fs);
}

export function loadProjectTypeScript(root: string, fs?: RuleFileSystem) {
  const frame = fs && frames.get(fs);
  frame?.log.push(`c:${root}`);
  return (frame?.compilers ?? new ProjectCompilers()).resolve(root)?.();
}

/** Record that `path`, absolute or relative to the project root, needed the project's `typescript`, which was unavailable. */
export function recordMissingTypeScript(project: ProjectInfo, path: string): void {
  const file = relative(project.root, resolve(project.root, path));
  const gaps = project.evidenceGaps ?? [];
  const known = gaps.find((gap) => gap.source === TYPESCRIPT_GAP_SOURCE);
  if (known?.files.includes(file)) return;
  // A new array, never a push: the cache replays a Rule result only when its run left the project as it was.
  project.evidenceGaps = [
    ...gaps.filter((gap) => gap !== known),
    {
      source: TYPESCRIPT_GAP_SOURCE,
      message:
        "Doctor could not verify a project TypeScript installation matching Doctor’s compiler, so it could not read tsconfig or resolve imported types.",
      files: [...(known?.files ?? []), file],
    },
  ];
}

export type ProjectTS = ReturnType<typeof loadProjectTypeScript>;
