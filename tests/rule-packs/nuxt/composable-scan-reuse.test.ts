import fs, {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join } from "pathe";
import { loadNuxt } from "nuxt/kit";
import { expect, test, vi } from "vite-plus/test";
import nuxtDoctorModule from "../../../src/rule-packs/nuxt/module.ts";

test("follows Nuxt's import scan through edits without reading the composables again", async () => {
  const root = mkdtempSync(join(tmpdir(), "doctor-composable-reuse-"));
  const cwd = process.cwd();
  let nuxt: Awaited<ReturnType<typeof loadNuxt>> | undefined;
  const read = vi.spyOn(fs, "readFileSync");
  syncBuiltinESMExports();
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
    const host = await loadNuxt({
      cwd: root,
      overrides: { modules: [nuxtDoctorModule], telemetry: false },
    });
    nuxt = host;
    const app = join(root, "app/composables/useApp.ts");
    const added = join(root, "app/composables/useAdded.ts");
    const layer = "layer/app/composables/useLayer.ts";
    const regenerate = async (event: "add" | "change" | "unlink", file: string) => {
      read.mockClear();
      await host.callHook("builder:watch", event, file);
      const reads = read.mock.calls.filter(([path]) => String(path).endsWith("useLayer.ts"));
      const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
      return { files: manifest.scannedComposableFiles, reads: reads.length };
    };

    writeFileSync(added, "export function useAdded() {}");
    expect(await regenerate("add", added)).toEqual({
      files: ["app/composables/useAdded.ts", "app/composables/useApp.ts", layer],
      reads: 1,
    });

    writeFileSync(app, "export interface App {}");
    expect(await regenerate("change", app)).toEqual({
      files: ["app/composables/useAdded.ts", layer],
      reads: 1,
    });

    unlinkSync(added);
    expect(await regenerate("unlink", added)).toEqual({ files: [layer], reads: 1 });
  } finally {
    read.mockRestore();
    syncBuiltinESMExports();
    await nuxt?.close();
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
