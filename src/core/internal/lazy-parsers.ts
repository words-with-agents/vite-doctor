import { createRequire } from "node:module";
import { join, resolve } from "pathe";
import type TypeScript from "typescript";

// Loading these parsers costs more than a fully cached Doctor Run, so they load on first use.
const require = createRequire(import.meta.url);
let typescript: typeof TypeScript | undefined;
type VueCompilerSfc = typeof import("@vue/compiler-sfc");
let vueCompilerSfc: VueCompilerSfc | undefined;

export function loadTypeScript(): typeof TypeScript {
  return (typescript ??= require("typescript"));
}

export function loadVueCompilerSfc(): VueCompilerSfc {
  return (vueCompilerSfc ??= require("@vue/compiler-sfc"));
}

const projectTypeScript = new Map<string, typeof TypeScript | null>();

/**
 * The `typescript` the analyzed project installed, found the way Node resolves it from `root`, so
 * a workspace package reaches the root's `node_modules`. `undefined` when the project has none:
 * Doctor's own copy would hide that, so callers report the missing evidence instead.
 */
export function loadProjectTypeScript(root: string): typeof TypeScript | undefined {
  const key = resolve(root);
  let loaded = projectTypeScript.get(key);
  if (loaded === undefined) {
    try {
      loaded = createRequire(join(key, "package.json"))("typescript") as typeof TypeScript;
    } catch {
      loaded = null;
    }
    projectTypeScript.set(key, loaded);
  }
  return loaded ?? undefined;
}
