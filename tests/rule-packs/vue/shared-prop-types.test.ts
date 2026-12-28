import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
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

const FILES = {
  "tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./one/*"] } } }',
  "types/shared.ts":
    'import type { Base } from "./base"\nexport interface Shared extends Base { a: 1; b: 1 }',
  "types/base.d.ts": "export interface Base { c: 1 }",
  "types/barrel.ts": 'export /* shared */ * from "./nested"\nexport interface Own { a: 1; b: 1 }',
  "types/nested.ts": 'export * from "./star"',
  "types/star.ts": "export interface Star { a: 1; b: 1 }",
  "one/alias.ts": "export interface Alias { a: 1; b: 1 }",
  "two/alias.ts": "export interface Alias { a: 1; b: 1; c: 1 }",
  "one/other.ts": "export interface Other { a: 1; b: 1; c: 1 }",
  "two/other.ts": "export interface Other { a: 1; b: 1; c: 1; d: 1 }",
  "SharedA.vue": component("Shared", "./types/shared"),
  "SharedB.vue": component("Shared", "./types/shared", " & { own: 1 }"),
  "StarA.vue": component("Star", "./types/barrel"),
  "StarB.vue": component("Star", "./types/barrel", " & { own: 1 }"),
  "AliasA.vue": component("Alias", "@/alias"),
  "AliasB.vue": component("Other", "@/other"),
  "MissingA.vue": component("Late", "./types/late"),
  "MissingB.vue": component("Late", "./types/late", " & { own: 1 }"),
};

const COUNTS = {
  "AliasA.vue": 2,
  "AliasB.vue": 3,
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

  test("a type file is parsed once for all its components", async () => {
    const components = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`C${index}.vue`, component("Shared", "./types")]),
    );
    const text = "export interface Shared { a: 1; b: 1 }";
    const root = project({ "types.ts": text, ...components });
    const compiler = createRequire(import.meta.url).resolve("@vue/compiler-sfc");
    const parser = createRequire(compiler)("@babel/parser") as {
      parse(source: string): unknown;
    };
    const parse = vi.spyOn(parser, "parse");
    expect(Object.keys(await propCounts(root))).toHaveLength(20);
    expect(parse.mock.calls.filter(([source]) => source === text)).toHaveLength(1);
  });
});
