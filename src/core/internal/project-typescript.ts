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

type Compiler = ReturnType<typeof loadVueCompilerSfc>;
type ProjectTS = ReturnType<typeof loadProjectTypeScript>;

// Vue caches the first module returned by registerTS. Forward its reads to the
// current synchronous compilation, including when that project lacks TypeScript.
let active: { ts: ProjectTS; missing?: () => void } | undefined;
const facade = new Proxy({} as NonNullable<ProjectTS>, {
  get(_, key) {
    if (!active?.ts) {
      active?.missing?.();
      throw new Error("Project TypeScript is unavailable");
    }
    return Reflect.get(active.ts, key);
  },
});

export function compileProjectScript(
  root: string,
  descriptor: Parameters<Compiler["compileScript"]>[0],
  options: Parameters<Compiler["compileScript"]>[1],
  missing?: () => void,
) {
  const compiler = loadVueCompilerSfc();
  compiler.registerTS(() => facade);
  const previous = active;
  active = { ts: loadProjectTypeScript(root), missing };
  try {
    return compiler.compileScript(descriptor, options);
  } finally {
    active = previous;
  }
}
