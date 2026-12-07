import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { expect, test } from "vite-plus/test";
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
    symlinkSync(real, link, "dir");
    const run = async (root: string) => {
      const result = await runViteDoctor({
        root,
        framework: "nuxt",
        rules: "design-system/no-inline-styles",
      });
      return {
        root: result.root,
        files: result.diagnostics.filter((d) => d.code === "DS0004").map((d) => d.file),
      };
    };

    const expected = { root: real, files: [page] };
    expect(await run(real)).toEqual(expected);
    expect(await run(link)).toEqual(expected);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
