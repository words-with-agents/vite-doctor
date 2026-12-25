import { spawn } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildNuxt, loadNuxt } from "nuxt/kit";
import { join } from "pathe";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import nuxtDoctorModule from "../../../src/rule-packs/nuxt/module.ts";

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(
  new URL("../../fixtures/apps/nuxt-restated-auto-import", import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), "vite-doctor-restated-auto-import-"));
const timeout = 180_000;
const ruleId = "nuxt/imports/no-restated-auto-import";

beforeAll(async () => {
  if (!existsSync(cli)) throw new Error("Build Doctor first: these tests run dist/cli.mjs.");
  cpSync(fixture, root, { recursive: true });
  symlinkSync(
    fileURLToPath(new URL("../../../node_modules", import.meta.url)),
    join(root, "node_modules"),
    "junction",
  );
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

async function runCli() {
  const output = mkdtempSync(join(tmpdir(), "vite-doctor-restated-output-"));
  const stdout = join(output, "stdout");
  const out = openSync(stdout, "w");
  try {
    await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          cli,
          ".",
          "--extends",
          "auto,nuxt/strict",
          "--rules",
          ruleId,
          "--no-cache",
          "--format",
          "json",
        ],
        {
          cwd: root,
          stdio: ["ignore", out, "ignore"],
          env: { ...process.env, VITE_DOCTOR_SERVER: "0", NO_COLOR: "1", AI_AGENT: "" },
        },
      );
      child.once("error", reject);
      child.once("close", resolve);
    });
    return JSON.parse(readFileSync(stdout, "utf8")) as {
      diagnostics: Array<{
        code: string;
        confidence: string;
        message: string;
        remediation: string;
        location: { path: string };
        data?: { keep: { file: string; name: string }; delete?: { file: string; name: string } };
      }>;
    };
  } finally {
    closeSync(out);
    rmSync(output, { recursive: true, force: true });
  }
}

let cliResult: ReturnType<typeof runCli> | undefined;
const run = () => (cliResult ??= runCli());

test(
  "matches auto-imports in the copy's runtime and gives deletion advice only outside Vue templates",
  async () => {
    const { diagnostics } = await run();
    const found = diagnostics
      .filter(({ code }) => code === "NUXT0114")
      .map(({ location, data }) => ({
        file: location.path,
        keep: data?.keep,
        delete: data?.delete,
      }))
      .sort(
        (left, right) =>
          left.file.localeCompare(right.file) ||
          (left.keep?.name ?? "").localeCompare(right.keep?.name ?? ""),
      );

    expect(diagnostics.every(({ confidence }) => confidence === "manifest-backed")).toBe(true);
    expect(found).toEqual([
      {
        file: "app/components/PriceTag.vue",
        keep: { file: "app/utils/format.ts", name: "formatPrice", bundle: "nuxt" },
        delete: undefined,
      },
      {
        file: "app/components/PropShadowedPrice.vue",
        keep: { file: "app/utils/format.ts", name: "formatPrice", bundle: "nuxt" },
        delete: undefined,
      },
      {
        file: "app/components/SlugLabel.vue",
        keep: { file: "app/utils/anonymousLabel.ts", name: "anonymousLabel", bundle: "nuxt" },
        delete: undefined,
      },
      {
        file: "app/components/SlugLabel.vue",
        keep: { file: "app/utils/namedSlug.ts", name: "namedSlug", bundle: "nuxt" },
        delete: undefined,
      },
      {
        file: "app/components/SlugLabel.vue",
        keep: { file: "app/utils/renamedLabel.ts", name: "renamedLabel", bundle: "nuxt" },
        delete: undefined,
      },
      {
        file: "app/components/TemplateShadowedPrice.vue",
        keep: { file: "app/utils/format.ts", name: "formatPrice", bundle: "nuxt" },
        delete: undefined,
      },
      {
        file: "app/utils/meter.ts",
        keep: {
          file: "layers/base/app/composables/clampPercent.ts",
          name: "clampPercent",
          bundle: "nuxt",
        },
        delete: { file: "app/utils/meter.ts", name: "clamp" },
      },
      {
        file: "server/api/post.get.ts",
        keep: { file: "server/utils/slugify.ts", name: "slugify", bundle: "nitro" },
        delete: { file: "server/api/post.get.ts", name: "toSlug" },
      },
    ]);
  },
  timeout,
);

test(
  "does not advise deleting a Vue template helper when a prop would capture its replacement",
  async () => {
    const { diagnostics } = await run();
    const finding = diagnostics.find(
      ({ code, location }) =>
        code === "NUXT0114" && location.path === "app/components/PropShadowedPrice.vue",
    );
    expect(finding?.data?.keep.name).toBe("formatPrice");
    expect(finding?.data?.delete).toBeUndefined();
    expect(finding?.remediation).toBe(
      "Review the Vue template bindings before consolidating these functions. The template may resolve the name differently from the script.",
    );
  },
  timeout,
);

test(
  "stays silent on the definition, small bodies, other runtimes, bound names and files Nuxt does not transform",
  async () => {
    const { diagnostics } = await run();
    const files = diagnostics
      .filter(({ code }) => code === "NUXT0114")
      .map(({ location }) => location.path);
    expect(files).not.toContain("app/utils/format.ts");
    expect(files).not.toContain("server/utils/slugify.ts");
    expect(files).not.toContain("app/components/ServerSlug.vue");
    expect(files).not.toContain("app/components/ExplicitPrice.vue");
    expect(files).not.toContain("app/components/ShadowedPrice.vue");
    expect(files).not.toContain("app/utils/excluded.ts");
    expect(diagnostics.some(({ message }) => message.includes("`half`"))).toBe(false);
  },
  timeout,
);
