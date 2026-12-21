import { createRequire, Module } from "node:module";
import type TypeScript from "typescript";

// Loading these parsers costs more than a fully cached Doctor Run, so they load on first use.
const require = createRequire(import.meta.url);
let typescript: typeof TypeScript | undefined;
type VueCompilerSfc = typeof import("@vue/compiler-sfc");
let vueCompilerSfc: VueCompilerSfc | undefined;

export function loadTypeScript(): typeof TypeScript {
  return (typescript ??= import.meta.url.endsWith(".ts")
    ? require("typescript")
    : require("./vendor/typescript.mjs").default);
}

// The build bundles compiler-sfc into its own chunk, which exports it as `default`. A run from
// source, such as a test, loads the installed package.
export function loadVueCompilerSfc(): VueCompilerSfc {
  if (!import.meta.url.endsWith(".ts")) {
    return (vueCompilerSfc ??= require("./vendor/compiler-sfc.mjs").default);
  }
  if (!vueCompilerSfc) {
    // registerTS and the resolved compiler live in module scope. Keep both out of the host cache.
    const filename = require.resolve("@vue/compiler-sfc");
    const instance = new Module(filename) as Module & { load(path: string): void };
    instance.load(filename);
    vueCompilerSfc = instance.exports as VueCompilerSfc;
  }
  return vueCompilerSfc;
}
