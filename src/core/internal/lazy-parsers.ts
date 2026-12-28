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

export function verifyTypeScript(manifest: string): (() => typeof TypeScript) | undefined {
  if (import.meta.url.endsWith(".ts")) return () => require("typescript");
  const file = join(dirname(manifest), "lib/typescript.js");
  const stats = statSync(file);
  if (!stats.isFile() || stats.size !== __DOCTOR_TYPESCRIPT_SIZE__) return undefined;

  // Compile the exact string we checked. Reopening the path with require would let a project
  // swap the file after verification or resolve its own dependencies.
  const source = readFileSync(file, "utf8");
  if (sha256(source) !== __DOCTOR_TYPESCRIPT_SHA256__) return undefined;
  return () => {
    if (typescript) return typescript;
    const compiler = { exports: {} };
    const initialize = compileFunction(source, ["module", "require", "__filename"]);
    initialize(compiler, (name: string) => process.getBuiltinModule(name), import.meta.filename);
    typescript = compiler.exports as typeof TypeScript;
    return typescript;
  };
}

// The build bundles compiler-sfc into its own chunk, which exports it as `default`. A run from
// source, such as a test, loads the installed package.
export function loadVueCompilerSfc(): VueCompilerSfc {
  if (!import.meta.url.endsWith(".ts")) {
    return (vueCompilerSfc ??= withoutTypeMemo(require("./vendor/compiler-sfc.mjs").default));
  }
  if (!vueCompilerSfc) {
    // registerTS and the resolved compiler live in module scope, and `withoutTypeMemo` changes the
    // parser's nodes. Keep them all out of the host cache, as the bundled chunk does.
    const filename = require.resolve("@vue/compiler-sfc");
    const parser = loadPrivately(createRequire(filename).resolve("@babel/parser"));
    vueCompilerSfc = withoutTypeMemo(loadPrivately(filename, new Map([["@babel/parser", parser]])));
  }
  return vueCompilerSfc;
}

/** Loads a CommonJS file outside the module cache, so nothing else in the process shares it. */
function loadPrivately(filename: string, dependencies = new Map<string, unknown>()) {
  // SAFETY: `load` is public on every Module at runtime; only Node's types leave it out.
  const instance = new Module(filename) as Module & { load(path: string): void };
  const requireShared = createRequire(filename);
  instance.require = Object.assign(
    (id: string) => dependencies.get(id) ?? requireShared(id),
    requireShared,
  );
  instance.load(filename);
  return instance.exports;
}

/**
 * Vue stores each resolved type on its syntax node. When it ignores an `extends` it cannot resolve,
 * the stored type lacks those members, and every other component that shares the file would read it.
 * Only Doctor's private parser makes these nodes.
 */
function withoutTypeMemo(compiler: VueCompilerSfc): VueCompilerSfc {
  const nodePrototype: object = Object.getPrototypeOf(compiler.babelParse("").program);
  for (const memo of ["_resolvedElements", "_resolvedReference"]) {
    Object.defineProperty(nodePrototype, memo, { get() {}, set() {}, configurable: true });
  }
  return compiler;
}
