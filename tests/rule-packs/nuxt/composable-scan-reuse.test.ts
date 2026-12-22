import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { loadNuxt } from "nuxt/kit";
import { expect, test, vi } from "vite-plus/test";
import nuxtDoctorModule, { writeManifest } from "../../../src/rule-packs/nuxt/module.ts";
import * as autoImports from "../../../src/rule-packs/nuxt/module/auto-imports.ts";

type Fixture = {
  root: string;
  nuxt: Awaited<ReturnType<typeof loadNuxt>>;
  scans: () => number;
  failNextScan: () => void;
};

async function withNuxtFixture(run: (fixture: Fixture) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "doctor-composable-reuse-"));
  const scan = vi.spyOn(autoImports, "scanImportDirs");
  let nuxt: Fixture["nuxt"] | undefined;
  const cwd = process.cwd();
  try {
    symlinkSync(
      fileURLToPath(new URL("../../../node_modules", import.meta.url)),
      join(root, "node_modules"),
      "junction",
    );
    for (const [file, source] of Object.entries({
      "package.json": JSON.stringify({ type: "module" }),
      "nuxt.config.ts": "export default { extends: ['./layer'] }",
      "app/composables/useApp.ts": "export function useApp() {}",
      "layer/nuxt.config.ts": "export default {}",
      "layer/app/composables/useLayer.ts": "export function useLayer() {}",
    })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), source);
    }
    process.chdir(root);
    nuxt = await loadNuxt({
      cwd: root,
      overrides: { modules: [nuxtDoctorModule], telemetry: false },
    });
    await run({
      root,
      nuxt,
      scans: () => scan.mock.calls.length,
      failNextScan: () => {
        scan.mockRejectedValueOnce(new Error("EIO: i/o error"));
      },
    });
    await nuxt.close();
    nuxt = undefined;
  } finally {
    scan.mockRestore();
    await nuxt?.close();
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
}

test("scans composables once per Nuxt import regeneration across manifest writes", async () => {
  await withNuxtFixture(async ({ root, nuxt, scans }) => {
    const scansAfterLoad = scans();
    expect(scansAfterLoad).toBeGreaterThan(0);
    await nuxt.callHook("builder:generateApp");
    await nuxt.callHook("builder:generateApp");
    expect(scans()).toBe(scansAfterLoad);

    writeFileSync(join(root, "app/composables/useAdded.ts"), "export function useAdded() {}");
    await nuxt.callHook("builder:watch", "add", join(root, "app/composables/useAdded.ts"));
    const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
    expect(manifest.scannedComposableFiles).toEqual([
      "app/composables/useAdded.ts",
      "app/composables/useApp.ts",
      "layer/app/composables/useLayer.ts",
    ]);
  });
}, 30000);

test("rescans composables on the next manifest write after a failed scan", async () => {
  await withNuxtFixture(async ({ root, nuxt, failNextScan }) => {
    const evidence = {
      autoImportContext: { getImports: () => [] },
      importDirs: [join(root, "app/composables"), join(root, "layer/app/composables")],
    };
    failNextScan();
    await expect(writeManifest(nuxt, evidence)).rejects.toThrow("EIO");
    const manifest = await writeManifest(nuxt, evidence);
    expect(manifest.scannedComposableFiles).toEqual([
      "app/composables/useApp.ts",
      "layer/app/composables/useLayer.ts",
    ]);
  });
}, 30000);
