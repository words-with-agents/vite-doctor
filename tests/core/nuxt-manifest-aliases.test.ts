import { expect, test } from "vite-plus/test";
import { createRule, type ImportGraph } from "../../src/core/index.ts";
import { runProjectFixture } from "../../src/testkit.ts";

test("resolves an import through the longest Nuxt manifest alias that names it", async () => {
  let graph: ImportGraph | undefined;
  const capture = createRule({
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
  const specifiers = [
    "#lib",
    "#lib/a",
    "#lib/deep/a",
    "#lib/deeper/a",
    "#library/a",
    "#lib/empty/a",
    "constructor/a",
    "~/page",
  ];
  const { root } = await runProjectFixture({
    framework: "nuxt",
    dependencies: { nuxt: "4.4.0" },
    files: {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date(Date.now() + 60_000).toISOString(),
        autoRegisteredLayers: [],
        nuxtVersion: "4.4.0",
        rootDir: "/fixture",
        srcDir: "app",
        appDir: "app",
        buildDir: ".nuxt",
        autoImports: [],
        components: [],
        modules: [],
        routeRules: {},
        serverHandlers: [],
        layers: [{ root: ".", srcDir: "app", serverDir: "server", priority: 0 }],
        aliases: { "~": "app", "#lib": "lib", "#lib/deep": "deep", "#lib/empty": "" },
      }),
      "app/main.ts": specifiers.map((specifier) => `import "${specifier}";`).join("\n"),
      "app/page.ts": "export {};",
      "a.ts": "export {};",
      "lib/index.ts": "export {};",
      "lib/a.ts": "export {};",
      "lib/deep/a.ts": "export {};",
      "lib/deeper/a.ts": "export {};",
      "lib/empty/a.ts": "export {};",
      "deep/a.ts": "export {};",
    },
    rules: [capture],
  });
  const local = (path: string | undefined) => path?.slice(root.length + 1);
  expect(
    graph!
      .importsOf(`${root}/app/main.ts`)
      .map((edge) => [edge.specifier, local(edge.to), local(edge.manifestAliasTarget)]),
  ).toEqual([
    ["#lib", "lib/index.ts", "lib/index.ts"],
    ["#lib/a", "lib/a.ts", "lib/a.ts"],
    ["#lib/deep/a", "deep/a.ts", "deep/a.ts"],
    ["#lib/deeper/a", "lib/deeper/a.ts", "lib/deeper/a.ts"],
    ["#library/a", undefined, undefined],
    ["#lib/empty/a", "a.ts", "lib/empty/a.ts"],
    ["constructor/a", undefined, undefined],
    ["~/page", "app/page.ts", "app/page.ts"],
  ]);
});
