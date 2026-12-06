import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { glob } from "tinyglobby";
import { relative } from "pathe";
import { expect, test } from "vite-plus/test";
import { createRule, type ImportGraph } from "../../src/core/index.ts";
import { runProjectFixture } from "../../src/testkit.ts";

const app = fileURLToPath(new URL("../fixtures/apps/vite-aliases", import.meta.url));
const dependencies = { vite: "^7.0.0" };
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
  const unresolved = deadCode.diagnostics.filter((item) => item.code === "DOC0004");
  return graph!.edges
    .filter((edge) => relative(root, edge.from).startsWith("src/") && edge.specifier !== "vue")
    .map(
      (edge) =>
        `${relative(root, edge.from)} ${edge.specifier} -> ${edge.to ? relative(root, edge.to) : "?"}`,
    )
    .sort()
    .concat(
      unresolved.map((item) => `DOC0004 ${relative(deadCode.root, item.file)} ${item.message}`),
    );
}

test("the import graph follows tsconfig paths through references and extends, and Vite resolve.alias", async () => {
  expect(await edges(await appFiles())).toEqual([
    "src/App.vue @/components/PriceTag.vue -> src/components/PriceTag.vue",
    "src/components/PriceTag.vue ~/format -> src/lib/format.ts",
    "src/main.ts @/App.vue -> src/App.vue",
  ]);
});

test("an alias Doctor cannot read statically leaves its imports unresolved and unreported", async () => {
  const dynamic = `import { defineConfig } from "vite";
export default defineConfig({ resolve: { alias: { "~": process.env.LIB_DIR } } });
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
