import { createRequire, Module } from "node:module";
import { readFileSync, statSync } from "node:fs";
import { compileFunction } from "node:vm";
import { dirname, join } from "node:path";
import type TypeScript from "typescript";
import { sha256 } from "./utils.js";

declare const __DOCTOR_TYPESCRIPT_SHA256__: string;
declare const __DOCTOR_TYPESCRIPT_SIZE__: number;

// Loading these parsers costs more than a fully cached Doctor Run, so they load on first use.
const require = createRequire(import.meta.url);
let typescript: typeof TypeScript | undefined;
type VueCompilerSfc = typeof import("@vue/compiler-sfc");
let vueCompilerSfc: VueCompilerSfc | undefined;

let verified: { file: string; ctimeMs: number } | undefined;

export function loadTypeScript(manifest: string): typeof TypeScript | undefined {
  if (import.meta.url.endsWith(".ts")) return require("typescript");
  const file = join(dirname(manifest), "lib/typescript.js");
  const stats = statSync(file);
  if (!stats.isFile() || stats.size !== __DOCTOR_TYPESCRIPT_SIZE__) return undefined;
  const { ctimeMs } = stats;
  if (verified?.file === file && verified.ctimeMs === ctimeMs) return typescript;

  // Compile the exact string we checked. Reopening the path with require would let a project
  // swap the file after verification or resolve its own dependencies.
  const source = readFileSync(file, "utf8");
  if (sha256(source) !== __DOCTOR_TYPESCRIPT_SHA256__) return undefined;
  if (!typescript) {
    const compiler = { exports: {} };
    const initialize = compileFunction(source, ["module", "require", "__filename"]);
    initialize(compiler, (name: string) => process.getBuiltinModule(name), import.meta.filename);
    typescript = compiler.exports as typeof TypeScript;
  }
  verified = { file, ctimeMs };
  return typescript;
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
