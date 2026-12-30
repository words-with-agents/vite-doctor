import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { runDoctor, type DoctorRule } from "../../src/core/index.ts";
import { loadProjectTypeScript } from "../../src/core/internal/project-typescript.ts";
import { installProjectTypeScript } from "../project-typescript.ts";
import { maxProps } from "../../src/rule-packs/vue/rules/vue/max-props.ts";
import { noUntypedEnv } from "../../src/rules.ts";
import { fixtureExtension } from "./fixture-extension.ts";

const roots: string[] = [];

function project(files: Record<string, string>, { installTypeScript = true } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "doctor-project-typescript-"));
  roots.push(root);
  if (installTypeScript) installProjectTypeScript(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function run(root: string, framework: "vite" | "vue", rule: DoctorRule, cache = false) {
  return runDoctor({
    root,
    framework,
    cache,
    runtimeTarget: framework === "vue" ? { vue: "3.5.0" } : undefined,
    config:
      framework === "vue"
        ? { rules: { "vue/component/max-props": ["info", { maxProps: 1 }] } }
        : {},
    extensions: [fixtureExtension("fixture", rule)],
  });
}

const ENV_FILES = {
  "package.json": JSON.stringify({ dependencies: { vite: "^8.0.0" } }),
  "tsconfig.json": '{ "include": ["src"] }',
  "src/main.ts": "console.log(import.meta.env.VITE_MISSING)",
};

describe("project TypeScript", () => {
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  test("checks project and parent manifests again after installation", () => {
    const bare = project({}, { installTypeScript: false });
    expect(loadProjectTypeScript(bare)).toBeUndefined();

    installProjectTypeScript(bare);
    expect(loadProjectTypeScript(bare)).toBeDefined();

    const hoisted = project({ "packages/app/package.json": "{}" });
    const installed = loadProjectTypeScript(hoisted);
    expect(installed?.version).toBe(createRequire(import.meta.url)("typescript").version);
    expect(loadProjectTypeScript(join(hoisted, "packages/app"))).toBe(installed);
  });

  test.each(["0.0.1", createRequire(import.meta.url)("typescript").version as string])(
    "a static scan never executes the project's compiler entry for %s",
    async (version) => {
      const root = project(
        {
          ...ENV_FILES,
          "node_modules/typescript/package.json": JSON.stringify({
            name: "typescript",
            version,
            main: "index.js",
          }),
          "node_modules/typescript/index.js":
            'require("node:fs").writeFileSync(__dirname + "/executed", "yes"); throw Error()',
        },
        { installTypeScript: false },
      );
      const result = await run(root, "vite", noUntypedEnv);
      expect(existsSync(join(root, "node_modules/typescript/executed"))).toBe(false);
      if (version === "0.0.1")
        expect(result.project.evidenceGaps?.[0]?.source).toBe("vite-doctor/typescript");
      else expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0011"]);
    },
  );

  test("reports a missing typescript as an evidence gap instead of a clean env check", async () => {
    const withTypeScript = await run(project(ENV_FILES), "vite", noUntypedEnv);
    expect(withTypeScript.diagnostics.map(({ code }) => code)).toEqual(["VITE0011"]);
    expect(withTypeScript.project.evidenceGaps).toBeUndefined();

    const without = await run(
      project(ENV_FILES, { installTypeScript: false }),
      "vite",
      noUntypedEnv,
    );
    expect(without.diagnostics).toEqual([]);
    expect(without.project.evidenceGaps).toEqual([
      expect.objectContaining({ source: "vite-doctor/typescript", files: ["src/main.ts"] }),
    ]);
  });

  test("cached env checks follow compiler availability", async () => {
    const root = project(ENV_FILES);
    const check = () => run(root, "vite", noUntypedEnv, true);
    expect((await check()).diagnostics.map(({ code }) => code)).toEqual(["VITE0011"]);
    writeFileSync(join(root, "node_modules/typescript/package.json"), "{}");
    expect((await check()).diagnostics).toEqual([]);
    installProjectTypeScript(root);
    expect((await check()).diagnostics.map(({ code }) => code)).toEqual(["VITE0011"]);
  });

  test("a workspace package uses the typescript hoisted to its workspace root", async () => {
    const root = project(
      Object.fromEntries(
        Object.entries(ENV_FILES).map(([file, text]) => [`packages/app/${file}`, text]),
      ),
    );
    const result = await run(join(root, "packages/app"), "vite", noUntypedEnv);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0011"]);
    expect(result.project.evidenceGaps).toBeUndefined();
  });

  test("a Vue prop type imported from a package needs the project's typescript", async () => {
    const files = {
      "package.json": JSON.stringify({ dependencies: { vue: "^3.5.0", "prop-types": "1.0.0" } }),
      "node_modules/prop-types/package.json": '{ "name": "prop-types", "types": "index.d.ts" }',
      "node_modules/prop-types/index.d.ts": "export interface Props { a: 1; b: 2 }",
      "Comp.vue":
        '<script setup lang="ts">\nimport type { Props } from "prop-types"\ndefineProps<Props>()\n</script>\n<template><div /></template>',
    };
    const host = createRequire(import.meta.url)(
      "vue/compiler-sfc",
    ) as typeof import("@vue/compiler-sfc");
    const compileHost = () => {
      const filename = join(project(files), "Comp.vue");
      const { descriptor } = host.parse(files["Comp.vue"], { filename });
      expect(host.compileScript(descriptor, { id: filename }).content).toContain("props:");
    };
    await run(project(files), "vue", maxProps);
    compileHost();
    const without = await run(project(files, { installTypeScript: false }), "vue", maxProps);
    expect(without.diagnostics).toEqual([]);
    expect(without.project.evidenceGaps).toEqual([
      expect.objectContaining({ source: "vite-doctor/typescript", files: ["Comp.vue"] }),
    ]);

    compileHost();
    const withTypeScript = await run(project(files), "vue", maxProps);
    expect(withTypeScript.diagnostics.map(({ ruleId }) => ruleId)).toEqual([
      "vue/component/max-props",
    ]);
  });

  test("an imported emit type without props still reports a missing typescript", async () => {
    const root = project(
      {
        "package.json": JSON.stringify({ dependencies: { vue: "^3.5.0" } }),
        "Comp.vue":
          '<script setup lang="ts">\nimport type { Emits } from "emit-types"\ndefineEmits<Emits>()\n</script>\n<template><div /></template>',
      },
      { installTypeScript: false },
    );
    const result = await run(root, "vue", maxProps);
    expect(result.project.evidenceGaps).toEqual([
      expect.objectContaining({ source: "vite-doctor/typescript", files: ["Comp.vue"] }),
    ]);
  });
});
