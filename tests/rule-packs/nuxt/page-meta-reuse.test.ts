import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildNuxt, loadNuxt } from "nuxt/kit";
import { dirname, join } from "pathe";
import { expect, test, vi } from "vite-plus/test";
import type { NuxtDoctorManifest } from "../../../src/core/index.ts";
import * as sfc from "../../../src/core/internal/sfc.ts";
import nuxtDoctorModule from "../../../src/rule-packs/nuxt/module.ts";

const page = (meta: string) =>
  `<script setup lang="ts">\ndefinePageMeta(${meta});\n</script>\n<template><main /></template>\n`;

test("parses page metadata once per save and forgets pages that leave the app", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-page-meta-reuse-"));
  const cwd = process.cwd();
  const parse = vi.spyOn(sfc, "parseSfcFile");
  const about = join(root, "app/pages/about.vue");
  const home = join(root, "app/pages/index.vue");
  const parses = (file: string) => parse.mock.calls.filter(([path]) => path === file).length;
  let nuxt: Awaited<ReturnType<typeof loadNuxt>> | undefined;
  const route = (file: string) => {
    const manifest = JSON.parse(
      readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"),
    ) as NuxtDoctorManifest;
    return manifest.routes?.find((entry) => entry.file === file);
  };
  try {
    symlinkSync(
      fileURLToPath(new URL("../../../node_modules", import.meta.url)),
      join(root, "node_modules"),
      "junction",
    );
    for (const [file, source] of Object.entries({
      "package.json": JSON.stringify({ type: "module" }),
      "nuxt.config.ts": "export default {}",
      "app/app.vue": "<template><NuxtPage /></template>",
      "app/pages/index.vue": page(`{ title: "Home" }`),
      "app/pages/about.vue": page(`{ name: "about-us" }`),
    })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), source);
    }
    process.chdir(root);

    const running = await loadNuxt({
      cwd: root,
      dev: true,
      overrides: {
        _prepare: true,
        modules: [nuxtDoctorModule],
        experimental: { scanPageMeta: true },
        telemetry: false,
      },
    });
    nuxt = running;
    await buildNuxt(running);
    expect([parses(home), parses(about)]).toEqual([1, 1]);
    expect(route(about)).toMatchObject({ name: "about-us" });
    expect(route(about)?.dynamic).toBeUndefined();

    writeFileSync(about, page("{ name: `about-${1}` }"));
    await running.callHook("builder:watch", "change", "pages/about.vue");
    expect([parses(home), parses(about)]).toEqual([1, 2]);
    expect(route(about)?.dynamic).toEqual(["name"]);

    const source = readFileSync(about, "utf8");
    let current = about;
    const rename = async (name: string) => {
      const next = join(root, `app/pages/${name}.vue`);
      rmSync(current);
      writeFileSync(next, source);
      await running.callHook("builder:watch", "unlink", current);
      // Nuxt drops an app rebuild asked for while its 25ms debounce timer is still pending, and on
      // a busy machine that timer can outlast the rebuild the unlink started.
      await new Promise((resolve) => setTimeout(resolve, 30));
      await running.callHook("builder:watch", "add", next);
      current = next;
    };
    for (const name of ["first", "second", "third"]) {
      await rename(name);
      expect(parses(current)).toBe(1);
      expect(route(current)?.dynamic).toEqual(["name"]);
    }
    // A page that left the app is forgotten, so it is parsed again when it returns.
    await rename("about");
    expect([parses(home), parses(about)]).toEqual([1, 3]);
    expect(route(about)?.dynamic).toEqual(["name"]);
    expect(route(join(root, "app/pages/third.vue"))).toBeUndefined();
  } finally {
    parse.mockRestore();
    await nuxt?.close();
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
