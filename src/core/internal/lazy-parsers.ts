import { createRequire } from "node:module";
import type TypeScript from "typescript";

// Loading these parsers costs more than a fully cached Doctor Run, so they load on first use.
const require = createRequire(import.meta.url);
let typescript: typeof TypeScript | undefined;
type VueCompilerSfc = typeof import("@vue/compiler-sfc");
let vueCompilerSfc: VueCompilerSfc | undefined;

export function loadTypeScript(): typeof TypeScript {
  return (typescript ??= require("typescript"));
}

// The build bundles compiler-sfc into its own chunk, which exports it as `default`. A run from
// source, such as a test, loads the installed package.
export function loadVueCompilerSfc(): VueCompilerSfc {
  return (vueCompilerSfc ??= import.meta.url.endsWith(".ts")
    ? require("@vue/compiler-sfc")
    : require("./vendor/compiler-sfc.mjs").default);
}
