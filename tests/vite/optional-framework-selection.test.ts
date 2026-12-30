import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { detectProject } from "../../src/core/index.ts";
import {
  cleanViteDoctorCache,
  resolveRunBuiltinExtensions,
  runViteDoctor,
  viteDoctorExtensions,
  viteDoctorRulePacks,
} from "../../src/doctor.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(manifest: Record<string, unknown>, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "doctor-optional-framework-"));
  roots.push(root);
  for (const [file, text] of Object.entries({
    "package.json": JSON.stringify({ type: "module", ...manifest }),
    ...files,
  })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

for (const [name, framework] of [
  ["nuxt", "nuxt"],
  ["nitro", "nitro"],
  ["nitropack", "nitro"],
  ["vue", "vue"],
] as const) {
  test(`optional ${name} selects the ${framework} builtin extension`, async () => {
    const root = fixture({ optionalDependencies: { [name]: "*" } });
    expect((await viteDoctorExtensions({ root })).map((extension) => extension.name)).toContain(
      `vite-doctor/builtin-${framework}`,
    );
  });

  test(`public Doctor Runs select ${framework} for optional ${name}`, async () => {
    const root = fixture({ optionalDependencies: { [name]: "*" } });
    const result = await runViteDoctor({ root, cache: false });
    expect(result.framework).toBe(framework);
    expect(result.project.framework).toBe(framework);
  });
}

test("optional @nuxt/kit without a Nuxt app or module entry marks a Nuxt integration", async () => {
  const root = fixture({ optionalDependencies: { "@nuxt/kit": "*" } });
  expect((await viteDoctorExtensions({ root })).map((extension) => extension.name)).toContain(
    "vite-doctor/builtin-nuxt",
  );
  const result = await runViteDoctor({ root, cache: false });
  expect(result.framework).toBe("vite");
  expect(result.workspacePackages).toEqual([
    expect.objectContaining({ root: ".", framework: "vite", nuxtIntegration: true }),
  ]);
});

test("an explicit framework still overrides optional framework declarations", async () => {
  const root = fixture({ optionalDependencies: { nuxt: "^4.0.0" } });
  const result = await runViteDoctor({ root, framework: "vite", cache: false });
  expect(result.framework).toBe("vite");
  expect(
    (await viteDoctorExtensions({ root, framework: "vite" })).map((extension) => extension.name),
  ).not.toContain("vite-doctor/builtin-nuxt");
});

test("unrelated optional packages do not select a framework", async () => {
  const root = fixture({ optionalDependencies: { "example-vue-helper": "*" } });
  expect((await runViteDoctor({ root, cache: false })).framework).toBe("vite");
});

test("Nuxt keeps precedence over Vue across declaration types", async () => {
  const root = fixture({
    dependencies: { vue: "^3.0.0" },
    optionalDependencies: { nuxt: "^4.0.0" },
  });
  expect((await runViteDoctor({ root, cache: false })).framework).toBe("nuxt");
});

test("an optional Vue declaration does not invent a runtime version", async () => {
  const root = fixture(
    { optionalDependencies: { vue: "^3.5.0" } },
    {
      "node_modules/vue/package.json": JSON.stringify({ name: "vue" }),
    },
  );
  const result = await runViteDoctor({ root, cache: false });
  expect(result.framework).toBe("vue");
  expect(result.project.runtimeGraph?.packages.vue).toMatchObject({
    state: "unknown",
    declaration: "^3.5.0",
  });
  expect(result.project.runtimeGraph?.packages.vue?.version).toBeUndefined();
});

test("cache cleaning uses the automatically selected optional Nuxt framework", async () => {
  const root = fixture(
    { optionalDependencies: { nuxt: "^4.0.0" } },
    {
      ".nuxt/cache/doctor/entry.json": "{}",
      ".vite-doctor/cache/entry.json": "{}",
    },
  );
  await cleanViteDoctorCache(root);
  expect(existsSync(join(root, ".nuxt/cache/doctor"))).toBe(false);
  expect(existsSync(join(root, ".vite-doctor/cache"))).toBe(true);
});

test("doctor runs load only activated or explicitly referenced optional Rule Packs", async () => {
  const root = fixture(
    { dependencies: { vite: "^8.0.0" } },
    { "main.js": "export const x = 1;\n" },
  );
  const project = await detectProject(root, "auto");
  const names = (extensions: Awaited<ReturnType<typeof resolveRunBuiltinExtensions>>) =>
    extensions.map((extension) => extension.name);

  expect(names(await resolveRunBuiltinExtensions(project, {}, { root }))).toEqual([
    "vite-doctor/builtin-vite",
  ]);
  expect(
    names(
      await resolveRunBuiltinExtensions(
        project,
        {},
        { root, extends: ["auto", "package/recommended"] },
      ),
    ),
  ).toEqual(["vite-doctor/builtin-package", "vite-doctor/builtin-vite"]);
  expect(
    names(
      await resolveRunBuiltinExtensions(
        project,
        {
          rules: { "pinia/no-store-destructure": "warn", "package/no-phantom-dependencies": "off" },
        },
        { root },
      ),
    ),
  ).toEqual(["vite-doctor/builtin-vite", "vite-doctor/builtin-pinia"]);
  expect(names(await resolveRunBuiltinExtensions(project, {}, { root, rules: "h3/*" }))).toEqual([
    "vite-doctor/builtin-vite",
    "vite-doctor/builtin-h3",
  ]);
  expect(
    names(
      await resolveRunBuiltinExtensions(project, {}, { root, extends: ["missing/recommended"] }),
    ),
  ).toContain("vite-doctor/builtin-package");
});

test("substring selectors recognize rules from inactive optional packs", async () => {
  const root = fixture({ dependencies: { vite: "^8.0.0" } });
  const result = await runViteDoctor({ root, cache: false, rules: "no-phantom-dependencies" });
  expect(result.framework).toBe("vite");
});

for (const registration of ["declarative", "setup"]) {
  test(`rejects an inactive built-in pack name during ${registration} registration`, async () => {
    const root = fixture({ dependencies: { vite: "*" } });
    const pack = {
      name: "vite-doctor/package",
      version: "1.0.0",
      rules: [],
      presets: { recommended: [] },
    };
    await expect(
      runViteDoctor({
        root,
        cache: false,
        extends: "auto",
        extensions: [
          registration === "declarative"
            ? { name: "test/custom", rulePacks: [pack] }
            : {
                name: "test/custom",
                setup(api) {
                  api.registerRulePack(pack);
                },
              },
        ],
      }),
    ).rejects.toMatchObject({ name: "DOC0023" });
  });
}

test("selecting Rule Packs for a workspace does not read its application sources", async () => {
  const host = fixture(
    {},
    {
      "host.mjs": `export default { name: "host", rulePacks: [{ name: "host", rules: [], presets: { recommended: [] } }] }`,
    },
  );
  const root = fixture(
    { workspaces: ["packages/*"] },
    {
      "packages/ui/package.json": JSON.stringify({ dependencies: { vue: "*" } }),
      "packages/ui/main.ts": "createApp({}).mount('#app')",
      "packages/web/package.json": JSON.stringify({ dependencies: { nuxt: "*" } }),
      "packages/web/.nuxt/doctor.manifest.json": JSON.stringify({
        extensions: [join(host, "host.mjs")],
      }),
    },
  );
  const read = vi.spyOn(fs, "readFileSync");
  syncBuiltinESMExports();
  try {
    const packs = await viteDoctorRulePacks({ root, hostExtensions: true });
    expect(packs.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["vite-doctor/nuxt", "host"]),
    );
    const files = read.mock.calls.map(([file]) => String(file));
    expect(files).toContain(join(root, "packages/ui/package.json"));
    expect(files).not.toContain(join(root, "packages/ui/main.ts"));
  } finally {
    read.mockRestore();
    syncBuiltinESMExports();
  }
});
