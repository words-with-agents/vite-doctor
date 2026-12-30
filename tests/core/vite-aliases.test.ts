import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { glob } from "tinyglobby";
import { relative } from "pathe";
import { expect, test } from "vite-plus/test";
import { createRule, type ImportGraph } from "../../src/core/index.ts";
import { runProjectFixture } from "../../src/testkit.ts";

const app = fileURLToPath(new URL("../fixtures/apps/vite-aliases", import.meta.url));
const dependencies = { vite: "^8.0.0", "@vitejs/plugin-vue": "^6.0.0" };
const enablePaths = "export default { resolve: { tsconfigPaths: true } };";
const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));

async function appFiles(overrides: Record<string, string | undefined> = {}) {
  const files: Record<string, string> = {};
  for (const file of await glob("**/*", { cwd: app, ignore: ["package.json"] }))
    files[file] = readFileSync(`${app}/${file}`, "utf8");
  for (const [file, text] of Object.entries(overrides)) {
    if (text === undefined) delete files[file];
    else files[file] = text;
  }
  return files;
}

async function edges(files: Record<string, string>) {
  let graph: ImportGraph | undefined;
  const rule = createRule({
    meta: {
      id: "test/import-graph",
      title: "Capture the import graph",
      category: "architecture",
      severity: "info",
      execution: "workspace",
      cacheScope: "none",
    },
    create: (ctx) => ({
      async onWorkspaceEnd() {
        graph = await ctx.inventory.importGraph();
      },
    }),
  });
  const { root } = await runProjectFixture({ files, dependencies, rules: [rule] });
  const deadCode = await runProjectFixture({ files, dependencies, run: { analyses: "dead-code" } });
  const unexpected = deadCode.diagnostics.filter((item) =>
    ["DOC0003", "DOC0004"].includes(item.code),
  );
  return graph!.edges
    .filter(
      (edge) => /^(apps|src|tools)\//.test(relative(root, edge.from)) && edge.specifier !== "vue",
    )
    .map(
      (edge) =>
        `${relative(root, edge.from)} ${edge.specifier} -> ${edge.to ? relative(root, edge.to) : "?"}`,
    )
    .sort()
    .concat(
      unexpected.map(
        (item) => `${item.code} ${relative(deadCode.root, item.file)} ${item.message}`,
      ),
    );
}

test("the import graph follows tsconfig paths through references and extends, and Vite resolve.alias", async () => {
  expect(await edges(await appFiles())).toEqual([
    "src/App.vue @/components/PriceTag.vue -> src/components/PriceTag.vue",
    "src/components/PriceTag.vue ~/format -> src/lib/format.ts",
    "src/main.ts @/App.vue -> src/App.vue",
  ]);
});

const splitWorkspace = {
  "pnpm-workspace.yaml": "packages:\n  - apps/*\n",
  "apps/web/package.json": JSON.stringify({ name: "@demo/web" }),
  "apps/web/src/main.ts": 'import "@/cart";',
  "lib/cart.ts": "export {};",
};
const rootAlias = `import { resolve } from 'node:path';
export default { resolve: { alias: { '@': resolve(__dirname, 'lib') } } };`;

test("a package tsconfig does not hide the root Vite alias", async () => {
  expect(
    await edges({
      ...splitWorkspace,
      "vite.config.ts": rootAlias,
      "apps/web/tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
    }),
  ).toEqual(["apps/web/src/main.ts @/cart -> lib/cart.ts"]);
});

test("a package Vite config can enable paths from the root tsconfig", async () => {
  expect(
    await edges({
      ...splitWorkspace,
      "vite.config.ts": "export default {};",
      "apps/web/vite.config.ts": enablePaths,
      "tsconfig.json": JSON.stringify({
        include: ["apps/web/src/**/*"],
        compilerOptions: { paths: { "@/*": ["./lib/*"] } },
      }),
    }),
  ).toEqual(["apps/web/src/main.ts @/cart -> lib/cart.ts"]);
});

test("an exact tsconfig path wins over wildcards, and the longest wildcard prefix wins the rest", async () => {
  expect(
    await edges({
      "vite.config.ts": enablePaths,
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: {
            "@/*": ["./lib/*"],
            "@/shop/*": ["./shop/*"],
            "@/shop/cart": ["./exact/cart.ts"],
          },
        },
      }),
      "src/main.ts": 'import "@/shop/cart"; import "@/shop/price"; import "@/value";',
      "exact/cart.ts": "export {};",
      "shop/cart.ts": "export {};",
      "shop/price.ts": "export {};",
      "lib/value.ts": "export {};",
      "lib/shop/cart.ts": "export {};",
      "lib/shop/price.ts": "export {};",
    }),
  ).toEqual([
    "src/main.ts @/shop/cart -> exact/cart.ts",
    "src/main.ts @/shop/price -> shop/price.ts",
    "src/main.ts @/value -> lib/value.ts",
  ]);
});

test("an unreadable package alias blocks both the root alias and the workspace heuristic", async () => {
  expect(
    await edges({
      ...splitWorkspace,
      "vite.config.ts": rootAlias,
      "apps/web/vite.config.ts":
        "export default () => ({ resolve: { alias: { '@': process.env.APP_DIR } } });",
      "shared/cart.ts": "export {};",
    }),
  ).toEqual(["apps/web/src/main.ts @/cart -> ?"]);
});

test("an alias Doctor cannot read statically leaves its imports unresolved and unreported", async () => {
  const dynamic = `import { defineConfig } from "vite";
export default defineConfig({ resolve: { tsconfigPaths: true, alias: { "~": process.env.LIB_DIR } } });
`;
  expect(await edges(await appFiles({ "vite.config.ts": dynamic }))).toEqual([
    "src/App.vue @/components/PriceTag.vue -> src/components/PriceTag.vue",
    "src/components/PriceTag.vue ~/format -> ?",
    "src/main.ts @/App.vue -> src/App.vue",
  ]);
  const missingBase = JSON.stringify({ extends: "./tsconfig.missing.json" });
  expect(await edges(await appFiles({ "tsconfig.app.json": missingBase }))).toEqual([
    "src/App.vue @/components/PriceTag.vue -> ?",
    "src/components/PriceTag.vue ~/format -> src/lib/format.ts",
    "src/main.ts @/App.vue -> ?",
  ]);
  expect(await edges(await appFiles({ "tsconfig.app.json": undefined }))).toEqual([
    "src/App.vue @/components/PriceTag.vue -> ?",
    "src/components/PriceTag.vue ~/format -> src/lib/format.ts",
    "src/main.ts @/App.vue -> ?",
  ]);
});

test.each(["./src/*", [42]])(
  "malformed path targets %j do not abort the graph",
  async (targets) => {
    expect(
      await edges({
        "vite.config.ts": enablePaths,
        "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": targets } } }),
        "src/main.ts": 'import "@/value";',
        "src/value.ts": "export {};",
      }),
    ).toEqual(["src/main.ts @/value -> ?"]);
  },
);

test.each([true, false])(
  "referenced paths are importer-scoped (app mapping: %s)",
  async (appMapping) => {
    const project = (directory: string, mapped: boolean) =>
      JSON.stringify({
        include: [`${directory}/**/*`],
        compilerOptions: mapped ? { paths: { "@/*": [`./${directory}/*`] } } : {},
      });
    const result = await edges({
      "vite.config.ts": enablePaths,
      "tsconfig.json": JSON.stringify({
        files: [],
        references: [{ path: "./tsconfig.app.json" }, { path: "./tsconfig.node.json" }],
      }),
      "tsconfig.app.json": project("src", appMapping),
      "tsconfig.node.json": project("tools", true),
      "src/main.ts": 'import "@/value";',
      "src/value.ts": "export {};",
      "tools/main.ts": 'import "@/value";',
      "tools/value.ts": "export {};",
    });
    expect(result.slice(0, 2)).toEqual([
      `src/main.ts @/value -> ${appMapping ? "src/value.ts" : "?"}`,
      "tools/main.ts @/value -> tools/value.ts",
    ]);
  },
);

test("tsconfig paths alone do not redirect runtime package imports", async () => {
  expect(
    await edges({
      "vite.config.ts": "export default {};",
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { vite: ["./src/local.ts"] } } }),
      "src/main.ts": 'import "vite";',
      "src/local.ts": "export {};",
    }),
  ).toEqual(["src/main.ts vite -> ?"]);
});

test("paired trailing slashes preserve the first alias and its target is not a dependency", async () => {
  expect(
    await edges({
      "vite.config.ts": `import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
export default { resolve: { alias: [
  { find: '@app/', replacement: fileURLToPath(new URL('./src/new/', import.meta.url)) },
  { find: '@app', replacement: resolve(__dirname, 'src/old') },
] } };`,
      "src/main.ts": 'import "@app/value";',
      "src/new/value.ts": "export {};",
      "src/old/value.ts": "export {};",
    }),
  ).toEqual(["src/main.ts @app/value -> src/new/value.ts"]);
});

test("only aliases into the named workspace package count as dependency usage", async () => {
  const { diagnostics } = await runProjectFixture({
    dependencies: {
      vite: dependencies.vite,
      "@demo/ui": "workspace:*",
      "@demo/other": "workspace:*",
    },
    files: {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "vite.config.ts": `import { resolve } from 'node:path';
export default { resolve: { alias: {
  '@demo/ui': resolve(__dirname, 'packages/ui/src/index.ts'),
  '@demo/other': resolve(__dirname, 'src/value.ts'),
  '@app': resolve(__dirname, 'src'),
} } };`,
      "src/main.ts": 'import "@demo/ui"; import "@demo/other"; import "@app/value";',
      "src/value.ts": "export {};",
      "packages/ui/package.json": JSON.stringify({ name: "@demo/ui" }),
      "packages/ui/src/index.ts": "export {};",
      "packages/other/package.json": JSON.stringify({ name: "@demo/other" }),
    },
    run: { analyses: "dead-code" },
  });
  expect(
    diagnostics
      .filter(({ code }) => code === "DOC0003" || code === "DOC0005")
      .map(({ code, message }) => `${code} ${message}`),
  ).toEqual([
    'DOC0005 Dependency "@demo/other" is declared but was not imported by scanned source files.',
  ]);
});

test.skipIf(!existsSync(cli))(
  "vite-aliases: dead-code reports only the orphan, not the aliased imports or their targets",
  () => {
    const run = spawnSync(
      process.execPath,
      [cli, app, "--format", "json", "--no-cache", "--analyses", "dead-code"],
      { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
    );
    if (run.error) throw run.error;
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{ code: string; message: string; location: { path: string } }>;
    };
    expect(
      report.diagnostics
        .filter((item) => item.code.startsWith("DOC"))
        .map((item) => `${item.code} ${item.location.path} ${item.message}`),
    ).toEqual([
      "DOC0007 src/unused/orphan.ts File is not reachable from known package, framework, or manifest roots.",
      'DOC0006 src/unused/orphan.ts Export "orphan" is not referenced by known imports or framework roots.',
    ]);
  },
  60_000,
);

test("the first matching alias in config order wins over a longer or exact one", async () => {
  const result = await edges({
    "vite.config.ts": `import { resolve } from 'node:path';
export default { resolve: { alias: [
  { find: '@lib/deep', replacement: resolve(__dirname, 'src/deep') },
  { find: '@lib', replacement: resolve(__dirname, 'src/lib') },
  { find: '@lib/late', replacement: resolve(__dirname, 'src/late') },
  { find: '@lib', replacement: resolve(__dirname, 'src/late') },
  { find: /^#/, replacement: resolve(__dirname, 'src/late') },
  { find: '@after', replacement: resolve(__dirname, 'src/late') },
] } };`,
    "src/main.ts":
      'import "@lib/deep/value"; import "@lib/late/value"; import "@library/value"; import "@after/value";',
    "src/deep/value.ts": "export {};",
    "src/lib/late/value.ts": "export {};",
    "src/late/value.ts": "export {};",
  });
  expect(result.slice(0, 4)).toEqual([
    "src/main.ts @after/value -> ?",
    "src/main.ts @lib/deep/value -> src/deep/value.ts",
    "src/main.ts @lib/late/value -> src/lib/late/value.ts",
    "src/main.ts @library/value -> ?",
  ]);
});
