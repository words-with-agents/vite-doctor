import { spawn } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildNuxt, loadNuxt } from "nuxt/kit";
import { dirname, join } from "pathe";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import nuxtDoctorModule from "../../src/rule-packs/nuxt/module.ts";

const cli = fileURLToPath(new URL("../../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../fixtures/apps/inventory", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "vite-doctor-inventory-"));
// nuxt prepare and a Doctor Run over a Nuxt app with a layer.
const timeout = 120_000;
let unprepared: Awaited<ReturnType<typeof inventory>>;

beforeAll(async () => {
  if (!existsSync(cli)) throw new Error("Build Doctor first: these tests run dist/cli.mjs.");
  cpSync(fixture, root, { recursive: true });
  symlinkSync(
    fileURLToPath(new URL("../../node_modules", import.meta.url)),
    join(root, "node_modules"),
    "junction",
  );
  unprepared = await inventory("--format", "json");
  await prepare();
}, timeout);
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function prepare() {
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
}

async function inventory(...args: string[]) {
  const output = mkdtempSync(join(tmpdir(), "vite-doctor-inventory-output-"));
  const stdout = join(output, "stdout");
  const stderr = join(output, "stderr");
  const out = openSync(stdout, "w");
  const err = openSync(stderr, "w");
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "inventory", ...args], {
        cwd: root,
        stdio: ["ignore", out, err],
        env: { ...process.env, VITE_DOCTOR_SERVER: "0", NO_COLOR: "1" },
      });
      child.once("error", reject);
      child.once("close", resolve);
    });
    return { status, stdout: readFileSync(stdout, "utf8"), stderr: readFileSync(stderr, "utf8") };
  } finally {
    closeSync(out);
    closeSync(err);
    rmSync(output, { recursive: true, force: true });
  }
}

test(
  "summarizes a Nuxt app with its layers, entrances, helpers, and declarations",
  async () => {
    const run = await inventory("--format", "json");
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
      entrances: { pages: 2, layouts: 1, serverRoutes: 1, serverMiddleware: 0 },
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
  "prints an auto-imported composable's runtimes, importers, renderers, and render roots",
  async () => {
    const run = await inventory("app/composables/useCart.ts", "--format", "json");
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
      renderRoots: [{ kind: "page", file: "app/pages/index.vue", route: "/" }],
    });

    const component = JSON.parse(
      (await inventory("app/components/CartSummary.vue", "--format", "json")).stdout,
    ).file;
    expect(component.renderedBy).toEqual(["app/pages/index.vue"]);
    expect(component.runtimes).toEqual(["client", "server"]);

    const route = JSON.parse(
      (await inventory("server/api/cart.get.ts", "--format", "json")).stdout,
    ).file;
    expect(route.runtimes).toEqual(["server"]);

    const templateHelper = JSON.parse(
      (await inventory("layers/base/app/composables/formatPrice.ts", "--format", "json")).stdout,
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
  async () => {
    const summary = await inventory("--format", "text");
    expect(summary.status).toBe(0);
    expect(summary.stdout).toContain("layers, highest priority first: ., layers/base");
    expect(summary.stdout).toContain("app/composables/useCart.ts: useCart");
    expect(summary.stdout).toContain(
      'declared guards: [{"routes":"/api/admin/**","guard":"requireAdmin"}]',
    );
    const file = await inventory("app/composables/useCart.ts", "--format", "text");
    expect(file.stdout).toBe(
      [
        "app/composables/useCart.ts",
        "  layer: .",
        "  runtimes: client, server",
        "  auto-imports: useCart",
        "  auto-imported by: app/components/CartSummary.vue (useCart), app/pages/index.vue (useCart)",
        "  render roots: / (app/pages/index.vue)",
        "",
      ].join("\n"),
    );
  },
  timeout,
);

test(
  "stores the first run's File Facts and leaves an existing store alone",
  async () => {
    const cache = join(root, ".nuxt/cache/doctor");
    const store = join(cache, "store.json");
    const importer = join(root, "app/helpers/importsCart.ts");
    const path = "app/composables/useCart.ts";
    rmSync(cache, { recursive: true, force: true });
    try {
      const cold = await inventory(path, "--format", "json");
      const written = readFileSync(store, "utf8");
      expect(JSON.parse(written.slice(written.indexOf("\n") + 1))).toHaveProperty([
        join(realpathSync(root), path),
      ]);
      expect(await inventory(path, "--format", "json")).toEqual(cold);

      writeFileSync(importer, 'import { useCart } from "../composables/useCart";\nuseCart();\n');
      const edited = await inventory(path, "--format", "json");
      expect(JSON.parse(edited.stdout).file.importedBy).toEqual(["app/helpers/importsCart.ts"]);
      expect(readFileSync(store, "utf8")).toBe(written);
    } finally {
      rmSync(importer, { force: true });
    }
  },
  timeout,
);

test(
  "prints the same report when it cannot or must not save the File Facts",
  async () => {
    const cache = join(root, ".nuxt/cache/doctor");
    const path = "app/composables/useCart.ts";
    rmSync(cache, { recursive: true, force: true });
    const uncached = await inventory(path, "--format", "json", "--no-cache");
    expect(existsSync(cache)).toBe(false);
    // A file in the directory's place fails every write, also for root, which ignores modes.
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(cache, "");
    try {
      expect(await inventory(path, "--format", "json")).toEqual(uncached);
      expect(readFileSync(cache, "utf8")).toBe("");
    } finally {
      rmSync(cache, { force: true });
    }
    expect(await inventory(path, "--format", "json")).toEqual(uncached);
    expect(uncached.status).toBe(0);
  },
  timeout,
);

test(
  "prints the whole report before a save that is killed",
  async () => {
    const cache = join(root, ".nuxt/cache/doctor");
    const path = "app/composables/useCart.ts";
    const complete = await inventory(path, "--format", "json", "--no-cache");
    rmSync(cache, { recursive: true, force: true });
    const preload = `import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = (...args) => {
        setImmediate(() => write(...args));
        return false;
      };
      fs.fsyncSync = () => process.kill(process.pid, "SIGKILL");
      syncBuiltinESMExports();`;
    vi.stubEnv("NODE_OPTIONS", `--import=data:text/javascript,${encodeURIComponent(preload)}`);
    try {
      const killed = await inventory(path, "--format", "json");
      expect(killed.status).not.toBe(0);
      expect(killed.stdout).toBe(complete.stdout);
      expect(existsSync(join(cache, "store.json"))).toBe(false);
      vi.unstubAllEnvs();
      expect((await inventory(path, "--format", "json")).stdout).toBe(complete.stdout);
    } finally {
      vi.unstubAllEnvs();
      rmSync(cache, { recursive: true, force: true });
    }
  },
  timeout,
);

test(
  "saves the parsed files when the reader closes the pipe early",
  async () => {
    const cache = join(root, ".nuxt/cache/doctor");
    rmSync(cache, { recursive: true, force: true });
    const preload = `process.stdout.write = () => {
      process.stdout.destroy(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      return false;
    };`;
    vi.stubEnv("NODE_OPTIONS", `--import=data:text/javascript,${encodeURIComponent(preload)}`);
    try {
      const run = await inventory("--format", "json");
      expect(run.status).toBe(141);
      expect(run.stderr).toBe("");
      expect(readdirSync(cache)).toEqual(["store.json"]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(cache, { recursive: true, force: true });
    }
  },
  timeout,
);

test("reports a missing path as an invocation error", async () => {
  const run = await inventory("missing.ts", "--format", "json");
  expect(run.status).toBe(2);
  expect(JSON.parse(run.stdout)).toMatchObject({
    status: "failed",
    error: { kind: "invocation" },
  });
});

test(
  "uses registered, runtime-specific entries and leaves dynamic edges unproven",
  async () => {
    const report = async (path: string) =>
      JSON.parse((await inventory(path, "--format", "json")).stdout);
    expect((await report("app/utils/auditHelper.ts")).file.runtimes).toEqual(["server"]);
    expect((await report("app/pages/kiosk.client.vue")).file.runtimes).toEqual(["client"]);
    const ignored = await report("server/api/ignored.get.ts");
    expect(ignored.file.runtimes).toEqual([]);
    expect(ignored.gaps).not.toEqual([]);
    const lazy = await report("app/helpers/auditLazy.ts");
    expect(lazy.file.runtimes).toEqual([]);
    expect(lazy.gaps).not.toEqual([]);
  },
  timeout,
);

test(
  "traces the runtime of a registered Nitro plugin and its imports",
  async () => {
    for (const path of ["server/plugins/auditor.ts", "server/utils/logStartup.ts"]) {
      const run = await inventory(path, "--format", "json");
      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout).file.runtimes, path).toEqual(["server"]);
    }
  },
  timeout,
);

test(
  "uses Nitro task handlers captured in the manifest",
  async () => {
    const path = "tasks/reconcile.ts";
    const dir = join(root, "tasks");
    const manifest = join(root, ".nuxt/doctor.manifest.json");
    const original = readFileSync(manifest, "utf8");
    mkdirSync(dir);
    try {
      writeFileSync(join(root, path), "export default {};");
      const before = await inventory(path, "--format", "json");
      expect(before.status).toBe(0);
      expect(JSON.parse(before.stdout).file.runtimes).toEqual([]);

      writeFileSync(
        manifest,
        JSON.stringify({ ...JSON.parse(original), nitroTaskHandlers: [join(root, path)] }),
      );
      const after = await inventory(path, "--format", "json");
      expect(after.status).toBe(0);
      expect(JSON.parse(after.stdout).file.runtimes).toEqual(["server"]);
    } finally {
      writeFileSync(manifest, original);
      rmSync(dir, { recursive: true, force: true });
    }
  },
  timeout,
);

test(
  "omits missing and stale registrations instead of reporting counts or routes",
  async () => {
    expect(unprepared.status).toBe(0);
    const missing = JSON.parse(unprepared.stdout);
    expect(missing.project.nuxt.entrances).not.toHaveProperty("pages");
    expect(missing.project.nuxt.entrances).not.toHaveProperty("layouts");
    expect(missing.gaps).not.toEqual([]);

    const index = join(root, "app/pages/index.vue");
    const added = join(root, "app/pages/new.vue");
    const original = readFileSync(index, "utf8");
    try {
      writeFileSync(
        index,
        original.replace(
          '<script setup lang="ts">',
          '<script setup lang="ts">\ndefinePageMeta({ path: "/shop" });',
        ),
      );
      writeFileSync(added, "<template><div>New page</div></template>");
      const stale = JSON.parse((await inventory("--format", "json")).stdout);
      expect(stale.project.nuxt.entrances).not.toHaveProperty("pages");
      expect(stale.project.nuxt.entrances.layouts).toBe(1);
      expect(stale.gaps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining("pages") }),
        ]),
      );
      const file = JSON.parse(
        (await inventory("app/composables/useCart.ts", "--format", "json")).stdout,
      );
      expect(file.file.renderRoots).toEqual([]);
      expect(file.gaps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining("pages") }),
        ]),
      );
    } finally {
      writeFileSync(index, original);
      rmSync(added, { force: true });
    }
  },
  timeout,
);

test(
  "does not use captured Nitro entries after .nuxtignore changes",
  async () => {
    const ignore = join(root, ".nuxtignore");
    const original = readFileSync(ignore, "utf8");
    const path = "server/api/cart.get.ts";
    try {
      writeFileSync(ignore, `${original}\n${path}\n`);
      const summary = await inventory("--format", "json");
      expect(summary.status).toBe(0);
      const stale = JSON.parse(summary.stdout);
      expect(stale.project.nuxt.manifest).toBe("current");
      expect(stale.project.nuxt.entrances).not.toHaveProperty("serverRoutes");
      expect(stale.project.nuxt.entrances).not.toHaveProperty("serverMiddleware");
      expect(stale.gaps).toContainEqual(
        expect.objectContaining({ message: expect.stringContaining("server routes") }),
      );

      for (const file of [path, "server/plugins/auditor.ts", "server/utils/logStartup.ts"]) {
        const run = await inventory(file, "--format", "json");
        expect(run.status).toBe(0);
        const report = JSON.parse(run.stdout);
        expect(report.file.runtimes).toEqual([]);
        expect(report.gaps).toContainEqual(
          expect.objectContaining({ message: expect.stringContaining("Nitro handlers") }),
        );
      }
    } finally {
      writeFileSync(ignore, original);
      // Registration signatures record the stat of .nuxtignore, so restoring its text is not enough.
      await prepare();
    }
  },
  timeout,
);

test("accepts a project file whose first path segment starts with two dots", async () => {
  const dir = join(root, "..notes");
  mkdirSync(dir);
  writeFileSync(join(dir, "a.ts"), "export const note = 1;");
  expect((await inventory("..notes/a.ts", "--format", "json")).status).toBe(0);
});

test(
  "identifies a layout render root without claiming composed route reachability",
  async () => {
    const run = await inventory("layers/base/app/components/ShopBanner.vue", "--format", "json");
    expect(run.status).toBe(0);
    const { file } = JSON.parse(run.stdout);
    expect(file.renderRoots).toEqual([
      { kind: "layout", file: "layers/base/app/layouts/default.vue" },
    ]);
    expect(file).not.toHaveProperty("views");
  },
  timeout,
);
