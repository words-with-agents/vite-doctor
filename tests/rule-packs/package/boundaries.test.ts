import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "pathe";
import { build } from "vite";
import { expect, test } from "vite-plus/test";
import { hostImportResolvers } from "../../../src/core/internal/host-imports.js";
import { detectProject } from "../../../src/core/internal/project.js";
import { runViteDoctor } from "../../../src/doctor.js";
import { doctor } from "../../../src/plugin.js";
import { withPackage } from "./fixture.js";

const RULE = "package/boundaries";
const layered = {
  areas: { domain: "src/domain/**", ui: ["src/ui/**", "src/views/**"] },
  allow: { ui: ["domain"] },
};

async function check(
  options: unknown,
  files: Record<string, string>,
  framework: "vite" | "nuxt" = "vite",
  manifest?: (root: string) => string,
) {
  return withPackage({}, files, async (root) => {
    if (manifest) {
      mkdirSync(join(root, ".nuxt"), { recursive: true });
      writeFileSync(join(root, ".nuxt/doctor.manifest.json"), manifest(root));
    }
    const result = await runViteDoctor({
      root,
      framework,
      cache: false,
      config: { rules: { [RULE]: options === undefined ? "error" : ["error", options] } },
    });
    return result.diagnostics
      .filter((diagnostic) => diagnostic.ruleId === RULE)
      .map((diagnostic) => ({
        code: diagnostic.code,
        file: relative(root, diagnostic.file),
        line: diagnostic.range?.line,
        confidence: diagnostic.confidence,
        message: diagnostic.message,
      }));
  });
}

const domainImportsUi = {
  "src/domain/cart.ts":
    'import { formatPrice } from "../ui/format";\nexport const total = () => formatPrice(1);\n',
  "src/ui/format.ts": "export const formatPrice = (n: number) => `${n}`;\n",
};

test("stays silent until areas are configured", async () => {
  expect(await check(undefined, domainImportsUi)).toEqual([]);
});

test("reports an import from one area into another that allow does not list, as proven", async () => {
  const diagnostics = await check(layered, {
    ...domainImportsUi,
    "src/views/Cart.ts": 'import { total } from "../domain/cart";\nexport default total;\n',
    "src/domain/price.ts": 'import { total } from "./cart";\nexport default total;\n',
    "src/main.ts": 'import "./ui/format";\nimport "./domain/cart";\n',
  });
  expect(diagnostics).toEqual([
    {
      code: "PKG0016",
      file: "src/domain/cart.ts",
      line: 1,
      confidence: "proven",
      message: `src/domain/cart.ts in area "domain" imports '../ui/format' from src/ui/format.ts in area "ui", and the ${RULE} config does not allow "domain" to import "ui". "domain" may import no other area.`,
    },
  ]);
});

test("reports type-only, dynamic and re-export crossings, and Vue SFC script imports", async () => {
  const diagnostics = await check(
    { areas: { domain: "src/domain/**", ui: "src/ui/**" }, allow: { domain: [] } },
    {
      "src/ui/types.ts": "export type Price = number;\n",
      "src/ui/Badge.vue": "<template><span /></template>\n",
      "src/domain/types.ts": 'import type { Price } from "../ui/types";\nexport type P = Price;\n',
      "src/domain/lazy.ts": 'export const load = () => import("../ui/types");\n',
      "src/domain/index.ts": 'export * from "../ui/types";\n',
      "src/domain/Summary.vue":
        '<script setup lang="ts">\nimport Badge from "../ui/Badge.vue";\n</script>\n<template><Badge /></template>\n',
    },
  );
  expect(diagnostics.map(({ file, line, confidence }) => [file, line, confidence])).toEqual(
    expect.arrayContaining([
      ["src/domain/types.ts", 1, "proven"],
      ["src/domain/lazy.ts", 1, "proven"],
      ["src/domain/index.ts", 1, "proven"],
      ["src/domain/Summary.vue", 2, "proven"],
    ]),
  );
  expect(diagnostics).toHaveLength(4);
  expect(diagnostics.find((item) => item.file === "src/domain/types.ts")?.message).toContain(
    "imports only types of '../ui/types' from src/ui/types.ts",
  );
});

test("reports an area that matches no file", async () => {
  const diagnostics = await check(
    { areas: { domain: "src/domain/**", legacy: "src/legacy/**" }, allow: { legacy: ["domain"] } },
    { "src/domain/cart.ts": "export const total = 1;\n" },
  );
  expect(diagnostics.map(({ code, file, message }) => [code, file, message])).toEqual([
    [
      "PKG0017",
      "",
      `Area "legacy" ("src/legacy/**") matches no file. The ${RULE} config checks nothing for an area without files.`,
    ],
  ]);
});

test("uses the same glob semantics for membership and empty areas", async () => {
  const diagnostics = await check(
    { areas: { domain: "!src/ui/**", ui: "src/ui/**", hidden: "src/private/**" } },
    { ...domainImportsUi, "src/private/.keep": "" },
  );
  expect(diagnostics.map(({ code }) => code)).toEqual(["PKG0016"]);
});

const aliasFiles = {
  "vite.config.ts":
    'export default { resolve: { alias: { "@": new URL("./src/shared", import.meta.url).pathname } } };\n',
  "src/domain/cart.ts": 'import { format } from "@/ui/f";\nexport const total = format(1);\n',
  "src/shared/ui/f.ts": "export const format = (n: number) => String(n);\n",
  "ui/f.ts": "export const format = (n: number) => String(n);\n",
};
const aliasAreas = { domain: "src/domain/**", shared: "src/shared/**", ui: "ui/**" };

test("does not mistake a conventional alias guess for the configured Vite target", async () => {
  expect(await check({ areas: aliasAreas, allow: { domain: ["shared"] } }, aliasFiles)).toEqual([]);
});

test("uses the Vite host's resolved alias instead of a conventional guess", async () => {
  await withPackage({}, aliasFiles, async (root) => {
    const project = await detectProject(root, "vite");
    const vite = {};
    project.runtimeEvidence = { vite };
    project.inventory = { ...project.inventory, vite: { aliases: [{ find: "@" }] } };
    hostImportResolvers.set(vite, async (source) =>
      source === "@/ui/f" ? join(root, "src/shared/ui/f.ts") : undefined,
    );
    const diagnostics = async (allowed: string[]) => {
      const result = await runViteDoctor({
        root,
        project,
        cache: false,
        config: { rules: { [RULE]: ["error", { areas: aliasAreas, allow: { domain: allowed } }] } },
      });
      return result.diagnostics.filter(({ ruleId }) => ruleId === RULE);
    };
    expect(await diagnostics(["shared"])).toEqual([]);
    const denied = await diagnostics(["ui"]);
    expect(denied).toHaveLength(1);
    expect(denied[0]?.message).toContain("from src/shared/ui/f.ts");
  });
});

test.each([
  ['import { format } from "@/ui/f"; console.log(format(1));', true],
  ['import("@/ui/f").then(({ format }) => console.log(format(1)));', true],
  ['import type { Format } from "@/ui/f"; export const format: Format = String;', false],
] as const)("checks Vite build alias evidence for %s", async (entry, runtime) => {
  await withPackage(
    {},
    {
      ...aliasFiles,
      "src/domain/cart.ts": entry,
      "src/shared/ui/f.ts":
        aliasFiles["src/shared/ui/f.ts"] + "export type Format = typeof format;",
    },
    async (root) => {
      const run = (allow: string[]) => {
        return build({
          root,
          configFile: false,
          logLevel: "silent",
          resolve: { alias: { "@": join(root, "src/shared") } },
          plugins: [
            doctor({
              cache: false,
              config: {
                rules: { [RULE]: ["error", { areas: aliasAreas, allow: { domain: allow } }] },
              },
            }),
          ],
          build: { write: false, rollupOptions: { input: join(root, "src/domain/cart.ts") } },
        });
      };
      if (runtime) {
        await expect(run(["ui"])).rejects.toThrow(/PKG0016.*from src\/shared\/ui\/f\.ts/);
        await expect(run(["shared"])).resolves.toBeDefined();
      } else {
        await expect(run([])).resolves.toBeDefined();
      }
    },
  );
});

test.each([
  [{ areas: ["src/**"] }],
  [{ areas: { domain: "" } }],
  [{ areas: { domain: "src/domain/**" }, allow: { ui: [] } }],
  [{ areas: { domain: "src/domain/**" }, allow: { domain: ["ui"] } }],
])("rejects invalid options %j", async (options) => {
  await expect(check(options, {})).rejects.toThrow(/package\/boundaries/);
});

test("distinguishes implicit Nuxt renders, local bindings and explicit component imports", async () => {
  const diagnostics = await check(
    { areas: { pages: "app/pages/**", admin: "app/components/admin/**" } },
    {
      "package.json": JSON.stringify({ type: "module", dependencies: { nuxt: "4.4.6" } }),
      "app/components/admin/Panel.vue": "<template><div /></template>\n",
      "app/pages/index.vue": "<template>\n  <AdminPanel />\n</template>\n",
      "app/pages/local.vue":
        "<script setup>\nconst AdminPanel = () => 'local';\n</script>\n<template><AdminPanel /></template>\n",
      "app/pages/alias.ts": 'export { default } from "@/components/admin/Panel.vue";\n',
      "app/pages/script.ts":
        'import { h } from "vue";\nimport { AdminPanel as Panel } from "#components";\nexport const render = () => h(Panel);\n',
      "app/pages/explicit.vue":
        '<script setup>\nimport { LazyAdminPanel as Panel } from "#components";\n</script>\n<template><Panel /></template>\n',
    },
    "nuxt",
    () =>
      JSON.stringify({
        generatedAt: new Date(Date.now() + 10000).toISOString(),
        aliases: { "@": "app" },
        components: [{ name: "AdminPanel", file: "app/components/admin/Panel.vue", mode: "all" }],
      }),
  );
  expect(
    diagnostics
      .toSorted((left, right) => left.file.localeCompare(right.file))
      .map(({ file, line, confidence }) => [file, line, confidence]),
  ).toEqual([
    ["app/pages/alias.ts", 1, "manifest-backed"],
    ["app/pages/explicit.vue", 2, "manifest-backed"],
    ["app/pages/index.vue", 2, "manifest-backed"],
    ["app/pages/script.ts", 2, "manifest-backed"],
  ]);
}, 60_000);

test("reports a Nuxt auto-import from another area as manifest-backed", async () => {
  const diagnostics = await check(
    { areas: { pages: "app/pages/**", admin: "app/composables/admin/**" } },
    {
      "package.json": JSON.stringify({ type: "module", dependencies: { nuxt: "4.4.6" } }),
      "app/composables/admin/useAdmin.ts": "export const useAdmin = () => 1;\n",
      "app/pages/index.vue":
        '<script setup lang="ts">\nconst admin = useAdmin();\n</script>\n<template>{{ admin }}</template>\n',
    },
    "nuxt",
    (root) => {
      const imports = [
        { name: "useAdmin", from: join(root, "app/composables/admin/useAdmin.ts"), kind: "app" },
      ];
      return JSON.stringify({
        nuxtVersion: "4.4.6",
        rootDir: root,
        srcDir: join(root, "app"),
        appDir: join(root, "app"),
        buildDir: join(root, ".nuxt"),
        generatedAt: new Date(Date.now() + 10000).toISOString(),
        autoImportEnabled: true,
        autoImports: imports,
        runtimeAutoImports: imports,
        components: [],
        layers: [{ root, priority: 0, serverDir: join(root, "server") }],
      });
    },
  );
  expect(diagnostics.map(({ file, line, confidence }) => [file, line, confidence])).toEqual([
    ["app/pages/index.vue", 2, "manifest-backed"],
  ]);
}, 60_000);

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));

test.skipIf(!existsSync(cli))(
  "the boundaries fixture app reports its one undeclared crossing through the built CLI",
  () => {
    const root = fileURLToPath(new URL("../../fixtures/apps/boundaries", import.meta.url));
    const run = spawnSync(process.execPath, [cli, root, "--format", "json", "--no-cache"], {
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0" },
    });
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{
        code: string;
        confidence: string;
        location: { path: string; line: number };
      }>;
    };
    expect(
      report.diagnostics
        .filter((diagnostic) => diagnostic.code === "PKG0016" || diagnostic.code === "PKG0017")
        .map(({ code, location, confidence }) => [code, location.path, location.line, confidence]),
    ).toEqual([["PKG0016", "src/domain/cart.ts", 1, "proven"]]);
  },
  60_000,
);
