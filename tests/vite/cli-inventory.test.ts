import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildNuxt, loadNuxt } from "nuxt/kit";
import { join } from "pathe";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import nuxtDoctorModule from "../../src/rule-packs/nuxt/module.ts";

const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../fixtures/apps/inventory", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "vite-doctor-inventory-"));
// nuxt prepare and a Doctor Run over a Nuxt app with a layer.
const timeout = 120_000;

beforeAll(async () => {
  if (!existsSync(cli)) throw new Error("Build Doctor first: these tests run dist/cli.mjs.");
  cpSync(fixture, root, { recursive: true });
  symlinkSync(
    fileURLToPath(new URL("../../node_modules", import.meta.url)),
    join(root, "node_modules"),
    "junction",
  );
  const cwd = process.cwd();
  process.chdir(root);
  try {
    const nuxt = await loadNuxt({
      cwd: root,
      overrides: { _prepare: true, modules: [nuxtDoctorModule], telemetry: false },
    });
    try {
      await buildNuxt(nuxt);
    } finally {
      await nuxt.close();
    }
  } finally {
    process.chdir(cwd);
  }
}, timeout);
afterAll(() => rmSync(root, { recursive: true, force: true }));

function inventory(...args: string[]) {
  const run = spawnSync(process.execPath, [cli, "inventory", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, VITE_DOCTOR_SERVER: "0", NO_COLOR: "1" },
  });
  if (run.error) throw run.error;
  return run;
}

test(
  "summarizes a Nuxt app with its layers, entrances, helpers, and declarations",
  () => {
    const run = inventory("--format", "json");
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const report = JSON.parse(run.stdout);
    expect(Object.keys(report)).toEqual(["schema", "version", "root", "gaps", "project"]);
    expect(report.schema).toBe("vite-doctor.inventory/v1");
    const { project } = report;
    expect(project.framework).toBe("nuxt");
    expect(project.rulePacks).toEqual(
      expect.arrayContaining(["vite-doctor/nuxt", "vite-doctor/vue", "vite-doctor/nitro"]),
    );
    expect(project.nuxt).toMatchObject({
      manifest: "current",
      ssr: true,
      layers: [
        { root: ".", priority: 0 },
        { root: "layers/base", priority: 1 },
      ],
      entrances: { pages: 1, layouts: 1, serverRoutes: 1, serverMiddleware: 0 },
    });
    expect(project.helpers).toEqual(
      expect.arrayContaining([
        { name: "useCart", file: "app/composables/useCart.ts", bundle: "nuxt" },
        { name: "formatPrice", file: "layers/base/app/composables/formatPrice.ts", bundle: "nuxt" },
      ]),
    );
    expect(project.declarations).toEqual({
      guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }],
    });
  },
  timeout,
);

test(
  "prints an auto-imported composable's runtimes, importers, renderers, and Views",
  () => {
    const run = inventory("app/composables/useCart.ts", "--format", "json");
    expect(run.status).toBe(0);
    const { file, gaps } = JSON.parse(run.stdout);
    expect(gaps).toEqual([]);
    expect(file).toEqual({
      path: "app/composables/useCart.ts",
      analyzed: true,
      layer: ".",
      runtimes: ["client", "server"],
      provides: [{ name: "useCart", bundle: "nuxt" }],
      autoImportedBy: [
        { file: "app/components/CartSummary.vue", name: "useCart", bundle: "nuxt" },
        { file: "app/pages/index.vue", name: "useCart", bundle: "nuxt" },
      ],
      importedBy: [],
      renderedBy: [],
      views: [{ kind: "page", file: "app/pages/index.vue", route: "/" }],
    });

    const component = JSON.parse(
      inventory("app/components/CartSummary.vue", "--format", "json").stdout,
    ).file;
    expect(component.renderedBy).toEqual(["app/pages/index.vue"]);
    expect(component.runtimes).toEqual(["client", "server"]);

    const route = JSON.parse(inventory("server/api/cart.get.ts", "--format", "json").stdout).file;
    expect(route.runtimes).toEqual(["server"]);

    const templateHelper = JSON.parse(
      inventory("layers/base/app/composables/formatPrice.ts", "--format", "json").stdout,
    );
    expect(templateHelper.file).toMatchObject({
      layer: "layers/base",
      runtimes: [],
      possibleRuntimes: ["client", "server"],
    });
    expect(templateHelper.gaps).toEqual([
      expect.objectContaining({ files: ["layers/base/app/composables/formatPrice.ts"] }),
    ]);
  },
  timeout,
);

test(
  "prints compact text for an agent's session start",
  () => {
    const summary = inventory("--format", "text");
    expect(summary.status).toBe(0);
    expect(summary.stdout).toContain("layers, highest priority first: ., layers/base");
    expect(summary.stdout).toContain("app/composables/useCart.ts: useCart");
    expect(summary.stdout).toContain(
      'declared guards: [{"routes":"/api/admin/**","guard":"requireAdmin"}]',
    );
    const file = inventory("app/composables/useCart.ts", "--format", "text");
    expect(file.stdout).toBe(
      [
        "app/composables/useCart.ts",
        "  layer: .",
        "  runtimes: client, server",
        "  auto-imports: useCart",
        "  auto-imported by: app/components/CartSummary.vue (useCart), app/pages/index.vue (useCart)",
        "  views: / (app/pages/index.vue)",
        "",
      ].join("\n"),
    );
  },
  timeout,
);

test("reports a missing path as an invocation error", () => {
  const run = inventory("missing.ts", "--format", "json");
  expect(run.status).toBe(2);
  expect(JSON.parse(run.stdout)).toMatchObject({
    status: "failed",
    error: { kind: "invocation" },
  });
});
