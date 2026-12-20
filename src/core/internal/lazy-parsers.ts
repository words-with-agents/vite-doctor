import { readFileSync } from "node:fs";
import { createRequire, Module } from "node:module";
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
  if (!vueCompilerSfc) {
    // registerTS and the resolved compiler live in module scope. Keep both out of the host cache.
    const filename = require.resolve("@vue/compiler-sfc");
    const instance = new Module(filename) as Module & { load(path: string): void };
    instance.load(filename);
    vueCompilerSfc = instance.exports as VueCompilerSfc;
  }
  return vueCompilerSfc;
}

// A static scan can read the project's version, but only Doctor's matching compiler is trusted.
export function loadProjectTypeScript(root: string): typeof TypeScript | undefined {
  try {
    const lookup = createRequire(join(resolve(root), "package.json"));
    const manifest = lookup.resolve("typescript/package.json");
    const { name, version } = JSON.parse(readFileSync(manifest, "utf8"));
    if (name === "typescript" && version === loadTypeScript().version) return loadTypeScript();
  } catch {
    // Missing or unreadable metadata leaves type evidence incomplete.
  }
  return undefined;
}
