import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { expect, test } from "vite-plus/test";
import { defineDoctorExtension, defineRulePack, runDoctor } from "../../../src/core/index.ts";
import { noExplicitAutoImport } from "../../../src/rule-packs/nuxt/rules/nuxt/no-explicit-auto-import.ts";

async function report(source: string) {
  const root = await mkdtemp(join(tmpdir(), "doctor-auto-import-mixed-"));
  try {
    const fixture: Record<string, string> = {
      "package.json": JSON.stringify({ type: "module", dependencies: { nuxt: "4.5.1" } }),
      "app/utils/session.ts": source,
      ".nuxt/doctor.manifest.json": JSON.stringify({
        nuxtVersion: "4.5.1",
        vueVersion: "3.5",
        rootDir: root,
        srcDir: join(root, "app"),
        appDir: join(root, "app"),
        buildDir: join(root, ".nuxt"),
        generatedAt: new Date().toISOString(),
        autoImportEnabled: true,
        autoImports: ["h", "ref"].map((name) => ({ name, as: name, from: "vue" })),
        components: [],
        layers: [{ root, priority: 0 }],
        aliases: {},
        routeRules: {},
        serverHandlers: [],
        modules: [],
        moduleSources: [],
      }),
    };
    for (const [name, content] of Object.entries(fixture)) {
      const path = join(root, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    const result = await runDoctor({
      root,
      framework: "nuxt",
      runtimeTarget: { nuxt: "4.5.1" },
      extensions: [
        defineDoctorExtension({
          name: "fixture",
          rulePacks: [
            defineRulePack({
              name: "fixture",
              version: "0.0.0",
              rules: [noExplicitAutoImport],
              presets: { recommended: [noExplicitAutoImport.meta.id] },
            }),
          ],
        }),
      ],
    });
    return result.diagnostics.filter((item) => item.ruleId === noExplicitAutoImport.meta.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("an import that also brings a type names only the auto-imported specifiers to remove", async () => {
  const [diagnostic, ...rest] = await report(
    `import { h, ref, type FunctionalComponent } from "vue"\nexport const Icon: FunctionalComponent = () => h("i", ref(0).value)\n`,
  );
  expect(rest).toEqual([]);
  expect(diagnostic?.suggestion).toBe(
    "Remove `h` and `ref` from this import and keep its other specifiers.",
  );
  expect(diagnostic?.fix).toBeNull();
});

test("an import of only auto-imported specifiers is removed whole", async () => {
  const [diagnostic] = await report(`import { h } from "vue"\nexport const icon = () => h("i")\n`);
  expect(diagnostic?.suggestion).toBe("Remove this import.");
  expect(diagnostic?.fix).toMatchObject({ kind: "safe", edits: [{ text: "" }] });
});
