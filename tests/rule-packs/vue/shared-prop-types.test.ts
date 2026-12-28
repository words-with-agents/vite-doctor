import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type * as CompilerSfc from "@vue/compiler-sfc";
import { loadVueCompilerSfc } from "../../../src/core/internal/lazy-parsers.ts";
import { RuleInputs } from "../../../src/core/internal/rule-inputs.ts";
import { runDoctor } from "../../../src/core/index.ts";
import { maxProps } from "../../../src/rule-packs/vue/rules/vue/max-props.ts";
import { fixtureExtension } from "../../core/fixture-extension.ts";
import { installProjectTypeScript } from "../../project-typescript.ts";

const roots: string[] = [];

function write(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function project(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "doctor-shared-prop-types-"));
  roots.push(root);
  installProjectTypeScript(root);
  write(root, { "package.json": '{ "dependencies": { "vue": "^3.5.0" } }', ...files });
  return root;
}

function component(type: string, source: string, extra = "") {
  return `<script setup lang="ts">\nimport type { ${type} } from "${source}"\ndefineProps<${type}${extra}>()\n</script>\n<template><div /></template>`;
}

/** The prop count reported for each component. */
async function propCounts(root: string, cache = false) {
  const { diagnostics } = await runDoctor({
    root,
    framework: "vue",
    cache,
    runtimeTarget: { vue: "3.5.0" },
    config: { rules: { "vue/component/max-props": ["info", { maxProps: 1 }] } },
    extensions: [fixtureExtension("fixture", maxProps)],
  });
  return Object.fromEntries(
    diagnostics.map(({ file, message }) => [
      relative(root, file ?? ""),
      Number(/declares (\d+) props/.exec(message)?.[1]),
    ]),
  );
}

const FILES: Record<string, string> = {
  "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./one/*"] } } }',
  "types/shared.ts":
    'import type { Base } from "./base"\nexport interface Shared extends Base { a: 1; b: 1 }',
  "types/base.d.ts": "export interface Base { c: 1 }",
  "types/barrel.ts": 'export /* shared */ * from "./nested"\nexport interface Own { a: 1; b: 1 }',
  "types/nested.ts": 'export * from "./star"',
  "types/commented.ts": 'export /* all */ type // of\n* from "./noted"',
  "types/noted.ts": "export interface Noted { a: 1; b: 1 }",
  "types/star.ts": "export interface Star { a: 1; b: 1 }",
  "one/alias.ts": "export interface Alias { a: 1; b: 1 }",
  "two/alias.ts": "export interface Alias { a: 1; b: 1; c: 1 }",
  "one/other.ts": "export interface Other { a: 1; b: 1; c: 1 }",
  "two/other.ts": "export interface Other { a: 1; b: 1; c: 1; d: 1 }",
  "SharedA.vue": component("Shared", "./types/shared"),
  "SharedB.vue": component("Shared", "./types/shared", " & { own: 1 }"),
  "StarA.vue": component("Star", "./types/barrel"),
  "StarB.vue": component("Star", "./types/barrel", " & { own: 1 }"),
  "NotedA.vue": component("Noted", "./types/commented"),
  "NotedB.vue": component("Noted", "./types/commented", " & { own: 1 }"),
  "AliasA.vue": component("Alias", "@/alias"),
  "AliasB.vue": component("Other", "@/other"),
  "MissingA.vue": component("Late", "./types/late"),
  "MissingB.vue": component("Late", "./types/late", " & { own: 1 }"),
};

const COUNTS = {
  "AliasA.vue": 2,
  "AliasB.vue": 3,
  "NotedA.vue": 2,
  "NotedB.vue": 3,
  "SharedA.vue": 3,
  "SharedB.vue": 4,
  "StarA.vue": 2,
  "StarB.vue": 3,
};

describe("prop types shared by components", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  test.each([
    [
      "a type that a shared type extends",
      { "types/base.d.ts": "export interface Base { c: 1; d: 1 }" },
      { "SharedA.vue": 4, "SharedB.vue": 5 },
    ],
    [
      "a new file that shadows a resolved import",
      { "types/base.ts": "export interface Base { c: 1; d: 1; e: 1 }" },
      { "SharedA.vue": 5, "SharedB.vue": 6 },
    ],
    [
      "a type behind two barrels",
      { "types/star.ts": "export interface Star { a: 1; b: 1; c: 1 }" },
      { "StarA.vue": 3, "StarB.vue": 4 },
    ],
    [
      "a type behind a commented barrel",
      { "types/noted.ts": "export interface Noted { a: 1; b: 1; c: 1 }" },
      { "NotedA.vue": 3, "NotedB.vue": 4 },
    ],
    [
      "a tsconfig alias",
      { "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./two/*"] } } }' },
      { "AliasA.vue": 3, "AliasB.vue": 4 },
    ],
    [
      "a new file for a missing import",
      { "types/late.ts": "export interface Late { a: 1; b: 1 }" },
      { "MissingA.vue": 2, "MissingB.vue": 3 },
    ],
    [
      "an import that breaks",
      { "types/shared.ts": 'export type { Shared } from "./gone"' },
      { "SharedA.vue": undefined, "SharedB.vue": undefined },
    ],
  ])("every component follows %s", async (_, edit: Record<string, string>, changed) => {
    const root = project(FILES);
    expect(await propCounts(root, true)).toEqual(COUNTS);
    expect(await propCounts(root, true)).toEqual(COUNTS);
    write(root, edit);
    const expected = Object.fromEntries(
      Object.entries({ ...COUNTS, ...changed }).filter(([, count]) => count !== undefined),
    );
    expect(await propCounts(root, true)).toEqual(expected);
    expect(await propCounts(root)).toEqual(expected);
    for (const file of Object.keys(edit)) {
      if (file in FILES) write(root, { [file]: FILES[file] });
      else rmSync(join(root, file));
    }
    expect(await propCounts(root, true)).toEqual(COUNTS);
    expect(await propCounts(root)).toEqual(COUNTS);
  });

  test("a component whose broken extends Vue ignores does not shorten the type for others", async () => {
    const root = project({
      "types.ts":
        'import type { Gone } from "./gone"\nexport interface Broken extends Gone { a: 1; b: 1 }\nexport interface Whole { nested: Broken["a"]; b: 1 }',
      "A.vue": component("Whole", "./types"),
      "B.vue": component("Broken", "./types"),
    });
    // B's own type is incomplete, so its count stays unknown whichever component compiles first.
    expect(await propCounts(root)).toEqual({ "A.vue": 2 });
  });

  test("the host's Vue compiler and Babel keep their own nodes", () => {
    const host = createRequire(import.meta.url)("@vue/compiler-sfc") as typeof CompilerSfc;
    const nodes = (compiler: Pick<typeof CompilerSfc, "babelParse">): object =>
      Object.getPrototypeOf(compiler.babelParse("").program);
    const doctor = loadVueCompilerSfc();
    expect("_resolvedElements" in nodes(doctor)).toBe(true);
    expect(nodes(doctor)).not.toBe(nodes(host));
    expect("_resolvedElements" in nodes(host)).toBe(false);
    expect("_resolvedReference" in nodes(host)).toBe(false);
  });

  test("a type file is parsed once for all its components", async () => {
    // Vue reads a type file through Doctor each time it is about to parse it.
    const text = vi.spyOn(RuleInputs.prototype, "text");
    const reads = async (components: number) => {
      const files = Array.from({ length: components }, (_, index) => [
        `C${index}.vue`,
        component("Shared", "./types"),
      ]);
      const root = project({
        "types.ts": "export interface Shared { a: 1; b: 1 }",
        ...Object.fromEntries(files),
      });
      expect(Object.keys(await propCounts(root))).toHaveLength(components);
      return text.mock.calls.filter(([path]) => path === join(root, "types.ts")).length;
    };
    const once = await reads(1);
    expect(once).toBeGreaterThan(0);
    expect(await reads(20)).toBe(once);
  });
});
