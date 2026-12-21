import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { afterEach } from "vite-plus/test";

export const h3Manifest = (version: string) => JSON.stringify({ name: "h3", version });

function nitroPackages(modules: string, h3Version: string) {
  return {
    [`${modules}/nitro/package.json`]: JSON.stringify({
      name: "nitro",
      version: "3.0.0-beta.4",
      dependencies: { h3: h3Version },
    }),
    [`${modules}/nitro/node_modules/h3/package.json`]: JSON.stringify({
      name: "h3",
      version: h3Version,
    }),
  };
}

export function createH3Fixtures(prefix: string) {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function fixture(files: Record<string, string>) {
    const root = mkdtempSync(join(tmpdir(), prefix));
    roots.push(root);
    for (const [file, text] of Object.entries(files)) {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    return root;
  }

  const h3Server = (server: string, version = "2.0.8") =>
    fixture({
      "package.json": JSON.stringify({ type: "module", dependencies: { h3: version } }),
      "node_modules/h3/package.json": h3Manifest(version),
      "src/server.ts": server,
    });

  const h3Project = (files: Record<string, string>, version = "2.0.8") =>
    fixture({
      "package.json": JSON.stringify({
        type: "module",
        dependencies: { h3: version.startsWith("1.") ? "^1.15.0" : "^2.0.8" },
      }),
      "node_modules/h3/package.json": h3Manifest(version),
      ...files,
    });

  const nitroProject = (h3Version: string, files: Record<string, string>) =>
    fixture({
      "package.json": JSON.stringify({ dependencies: { nitro: "3.0.0-beta.4" } }),
      ...nitroPackages("node_modules", h3Version),
      ...files,
    });

  const nuxtProject = (h3Version: string, files: Record<string, string>) =>
    fixture({
      "package.json": JSON.stringify({ dependencies: { nuxt: "5.0.0-beta.2", vue: "3.5.18" } }),
      "node_modules/nuxt/package.json": JSON.stringify({
        name: "nuxt",
        version: "5.0.0-beta.2",
        dependencies: { nitro: "3.0.0-beta.4", vue: "3.5.18" },
      }),
      ...nitroPackages("node_modules/nuxt/node_modules", h3Version),
      "node_modules/vue/package.json": JSON.stringify({ name: "vue", version: "3.5.18" }),
      "nuxt.config.ts": "export default defineNuxtConfig({})\n",
      ...files,
    });

  return { fixture, h3Server, h3Project, nitroProject, nuxtProject };
}
