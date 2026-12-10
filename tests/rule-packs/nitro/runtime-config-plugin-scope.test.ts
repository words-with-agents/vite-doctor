import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildNuxt, loadNuxt } from "nuxt/kit";
import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { runViteDoctor } from "../../../src/doctor.ts";
import { requireEventRuntimeConfigInServer } from "../../../src/rule-packs/nitro/rules/require-event-runtime-config-in-server.ts";
import nuxtDoctorModule from "../../../src/rule-packs/nuxt/module.ts";

test.each([
  [
    "srcdev/nuxt-components server/api/google-reviews.get.ts:8",
    "server/api/google-reviews.get.ts",
    `export default defineCachedEventHandler(
      (event) => fetchGoogleReviews(useRuntimeConfig(event).googleReviews),
      { maxAge: Number(useRuntimeConfig().googleReviews?.cacheMaxAge) || 3600 },
    )`,
  ],
  [
    "L33Z22L11/blog-v3 server/routes/atom.xml.get.ts:9",
    "server/routes/atom.xml.get.ts",
    `const runtimeConfig = useRuntimeConfig()
    export default defineEventHandler(() => feed(runtimeConfig))`,
  ],
  [
    "taovc/pr-cockpit server/utils/db.ts:5",
    "server/utils/db.ts",
    `export function db() {
      const cfg = useRuntimeConfig()
      return getDb(cfg.dbPath as string)
    }`,
  ],
  [
    "HugoRCD/f1-league server/services/resend.ts:9",
    "server/services/resend.ts",
    `let _resend: Resend | null = null
    function getResend() {
      if (_resend) return _resend
      const config = useRuntimeConfig()
      return _resend = new Resend(config.resendApiKey)
    }`,
  ],
  [
    "nuxt/nuxt.com server/utils/content/refs.ts:35",
    "server/utils/content/refs.ts",
    `export function contentGithubToken(): string | undefined {
      return useRuntimeConfig().github.token || process.env.GITHUB_TOKEN || undefined
    }`,
  ],
])("allows shared runtime config in %s", async (_reference, file, source) => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nuxt",
    files: { "wrangler.toml": "name = 'x'", [file]: source },
  });
  expect(result.diagnostics).toEqual([]);
});

test("names the event binding in the runtime config suggestion", async () => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nuxt",
    files: {
      "wrangler.toml": "name = 'x'",
      "server/api/google-reviews.get.ts": `export default defineCachedEventHandler(
        (request) => fetchGoogleReviews(useRuntimeConfig().googleReviews),
        { maxAge: 3600 },
      )`,
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.suggestion).toContain("useRuntimeConfig(request)");
});

test.each([
  [
    "export default defineEventHandler(req => [1].map(event => useRuntimeConfig().limit + req.path.length))",
    "req",
  ],
  [
    "import { defineCachedEventHandler as cached } from 'nitropack/runtime'; export default cached(req => useRuntimeConfig().label)",
    "req",
  ],
  [
    "const handler = req => useRuntimeConfig().label; export default cachedEventHandler(handler)",
    "req",
  ],
  [
    "import { defineEventHandler as handler } from '#imports'; export default handler(req => useRuntimeConfig().label)",
    "req",
  ],
  [
    "import { useRuntimeConfig } from 'nitropack/runtime/config'; export default defineEventHandler(req => useRuntimeConfig().limit)",
    "req",
  ],
  [
    "export default defineEventHandler(() => { const event = 'local'; return [event].map(event2 => useRuntimeConfig().label) })",
    "event3",
  ],
])("suggests the request binding in %s", async (source, event) => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nuxt",
    files: { "wrangler.toml": "name = 'x'", "server/api/config.ts": source },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]?.suggestion).toContain(`useRuntimeConfig(${event})`);
});

test.each([
  [
    "server/utils/limits.ts",
    "export default function resolveLimit(options) { return useRuntimeConfig().limit ?? options.limit }",
  ],
  [
    "server/api/config.ts",
    "export default defineEventHandler(request => { { const request = 'shadow'; return useRuntimeConfig().limit + request } })",
  ],
  [
    "server/api/config.ts",
    "import { defineEventHandler } from './unrelated'; export default defineEventHandler(event => useRuntimeConfig())",
  ],
  [
    "server/api/config.ts",
    "import { useRuntimeConfig } from './unrelated'; export default defineEventHandler(event => useRuntimeConfig())",
  ],
  [
    "server/api/config.ts",
    "export default defineEventHandler(req => ['start'].map(req => useRuntimeConfig().limit + req.length))",
  ],
])("does not suggest an unrelated value in %s: %s", async (file, source) => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nuxt",
    files: { "wrangler.toml": "name = 'x'", [file]: source },
  });
  expect(result.diagnostics).toEqual([]);
});

test.each([
  "export default defineNitroPlugin(() => { console.log(useRuntimeConfig()) })",
  "export default defineNitroPlugin(() => { (() => useRuntimeConfig())() })",
  "export default defineNitroPlugin(async () => { await initialize(); configure(useRuntimeConfig()) })",
  "export default defineNitroPlugin(function configure(app) { initialize(useRuntimeConfig()) })",
  "import { defineNitroPlugin as plugin } from 'nitropack/runtime'; export default plugin(() => initialize(useRuntimeConfig()))",
  "export default () => initialize(useRuntimeConfig())",
  "export default function plugin(app) { initialize(useRuntimeConfig()) }",
])("does not invent a request event in a Nitro plugin initializer: %s", async (source) => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nitro",
    files: { "wrangler.toml": "name = 'x'", "server/plugins/config.ts": source },
  });
  expect(result.diagnostics).toEqual([]);
});

test.each([
  ["server/api/config.ts", "export default defineEventHandler(event => useRuntimeConfig())"],
  ["server/api/config.ts", "export default event => useRuntimeConfig()"],
  [
    "server/plugins/config.ts",
    "export default defineNitroPlugin(app => { app.hooks.hook('request', event => useRuntimeConfig()) })",
  ],
  [
    "server/plugins/config.ts",
    "export default defineNitroPlugin(app => { defineEventHandler(event => useRuntimeConfig()) })",
  ],
  [
    "server/utils/config.ts",
    "import type { H3Event } from 'h3'; export function readConfig(event: H3Event) { return useRuntimeConfig() }",
  ],
])("retains event-aware advice outside proven initialization: %s", async (file, source) => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nitro",
    files: { "wrangler.toml": "name = 'x'", [file]: source },
  });
  expect(result.diagnostics.map((diagnostic) => diagnostic.ruleId)).toEqual([
    requireEventRuntimeConfigInServer.meta.id,
  ]);
});

test.each([
  ["nitro", "server/plugins/config.ts"],
  ["nitro", "plugins/config.ts"],
  ["nuxt", "app/server/plugins/config.ts"],
] as const)(
  "keeps startup and request-hook reads separate in a %s plugin: %s",
  async (framework, file) => {
    const source =
      "export default defineNitroPlugin(app => { configure(useRuntimeConfig()); app.hooks.hook('request', event => configure(useRuntimeConfig())) })";
    const result = await runRuleFixture({
      rule: requireEventRuntimeConfigInServer,
      framework,
      files: { "wrangler.toml": "name = 'x'", [file]: source },
    });
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]!.range!.start).toBe(source.lastIndexOf("useRuntimeConfig()"));
  },
);

test("retains the Nitro 2 runtime gate", async () => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nitro",
    dependencies: { nitro: "3.0.0-beta.1" },
    files: {
      "server/api/config.ts": "export default defineEventHandler(() => useRuntimeConfig())",
    },
  });
  expect(result.diagnostics).toEqual([]);
});

test.each(["plugins/config.ts", "server/plugins/config.ts"])(
  "recognizes plain Nitro plugin startup exports: %s",
  async (file) => {
    const result = await runRuleFixture({
      rule: requireEventRuntimeConfigInServer,
      framework: "nitro",
      files: {
        "wrangler.toml": "name = 'x'",
        [file]: "export default function startup(app) { initialize(useRuntimeConfig()) }",
      },
    });
    expect(result.diagnostics).toEqual([]);
  },
);

test.each(["utils/config.ts", "server/utils/config.ts"])(
  "keeps request-aware config advice in Nitro utilities: %s",
  async (file) => {
    const result = await runRuleFixture({
      rule: requireEventRuntimeConfigInServer,
      framework: "nitro",
      files: {
        "wrangler.toml": "name = 'x'",
        [file]:
          "import type { H3Event as RequestEvent } from 'h3'; export function readConfig(request: RequestEvent) { return useRuntimeConfig() }",
      },
    });
    expect(result.diagnostics.map((d) => d.ruleId)).toEqual([
      requireEventRuntimeConfigInServer.meta.id,
    ]);
  },
);

test.each([
  "app/server/plugins/config.ts",
  "server/scripts/config.ts",
  "server/components/config.ts",
])("does not classify unrelated standalone Nitro paths: %s", async (file) => {
  const result = await runRuleFixture({
    rule: requireEventRuntimeConfigInServer,
    framework: "nitro",
    files: {
      [file]:
        "import type { H3Event } from 'h3'; export function readConfig(event: H3Event) { return useRuntimeConfig() }",
    },
  });
  expect(result.diagnostics).toEqual([]);
});

const proxyHandler = `export default defineCachedEventHandler(async (event) => {
  const config = useRuntimeConfig()
  return $fetch(config.tmdb.apiKey)
})`;

test.each([
  ["a prerender-only Cloudflare build overrides edge deployment hints", true],
  ["prepare does not override a Cloudflare build script", false],
])("%s", async (_title, prerender) => {
  const root = mkdtempSync(join(tmpdir(), "doctor-nitro-preset-"));
  const cwd = process.cwd();
  try {
    symlinkSync(
      fileURLToPath(new URL("../../../node_modules", import.meta.url)),
      join(root, "node_modules"),
      "junction",
    );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({
        type: "module",
        dependencies: { nuxt: "^4.0.0" },
        scripts: {
          build: `nuxt build ${prerender ? "--prerender " : ""}--preset=cloudflare-module`,
        },
      }),
    );
    mkdirSync(join(root, "app"));
    writeFileSync(join(root, "app/app.vue"), "<template><div /></template>");
    mkdirSync(join(root, "server/api"), { recursive: true });
    writeFileSync(join(root, "server/api/proxy.ts"), proxyHandler);
    if (!prerender) process.chdir(root);
    const nitro = { static: true, preset: "cloudflare-module" };
    const nuxt = await loadNuxt({
      cwd: root,
      dev: false,
      overrides: {
        ...(prerender
          ? {
              _generate: true,
              nitro,
              compatibilityDate: "2025-01-01",
              buildDir: join(root, ".nuxt"),
              experimental: { buildCache: false },
            }
          : { _prepare: true }),
        telemetry: false,
        modules: [nuxtDoctorModule],
      },
    });
    try {
      await buildNuxt(nuxt);
    } finally {
      await nuxt.close();
    }
    if (prerender) {
      expect(existsSync(join(root, ".output/public"))).toBe(true);
      expect(existsSync(join(root, ".output/server"))).toBe(false);
      writeFileSync(join(root, "wrangler.toml"), "name = 'x'");
    }
    const result = await runViteDoctor({
      root,
      framework: "nuxt",
      rules: requireEventRuntimeConfigInServer.meta.id,
      cache: false,
    });
    expect(result.project.nuxt?.manifest).toMatchObject({
      isCurrent: true,
      nitroPreset: prerender ? "cloudflare-module" : "node-server",
      nitroBuildPreset: undefined,
      nitroBuildStatic: prerender ? true : undefined,
    });
    expect(result.diagnostics.map(({ code, severity }) => ({ code, severity }))).toEqual(
      prerender ? [] : [{ code: "NITRO0008", severity: "warn" }],
    );
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

function nitroManifest(nitroBuildPreset: string, generatedAt = "2100-01-01T00:00:00.000Z") {
  return JSON.stringify({ generatedAt, appDir: "app", autoImports: [], nitroBuildPreset });
}

test.each([
  [
    "a recorded Cloudflare production preset with no source deployment hints",
    { ".nuxt/doctor.manifest.json": nitroManifest("cloudflare-module") },
    "warn",
  ],
  [
    "a recorded Cloudflare production preset overriding a source Node preset",
    {
      ".nuxt/doctor.manifest.json": nitroManifest("cloudflare-module"),
      "nuxt.config.ts": "export default defineNuxtConfig({ nitro: { preset: 'node-server' } })",
    },
    "warn",
  ],
  [
    "a recorded Node production preset with a Wrangler config",
    {
      ".nuxt/doctor.manifest.json": nitroManifest("node-server"),
      "wrangler.toml": "name = 'x'",
    },
    "quiet",
  ],
  [
    "a stale recorded Node production preset with a source Cloudflare preset",
    {
      ".nuxt/doctor.manifest.json": nitroManifest("node-server", "2000-01-01T00:00:00.000Z"),
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: 'cloudflare-module' } })",
    },
    "warn",
  ],
  [
    "a stale recorded static build with a source Cloudflare preset",
    {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: "2000-01-01T00:00:00.000Z",
        appDir: "app",
        autoImports: [],
        nitroBuildStatic: true,
      }),
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: 'cloudflare-module' } })",
    },
    "warn",
  ],
  [
    "a recorded static Cloudflare production preset with a Wrangler config",
    {
      ".nuxt/doctor.manifest.json": nitroManifest("cloudflare-pages-static"),
      "wrangler.toml": "name = 'x'",
    },
    "quiet",
  ],
  [
    "a static Cloudflare preset passed to a build command",
    {
      "package.json": JSON.stringify({
        scripts: { build: "nuxt build --preset=cloudflarePagesStatic" },
      }),
    },
    "quiet",
  ],
  ["a vercel.json", { "vercel.json": "{}" }, "quiet"],
  [
    "a node-server preset",
    { "nuxt.config.ts": "export default defineNuxtConfig({ nitro: { preset: 'node-server' } })" },
    "quiet",
  ],
  [
    "a vercel.json next to a wrangler.toml",
    { "vercel.json": "{}", "wrangler.toml": "name = 'x'" },
    "warn",
  ],
  [
    "a cloudflare preset",
    {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: 'cloudflare-module' } })",
      "vercel.json": "{}",
    },
    "warn",
  ],
  [
    "a vercel.json and a Cloudflare build script",
    {
      "vercel.json": "{}",
      "package.json": JSON.stringify({
        scripts: { "build:cloudflare": "NITRO_PRESET=cloudflare-module nuxt build" },
      }),
    },
    "warn",
  ],
  [
    "a node-server preset overridden by a Cloudflare build script",
    {
      "vercel.json": "{}",
      "nuxt.config.ts": "export default defineNuxtConfig({ nitro: { preset: 'node-server' } })",
      "package.json": JSON.stringify({
        scripts: { "build:cloudflare": "NITRO_PRESET=cloudflare-module nuxt build" },
      }),
    },
    "warn",
  ],
  [
    "a vercel.json and conflicting presets",
    {
      "vercel.json": "{}",
      "nuxt.config.ts": "export default defineNuxtConfig({ nitro: { preset: 'node-server' } })",
      "nitro.config.ts": "export default defineNitroConfig({ preset: 'cloudflare-module' })",
    },
    "warn",
  ],
  ["no deployment evidence", {}, "quiet"],
  [
    "a Cloudflare dependency",
    { "package.json": JSON.stringify({ devDependencies: { wrangler: "^4.0.0" } }) },
    "warn",
  ],
  [
    "a Wrangler deployment command chained after a build",
    {
      "package.json": JSON.stringify({
        scripts: { deploy: "nuxt build && pnpm dlx wrangler pages deploy" },
      }),
    },
    "warn",
  ],
  [
    "an edge preset passed to a build command",
    { "package.json": JSON.stringify({ scripts: { build: "nuxt build --preset='vercelEdge'" } }) },
    "warn",
  ],
  [
    "a conditional preset with no edge target",
    {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: process.env.PREVIEW ? undefined : 'netlify-static' } })",
    },
    "quiet",
  ],
  [
    "a conditional preset that names Cloudflare",
    {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: process.env.EDGE ? 'cloudflare-module' : 'node-server' } })",
    },
    "warn",
  ],
  [
    "a conditional preset that uses Nitro's camel-case spelling",
    {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: process.env.EDGE ? 'cloudflareModule' : 'node-server' } })",
    },
    "warn",
  ],
  [
    "an edge preset in a Nuxt production environment override",
    {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ nitro: { preset: 'node-server' }, $env: { production: { nitro: { preset: 'cloudflare-module' } } } })",
    },
    "warn",
  ],
  ...(
    [
      ["nuxt build --envName staging", "warn"],
      ["pnpm exec nuxi generate --envName='staging'", "quiet"],
      ["nuxt build --envName staging --prerender", "quiet"],
      ["nuxt build --prerender=true --envName staging", "quiet"],
      ["nuxt build --prerender=false --envName staging", "warn"],
      ["nuxt build --prerender --no-prerender --envName staging", "warn"],
      ["nuxt build --prerender --preset=cloudflare-module --envName staging", "quiet"],
      ["nuxt generate --envName staging && nuxt build --envName staging", "warn"],
      ["nuxt build --env-name=staging", "warn"],
      ["nuxt build --envName production", "quiet"],
      ["echo 'nuxt build --envName staging' && nuxt build", "quiet"],
    ] as const
  ).map(
    ([build, severity]) =>
      [
        `a Nuxt staging edge override with the build script ${build}`,
        {
          "nuxt.config.ts":
            "export default defineNuxtConfig({ nitro: { preset: 'node-server' }, $env: { staging: { nitro: { preset: 'cloudflare-module' } } } })",
          "package.json": JSON.stringify({ scripts: { build } }),
        },
        severity,
      ] as const,
  ),
  [
    "a Cloudflare HTTP storage driver, not a deployment preset",
    {
      "nitro.config.ts":
        "export default defineNitroConfig({ storage: { kv: { driver: 'cloudflare-kv-http' } } })",
    },
    "quiet",
  ],
  [
    "Cloudflare mentioned in manifest prose, not deployment settings",
    {
      "package.json": JSON.stringify({
        description: "Cloudflare API client",
        scripts: { build: "nuxt build", docs: "echo 'wrangler deploy'" },
      }),
    },
    "quiet",
  ],
] as const)(
  "handles useRuntimeConfig() without the event with %s",
  async (_name, files, severity) => {
    const result = await runRuleFixture({
      rule: requireEventRuntimeConfigInServer,
      framework: "nuxt",
      files: { ...files, "server/routes/tmdb/[...path].ts": proxyHandler },
    });
    expect(result.diagnostics.map((item) => item.severity)).toEqual(
      severity === "warn" ? ["warn"] : [],
    );
  },
);
