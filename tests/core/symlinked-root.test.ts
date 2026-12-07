import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { expect, test } from "vite-plus/test";
import { detectProject } from "../../src/core/index.ts";
import { runViteDoctor } from "../../src/doctor.ts";

// Nuxt writes the manifest with real paths, so a root reached through a symlink has to match them.
test("a root reached through a symlink reports what its real path reports", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vite-doctor-symlinked-root-")));
  const real = join(base, "real");
  const link = join(base, "link");
  const template = join(real, "app/components/OgImage/Docs.takumi.vue");
  const page = join(real, "app/pages/index.vue");
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      dependencies: { nuxt: "^4.0.0", "nuxt-og-image": "^6.0.0", tailwindcss: "^4.0.0" },
    }),
    "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['nuxt-og-image'] })",
    "app/styles.css": '@import "tailwindcss";\n@theme { --color-primary: #3b82f6; }\n',
    "app/components/OgImage/Docs.takumi.vue":
      '<template>\n  <div style="border-radius: 8px" />\n</template>\n',
    "app/pages/index.vue": '<template>\n  <div style="border-radius: 8px" />\n</template>\n',
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: new Date(Date.now() + 10_000).toISOString(),
      appDir: join(real, "app"),
      appRegistrationIgnore: { patterns: [], layerRoots: [real], fileHash: null },
      appRegistration: { components: { directories: [], files: [] } },
      resolvedComponents: [{ name: "OgImageDocs", file: template, mode: "server" }],
    }),
  };
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(real, file)), { recursive: true });
      writeFileSync(join(real, file), text);
    }
    symlinkSync(real, link, "junction");
    const run = async (root: string, affectedFiles?: string[]) => {
      const result = await runViteDoctor({
        root,
        framework: "nuxt",
        rules: "design-system/no-inline-styles",
        affectedFiles,
      });
      return {
        root: result.root,
        files: result.diagnostics.filter((d) => d.code === "DS0004").map((d) => d.file),
      };
    };

    const expected = { root: real, files: [page] };
    expect(await run(real)).toEqual(expected);
    expect(await run(link)).toEqual(expected);
    expect(await run(link, [join(link, "app/pages/index.vue")])).toEqual(expected);
    const project = await detectProject(link, "nuxt");
    expect(project.root).toBe(real);
    expect(project.nuxt?.appDir).toBe(join(real, "app"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("an absolute cache and config path can use the root alias", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "vite-doctor-aliased-config-")));
  const root = join(base, "real");
  const link = join(base, "link");
  const cacheDir = join(link, ".reports");
  try {
    mkdirSync(root);
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "doctor.config.json"), "{}");
    symlinkSync(root, link, "junction");
    await expect(
      runViteDoctor({ root: link, config: { cache: { dir: cacheDir } } }),
    ).resolves.toMatchObject({ root });
    const result = await runViteDoctor({
      root: link,
      config: {},
      declarativeConfigFile: join(link, "doctor.config.json"),
    });
    expect(result.diagnostics.find(({ code }) => code === "DOC0038")?.file).toBe(
      join(root, "doctor.config.json"),
    );

    mkdirSync(join(base, "outside"));
    symlinkSync(join(base, "outside"), join(root, "outside"), "junction");
    await expect(
      runViteDoctor({ root: link, config: { cache: { dir: join(link, "outside/cache") } } }),
    ).rejects.toThrow("Doctor cache directory must be inside the project root.");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
