import { existsSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildNuxt, defineNuxtModule, loadNuxt } from "nuxt/kit";
import { join, resolve } from "pathe";
import { expect, test } from "vite-plus/test";
import {
  allDiagnostics,
  createRule,
  defineDoctorExtension,
  defineRulePack,
  runDoctor,
} from "../../../src/core/index.ts";
import {
  noBrowserGlobalInUniversalCode,
  noRouteMiddlewareApiSecurity,
} from "../../../src/rule-packs/nuxt/rules/nuxt.ts";
import { runNuxtManifestRuleFixture } from "../../../src/core/testkit.ts";
import nuxtDoctorModule, { writeManifest } from "../../../src/rule-packs/nuxt/module.ts";
import { noUndeclaredStorageMount } from "../../../src/rule-packs/nitro/index.ts";
import { runViteDoctor } from "../../../src/doctor.ts";
import { isNuxtManifestCurrent } from "../../../src/core/internal/runtime-graph.ts";
import { createRulesReport, createTextReport, explainRule } from "../../../src/core/index.ts";
import { nuxtDoctorExtensions, nuxtRulePacks } from "../../../src/rule-packs/nuxt/rules/index.ts";
import { createNuxtRuntimeEvidence } from "../../../src/rule-packs/nuxt/rules/nuxt/evidence.ts";
import { main } from "../../../src/cli.ts";
import { withFixture, writeFileManifest } from "./nuxt-modern-rules-fixture.ts";

test("Nuxt module writes evidence fields and text report shows evidence summary", async () => {
  await withFixture(
    {
      "app/pages/index.vue": `<template><div /></template>`,
      "server/api/user.ts": `export default defineEventHandler(() => ({ ok: true }))`,
    },
    {},
    async (root) => {
      await writeFileManifest(root, [], {
        pages: [{ path: "/", file: join(root, "app/pages/index.vue"), name: "index" }],
        prerenderRoutes: ["/"],
        buildManifest: {
          hasBuildManifest: true,
          chunks: [{ file: "entry.mjs", src: "app/pages/index.vue", isEntry: true }],
        },
        serverHandlers: [{ route: "/api/user", file: "server/api/user.ts", method: "GET" }],
      });
      const result = await runDoctor({
        root,
        framework: "nuxt",
        extensions: [defineDoctorExtension({ name: "fixture", rulePacks: [] })],
      });
      const report = createTextReport(result);

      expect(result.project.nuxt?.manifest?.evidence).toEqual({
        routeGraph: true,
        buildManifest: true,
        prerenderRoutes: 1,
        serverRoutes: 1,
      });
      expect(report).toContain(
        "Evidence used: manifest present, route graph present, build manifest present, 1 prerender routes, 1 server routes",
      );
      expect(report).toContain("Confidence mix: 0 proven, 0 probable, 0 source-only");
    },
  );
});

test("Nuxt module writes manifest source hook contributions", async () => {
  await withFixture({}, {}, async (root) => {
    const moduleRoot = join(root, "node_modules/fixture-module/runtime");
    const nuxt = {
      options: { rootDir: root, buildDir: ".nuxt", modules: [] },
      async callHook(name: string, payload: any[]) {
        if (name !== "doctor:extendSources") return;
        payload.push({
          module: "fixture-module",
          root: moduleRoot,
          packageDir: resolve(moduleRoot, ".."),
          include: ["**/*.{vue,ts}"],
          runtimeDirs: [moduleRoot],
        });
      },
    };

    await writeManifest(nuxt);

    const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
    expect(manifest.moduleSources).toEqual([
      {
        module: "fixture-module",
        root: moduleRoot,
        packageDir: resolve(moduleRoot, ".."),
        include: ["**/*.{vue,ts}"],
        runtimeDirs: [moduleRoot],
      },
    ]);
  });
});

test("Nuxt runtime evidence classifies setup, client, server, lifecycle, command, and unknown execution", async () => {
  const evidenceRule = createRule({
    meta: {
      id: "test/nuxt-runtime-evidence",
      title: "Nuxt runtime evidence",
      category: "architecture",
      severity: "info",
      requires: { script: true, nuxt: true },
    },
    create(ctx) {
      const evidence = createNuxtRuntimeEvidence(ctx);
      return {
        CallExpression(node: any) {
          if (!ctx.helpers.isCall(node, "mark")) return;
          ctx.report(
            allDiagnostics.DOC9999({
              why: `${node.arguments[0].value}: ${evidence.executionFor(node)}`,
              fix: "Inspect the Nuxt runtime evidence.",
            }),
            {
              ruleId: "test/nuxt-runtime-evidence",
              severity: "info",
              category: "architecture",
              file: ctx.file.path,
              range: ctx.range(node),
            },
          );
        },
      };
    },
  });

  const result = await runNuxtManifestRuleFixture(evidenceRule, {
    "app/pages/index.vue": `<script setup lang="ts">
mark('setup')
function handleClick() { mark('event') }
onMounted(() => mark('lifecycle'))
const commands = { open() { mark('command') } }
function helper() { mark('unrelated') }
</script>
<template><button @click="handleClick">Open</button></template>`,
    "server/api/user.ts": `export default defineEventHandler(() => mark('server'))`,
    "app/plugins/client.client.ts": `mark('client')`,
    "app/utils/evidence.ts": `function helper() { mark('unknown') }`,
  });

  expect(result.diagnostics.map((item) => item.message).sort()).toEqual([
    "client: client-only",
    "command: returned-command",
    "event: client-only",
    "lifecycle: client-only",
    "server: server-only",
    "setup: setup-time",
    "unknown: unknown",
    "unrelated: unknown",
  ]);
});

test("Nuxt Doctor rule payloads use JSON report helpers", () => {
  const rules = JSON.parse(createRulesReport(nuxtRulePacks(), "json"));
  expect(rules.rules.map((rule: any) => rule.pack)).toEqual(
    expect.arrayContaining([
      "vite-doctor/nitro",
      "vite-doctor/nuxt",
      "vite-doctor/nuxt-content",
      "vite-doctor/nuxt-ui",
      "vite-doctor/nuxt-scripts",
      "vite-doctor/vueuse",
      "vite-doctor/nuxt-image",
      "vite-doctor/nuxthub",
      "vite-doctor/nuxt-better-auth",
      "vite-doctor/docus",
    ]),
  );

  const explanation = JSON.parse(
    explainRule(nuxtRulePacks(), "nuxt/fetch/no-raw-fetch-in-setup", "json"),
  );
  expect(explanation.id).toBe("nuxt/fetch/no-raw-fetch-in-setup");
  expect(explainRule(nuxtRulePacks(), "nuxt/does-not-exist", "json")).toBe("");
});

test("explicit Nuxt module sources are scanned with module metadata", async () => {
  await withFixture(
    {
      "app/pages/index.vue": `<script setup>const ok = true</script>`,
      "node_modules/unscanned-module/runtime/Bad.vue": `<script setup>const width = window.innerWidth</script>`,
      "node_modules/fixture-module/runtime/Bad.vue": `<script setup>const width = window.innerWidth</script>`,
      "node_modules/fixture-module/runtime/useBad.ts": `export function useBad() { return window.innerWidth }`,
    },
    {},
    async (root) => {
      const moduleRoot = join(root, "node_modules/fixture-module/runtime");
      const moduleRule = createRule({
        meta: {
          id: "fixture/module-source",
          title: "Module source",
          category: "architecture",
          severity: "error",
          requires: { script: true, nuxt: true },
        },
        create(ctx) {
          return {
            Program() {
              if (!ctx.file.isModuleSource()) return;
              ctx.report(
                allDiagnostics.DOC9999({
                  why: `${ctx.file.moduleName}:${ctx.file.relativePath}`,
                  fix: "Inspect the module source fixture.",
                }),
                {
                  ruleId: "fixture/module-source",
                  severity: "error",
                  category: "architecture",
                  file: ctx.file.path,
                },
              );
            },
          };
        },
      });

      await writeFileManifest(root, [
        {
          module: "fixture-module",
          root: moduleRoot,
          packageDir: join(root, "node_modules/fixture-module"),
          include: ["**/*.{vue,ts}"],
        },
      ]);

      const result = await runDoctor({
        root,
        framework: "nuxt",
        extensions: [
          defineDoctorExtension({
            name: "fixture",
            rulePacks: [
              defineRulePack({
                name: "fixture",
                version: "0.0.0",
                rules: [moduleRule],
                presets: { recommended: ["fixture/module-source"] },
              }),
            ],
          }),
        ],
      });

      expect(result.diagnostics.map((item) => item.message).sort()).toEqual([
        "fixture-module:fixture-module:Bad.vue",
        "fixture-module:fixture-module:useBad.ts",
      ]);
      expect(result.diagnostics.some((item) => item.file.includes("unscanned-module"))).toBe(false);
    },
  );
});

test("default Nuxt scans do not traverse node_modules source", async () => {
  await withFixture(
    {
      "app/pages/index.vue": `<script setup>const ok = true</script>`,
      "node_modules/unscanned-module/runtime/Bad.vue": `<script setup>const width = window.innerWidth</script>`,
    },
    {},
    async (root) => {
      const result = await runDoctor({
        root,
        framework: "nuxt",
        extensions: [
          defineDoctorExtension({
            name: "fixture",
            rulePacks: [
              defineRulePack({
                name: "fixture",
                version: "0.0.0",
                rules: [noBrowserGlobalInUniversalCode],
                presets: {
                  recommended: ["nuxt/hydration/no-browser-global-in-universal-code"],
                },
              }),
            ],
          }),
        ],
      });

      expect(result.diagnostics).toHaveLength(0);
    },
  );
});

test("built-in Nuxt app rule packs skip explicit module sources", async () => {
  await withFixture(
    {
      "app/pages/index.vue": `<script setup>const ok = true</script>`,
      "node_modules/fixture-module/runtime/Bad.vue": `<script setup>const width = window.innerWidth</script>`,
    },
    {},
    async (root) => {
      await writeFileManifest(root, [
        {
          module: "fixture-module",
          root: join(root, "node_modules/fixture-module/runtime"),
          include: ["**/*.{vue,ts}"],
        },
      ]);

      const result = await runDoctor({
        root,
        framework: "nuxt",
        runtimeTarget: {
          nuxt: "4.0.0",
          nitro: "2.0.0",
          h3: "1.0.0",
          vue: "3.5.0",
          nuxtCompatibility: 4,
        },
        extensions: nuxtDoctorExtensions(),
      });

      expect(result.diagnostics).toHaveLength(0);
    },
  );
});

test("vite-doctor exits 1 for Nuxt errors and 0 for warnings unless max warnings is zero", async () => {
  await withFixture(
    {
      "app/pages/error.vue": `<script setup>const width = window.innerWidth</script>`,
      "app/pages/warn.vue": `<script setup>const theme = localStorage.getItem('theme')</script>`,
    },
    {},
    async (root) => {
      expect(
        await main([
          root,
          "--extends",
          "auto,nuxt/strict",
          "--rules",
          "nuxt/hydration/no-browser-global-in-universal-code",
        ]),
      ).toBe(1);
      expect(
        await main([root, "--rules", "nuxt/hydration/prefer-usecookie-for-initial-client-state"]),
      ).toBe(0);
      expect(
        await main([
          root,
          "--rules",
          "nuxt/hydration/prefer-usecookie-for-initial-client-state",
          "--max-warnings",
          "0",
        ]),
      ).toBe(1);
    },
  );
}, 30000);

test("vite-doctor stores Nuxt cache inside the Nuxt build directory", async () => {
  await withFixture(
    {
      "app/pages/index.vue": `<script setup>const width = window.innerWidth</script>`,
    },
    {},
    async (root) => {
      await main([root, "--rules", "nuxt/hydration/no-browser-global-in-universal-code"]);

      expect(existsSync(join(root, ".nuxt/cache/doctor"))).toBe(true);
      expect(existsSync(join(root, ".vite-doctor"))).toBe(false);
      expect(existsSync(join(root, ".vue-doctor"))).toBe(false);
    },
  );
}, 30000);

test.each([true, false])(
  "Nuxt manifest preserves layer alias directories and setting: %s",
  async (localLayerAliases) => {
    await withFixture({}, {}, async (root) => {
      const layerRoot = join(root, "layers/admin");
      await writeManifest({
        options: {
          rootDir: root,
          buildDir: ".nuxt",
          modules: [],
          experimental: { localLayerAliases },
          _layers: [
            {
              cwd: layerRoot,
              config: {
                rootDir: layerRoot,
                srcDir: join(layerRoot, "src"),
                dir: { middleware: "guards" },
                serverDir: join(layerRoot, "backend"),
              },
            },
          ],
        },
        async callHook() {},
      });
      const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
      expect(manifest.localLayerAliases).toBe(localLayerAliases);
      expect(manifest.layers[0]).toMatchObject({
        root: layerRoot,
        srcDir: join(layerRoot, "src"),
        appMiddlewareDir: join(layerRoot, "src/guards"),
        serverDir: join(layerRoot, "backend"),
      });
    });
  },
);

test.each([undefined, "2000-01-01T00:00:00.000Z"])(
  "ignores stale registered handlers with timestamp %s",
  async (generatedAt) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "nuxt.config.ts": "export default defineNuxtConfig({})",
      "app/middleware/auth.ts":
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      "server/handlers/data.ts": "export default defineEventHandler(() => ({}))",
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt,
        serverHandlers: [{ file: "server/handlers/data.ts", route: "/api/account" }],
      }),
    });
    expect(result.diagnostics).toHaveLength(0);
  },
);

test("session lookup alone does not protect a sensitive handler", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts":
      "export default defineEventHandler(async event => { const session = await getUserSession(event); return { private: true } })",
  });
  expect(result.diagnostics).toHaveLength(1);
});

test.each([
  "import { requireAuth } from './auth'; export default defineEventHandler(() => ({ private: true }))",
  "export default defineEventHandler(() => { /* requireAuth(event) */ return { private: true } })",
  "export default defineEventHandler(event => { const unused = () => requireAuth(event); return { private: true } })",
  "export default defineEventHandler(() => ({ note: 'requireAuth(event)' }))",
])("unused guard references do not protect a sensitive handler: %s", async (handler) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts": handler,
  });
  expect(result.diagnostics).toHaveLength(1);
});

test.each([
  "",
  "import { toWebRequest } from 'h3';",
  "import { toWebRequest } from '#imports';",
  "import { toWebRequest as toRequest } from 'h3';",
  "function unrelated() { var toWebRequest = () => new Request('https://example.com') }",
  "if (true) { const toWebRequest = () => new Request('https://example.com') }",
])(
  "standard auth provider catch-all delegates authorization to the provider: %s",
  async (converter) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "app/middleware/auth.ts":
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      "server/api/auth/[...all].ts": `${converter} import { auth } from '../../utils/auth'; export default defineEventHandler(event => auth.handler(${converter.includes("as toRequest") ? "toRequest" : "toWebRequest"}(event)))`,
      "server/utils/auth.ts":
        "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
    });
    expect(result.diagnostics).toHaveLength(0);
  },
);

test("provider catch-all permits setup before terminal delegation", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import { auth } from '../../utils/auth'; export default defineEventHandler(event => { setHeader(event, 'x-auth', 'yes'); return auth.handler(toWebRequest(event)) })",
    "server/utils/auth.ts":
      "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
  });
  expect(result.diagnostics).toHaveLength(0);
});

test("provider catch-all accepts the H3 eventHandler wrapper", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import { eventHandler } from 'h3'; import { auth } from '../../utils/auth'; export default eventHandler(event => auth.handler(toWebRequest(event)))",
    "server/utils/auth.ts":
      "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
  });
  expect(result.diagnostics).toHaveLength(0);
});

test("provider catch-all accepts Nuxt's auto-imported eventHandler wrapper", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import { auth } from '../../utils/auth'; export default eventHandler(event => auth.handler(toWebRequest(event)))",
    "server/utils/auth.ts":
      "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
  });
  expect(result.diagnostics).toHaveLength(0);
});

test.each([
  "function eventHandler(callback) { return callback };",
  "import { eventHandler } from './unrelated';",
  "if (true) { var eventHandler = callback => callback }",
  "for (var eventHandler of []) {}",
  "try { var eventHandler = callback => callback } catch {}",
])("provider catch-all does not trust an unrelated eventHandler binding: %s", async (binding) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts": `${binding} import { auth } from '../../utils/auth'; export default eventHandler(event => auth.handler(toWebRequest(event)))`,
    "server/utils/auth.ts":
      "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test.each([
  ...[
    "if (true) { var toWebRequest = () => new Request('https://example.com') }",
    "for (var toWebRequest of []) {}",
    "try { var toWebRequest = () => new Request('https://example.com') } catch {}",
  ].map(
    (declaration) =>
      `import { auth } from '../../utils/auth'; ${declaration}; export default defineEventHandler(event => auth.handler(toWebRequest(event)))`,
  ),
  "import { auth } from '../../utils/auth'; export default defineEventHandler(function toWebRequest(event) { return auth.handler(toWebRequest(event)) })",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(event => { const toWebRequest = customConverter; return auth.handler(toWebRequest(event)) })",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(event => { const { toWebRequest } = customConverters; return auth.handler(toWebRequest(event)) })",
  "import { auth } from '../../utils/auth'; import { toWebRequest as toRequest } from 'h3'; export default defineEventHandler(event => { const toRequest = customConverter; return auth.handler(toRequest(event)) })",
  "import { auth } from '../../utils/auth'; export default defineEventHandler((event, toWebRequest) => auth.handler(toWebRequest(event)))",
  "import { auth } from '../../utils/auth'; const toWebRequest = () => new Request('https://example.com'); export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
  "import { auth } from '../../utils/auth'; import { toWebRequest } from './unrelated'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
  "import { auth } from '../../utils/auth'; function toWebRequest() { return new Request('https://example.com') }; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(toWebRequest => auth.handler(toWebRequest(toWebRequest)))",
  "const auth = { handler: () => ({ private: true }) }; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
  "import { auth } from './unrelated'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(event => auth.handler())",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(event => auth.handler(toWebRequest(other)))",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(auth => auth.handler(toWebRequest(auth)))",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(event => { const auth = { handler() {} }; return auth.handler(toWebRequest(event)) })",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(event => { const { auth } = { auth: { handler() {} } }; return auth.handler(toWebRequest(event)) })",
  "import { auth } from '../../utils/auth'; export default defineEventHandler(function auth(event) { return auth.handler(toWebRequest(event)) })",
])(
  "provider-shaped calls without provenance or request delegation remain sensitive: %s",
  async (handler) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "app/middleware/auth.ts":
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      "server/api/auth/[...all].ts": handler,
      "server/api/auth/unrelated.ts": "export const auth = { handler: () => ({ private: true }) }",
      "server/utils/auth.ts":
        "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
    });
    expect(
      result.diagnostics.some((item) => item.file.endsWith("server/api/auth/[...all].ts")),
    ).toBe(true);
  },
);

test.each(["~/utils/auth", "@/utils/auth", "~~/app/utils/auth", "@@/app/utils/auth"])(
  "auth providers resolve Nuxt alias %s",
  async (source) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "app/middleware/auth.ts":
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      "server/api/auth/[...all].ts": `import { auth } from '${source}'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))`,
      "app/utils/auth.ts":
        "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
    });
    expect(result.diagnostics).toHaveLength(0);
  },
);

test.each([true, false])("aliased auth providers require provenance: %s", async (supported) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import { auth } from '~/utils/auth'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
    "custom/utils/auth.ts": supported
      ? "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})"
      : "export const auth = { handler: () => ({ private: true }) }",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: new Date().toISOString(),
      nuxtVersion: "4",
      vueVersion: "3.5",
      appDir: "app",
      aliases: { "~": "custom" },
    }),
  });
  expect(result.diagnostics).toHaveLength(supported ? 0 : 1);
});

test.each([
  ["auth/register.post.ts", "delete", 1],
  ["auth/register.ts", "post", 0],
  ["auth/register.get.ts", "post", 0],
  ["auth/register.post.ts", undefined, 1],
])("registered auth handler %s uses registration method %s", async (file, method, count) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts": `export default defineNuxtRouteMiddleware(() => navigateTo('/login'))`,
    [`server/handlers/${file}`]: `export default defineEventHandler(() => ({}))`,
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: new Date().toISOString(),
      appDir: "app",
      serverHandlers: [{ file: `server/handlers/${file}`, route: "/api/auth/register", method }],
    }),
  });
  expect(result.diagnostics).toHaveLength(count);
});

test.each([
  [
    "const handler = defineEventHandler(async event => { await requireAuth(event) }); export default handler",
    0,
  ],
  [
    "const handler = eventHandler(event => requireAuth(event)); const alias = handler; export default alias",
    0,
  ],
  ["const handler = defineEventHandler(() => ({})); export default handler", 1],
  ["const handler = alias; const alias = handler; export default handler", 1],
  [
    "let handler = defineEventHandler(event => requireAuth(event)); handler = defineEventHandler(() => ({})); export default handler",
    1,
  ],
])("exported handler bindings preserve guard coverage: %s", async (source, count) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts": `export default defineNuxtRouteMiddleware(() => navigateTo('/login'))`,
    "server/api/account.get.ts": source,
  });
  expect(result.diagnostics).toHaveLength(count);
});

test.each([
  ["import { betterAuth } from 'better-auth'; export default betterAuth({})", 0],
  ["import { betterAuth as createAuth } from 'better-auth'; export default createAuth({})", 0],
  [
    "import { betterAuth } from 'better-auth'; const instance = betterAuth({}); export default instance",
    0,
  ],
  ["const betterAuth = () => ({}); export default betterAuth({})", 1],
  ["export default { handler: request => request }", 1],
])("default provider imports require Better Auth provenance: %s", async (provider, count) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import auth from '#auth'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
    "app/utils/auth.ts": provider,
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      aliases: { "#auth": "app/utils/auth.ts" },
    }),
  });
  expect(result.diagnostics).toHaveLength(count);
});

test.each(["ts", "js", "mts", "mjs", "cts", "cjs"])(
  "auth providers resolve directory index.%s with provenance",
  async (extension) => {
    for (const supported of [true, false]) {
      const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
        "app/middleware/auth.ts":
          "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
        "server/api/auth/[...all].ts":
          "import { auth } from '~/utils/auth'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
        [`app/utils/auth/index.${extension}`]: supported
          ? "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})"
          : "export const auth = { handler: () => ({ private: true }) }",
      });
      expect(result.diagnostics).toHaveLength(supported ? 0 : 1);
    }
  },
);

test.each([
  ["const auth = betterAuth({}); export { auth }", 0],
  ["const instance = betterAuth({}); export { instance as auth }", 0],
  ["const auth = { handler: () => ({}) }; export { auth }", 1],
  ["const auth = betterAuth({}); export { auth } from './other'", 1],
  ["const auth = betterAuth({}); export type { auth }", 1],
])("provider export lists require local provenance: %s", async (provider, count) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import { auth } from '~/utils/auth'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
    "app/utils/auth.ts": `import { betterAuth } from 'better-auth'; ${provider}`,
  });
  expect(result.diagnostics).toHaveLength(count);
});

test.each([
  ["export { auth } from './server'", "export const auth = betterAuth({})", 0],
  ["export * from './server'", "export const auth = betterAuth({})", 0],
  ["export * from './server'", "export const auth = { handler: () => ({}) }", 1],
  ["export * from './server'", "const auth = betterAuth({})", 1],
  ["export { instance as auth } from './server'", "export const instance = betterAuth({})", 0],
  ["export { auth } from './server'", "export const auth = { handler: () => ({}) }", 1],
  ["export { auth } from './server'", "const auth = betterAuth({})", 1],
  ["import { auth } from './server'; export { auth }", "export const auth = betterAuth({})", 0],
  [
    "import { instance as auth } from './server'; export { auth }",
    "export const instance = betterAuth({})",
    0,
  ],
  [
    "import { auth } from './server'; export { auth }",
    "export const auth = { handler: () => ({}) }",
    1,
  ],
  ["export { auth } from './auth'", "export { auth } from './index'", 1],
])("provider re-exports require exported provenance: %s", async (barrel, provider, count) => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/auth/[...all].ts":
      "import { auth } from '~/utils/auth'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
    "app/utils/auth/index.ts": barrel,
    "app/utils/auth/server.ts": `import { betterAuth } from 'better-auth'; ${provider}`,
  });
  expect(result.diagnostics).toHaveLength(count);
});

test.each([
  [2, "rollup:before", "build:config"],
  [3, "build:config", "rollup:before"],
])(
  "Nuxt module captures and refreshes Nitro %i's resolved handlers",
  async (majorVersion, buildHook, otherHook) => {
    await withFixture({}, {}, async (root) => {
      const hooks = new Map<string, (payload?: any) => unknown>();
      const nitroHooks = new Map<string, () => unknown>();
      const nuxt = {
        _version: "4.5.1",
        options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
        hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
        async callHook() {},
      };
      await nuxtDoctorModule({}, nuxt as any);
      const nitro = {
        meta: { majorVersion },
        options: {
          dev: false,
          preset: "node-server",
          handlers: [{ handler: join(root, "custom/account.ts"), route: "/api/account" }],
        },
        scannedHandlers: [
          {
            handler: join(root, "layer/profile.ts"),
            route: "/api/profile",
            method: "get",
            env: "prod",
          },
          { handler: join(root, "layer/debug.ts"), route: "/api/admin", env: "dev" },
          { handler: join(root, "layer/guard.ts"), middleware: true, env: ["prod", "prerender"] },
        ],
        hooks: { hook: (name: string, callback: () => unknown) => nitroHooks.set(name, callback) },
      };
      await hooks.get("nitro:init")!(nitro);
      const readManifest = () =>
        JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
      expect(readManifest().nitroBuildPreset).toBeUndefined();
      expect(readManifest().resolvedServerHandlers).toEqual([
        { file: "layer/profile.ts", route: "/api/profile", method: "get" },
        { file: "layer/guard.ts", middleware: true },
        { file: "custom/account.ts", route: "/api/account" },
      ]);
      nitro.scannedHandlers = [];
      await nitroHooks.get("compiled")!();
      await hooks.get("prepare:types")!();
      expect(readManifest().nitroBuildPreset).toBe("node-server");
      expect(readManifest().resolvedServerHandlers).toEqual([
        { file: "custom/account.ts", route: "/api/account" },
      ]);
      nitro.options.handlers = [];
      expect(nitroHooks.has(otherHook)).toBe(false);
      await nitroHooks.get(buildHook)!();
      expect(readManifest().resolvedServerHandlers).toEqual([]);
    });
  },
);

test.each([
  "unguarded",
  "guarded",
  "scoped-guard",
  "matching-scope",
  "method-guard",
  "matching-method",
  "empty",
])("NUXT0037 uses resolved layer handlers and middleware: %s", async (state) => {
  const handler = "layers/admin/backend/api/account.ts";
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    [handler]: "export default defineEventHandler(() => ({ private: true }))",
    "layers/admin/backend/api/health.ts": "export default defineEventHandler(() => 'ok')",
    "layers/admin/backend/middleware/auth.ts":
      "export default defineEventHandler(event => requireUserSession(event))",
    "server/api/profile.ts": "export default defineEventHandler(() => ({ ignored: true }))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      layers: [{ root: "layers/admin", serverDir: "layers/admin/backend", priority: 0 }],
      resolvedServerHandlers:
        state === "empty"
          ? []
          : [
              {
                file: handler,
                route: "/api/account",
                method: state === "matching-method" ? "get" : undefined,
              },
              { file: "layers/admin/backend/api/health.ts", route: "/api/health" },
              ...(state === "unguarded"
                ? []
                : [
                    {
                      file: "layers/admin/backend/middleware/auth.ts",
                      middleware: true,
                      route:
                        state === "scoped-guard"
                          ? "/api/admin/**"
                          : state === "matching-scope"
                            ? "/api/**"
                            : undefined,
                      method:
                        state === "method-guard"
                          ? "post"
                          : state === "matching-method"
                            ? "get"
                            : undefined,
                    },
                  ]),
            ],
    }),
  });
  expect(result.diagnostics).toHaveLength(
    ["guarded", "matching-scope", "matching-method", "empty"].includes(state) ? 0 : 1,
  );
  if (result.diagnostics.length)
    expect(result.diagnostics[0]!.related?.map((item) => item.file)).toEqual([
      expect.stringContaining(handler),
    ]);
});

test("NUXT0037 finds auto-registered layer middleware with a stale manifest", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "nuxt.config.ts": "export default defineNuxtConfig({})",
    "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
    "layers/old/app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2000-01-01T00:00:00.000Z",
      appDir: "layers/old/app",
      layers: [
        {
          root: "layers/old",
          srcDir: "layers/old/app",
          appMiddlewareDir: "layers/old/app/middleware",
          priority: 0,
        },
      ],
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test("NUXT0037 keeps configured middleware when only server inventory is stale", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "src/guards/auth.ts": "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      appDir: "src",
      layers: [{ root: ".", srcDir: "src", appMiddlewareDir: "src/guards", priority: 0 }],
      serverInventory: { server: [] },
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test("NUXT0037 discovers configured source and middleware directories without a manifest", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "nuxt.config.ts":
      "export default defineNuxtConfig({ srcDir: 'src', dir: { middleware: 'guards' } })",
    "src/guards/auth.ts": "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test("NUXT0037 discovers auto-registered layer handlers without a manifest", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "layers/admin/server/api/account.get.ts":
      "export default defineEventHandler(() => ({ private: true }))",
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test("NUXT0037 uses root middleware when a layer app directory has no effective contents", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "layers/admin/app/router.options.ts": "export default {}",
    "layers/admin/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "layers/admin/server/api/account.get.ts":
      "export default defineEventHandler(() => ({ private: true }))",
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test("NUXT0037 does not report a handler a layer ships in node_modules without a resolved route", async () => {
  const handler = "export default defineEventHandler(() => ({ private: true }))";
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts": handler,
    "node_modules/auth-kit/server/api/session.get.ts": handler,
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      layers: [
        { root: ".", priority: 0 },
        { root: "node_modules/auth-kit", priority: 1 },
      ],
    }),
  });
  expect(result.diagnostics.map((diagnostic) => diagnostic.file)).toEqual([
    expect.stringContaining("server/api/account.get.ts"),
  ]);
});

test("NUXT0037 ignores unrelated middleware options without a manifest", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "nuxt.config.ts":
      "export default defineNuxtConfig({ nitro: { handlers: [{ handler: './guard', middleware: true }] } })",
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test.each([
  "const source = 'src'; export default defineNuxtConfig({ srcDir: source })",
  "export default defineNuxtConfig({ serverDir: 'backend' })",
])(
  "NUXT0037 records an evidence gap for unresolved config without a manifest: %s",
  async (config) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "nuxt.config.ts": config,
      "app/middleware/auth.ts":
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
    });
    expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(
      0,
    );
    expect(
      result.project.evidenceGaps?.some(
        (gap) => gap.source === "vite-doctor/nuxt-middleware-api-security",
      ),
    ).toBe(true);
  },
);

test.each([
  ["identifier keys", "srcDir: 'src'", "middleware"],
  ["quoted keys", '"srcDir": "src", dir: { "middleware": "guards" }', "guards"],
])(
  "NUXT0037 finds the current root source directory after config changes with %s",
  async (_label, config, middlewareDir) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "nuxt.config.ts": `export default defineNuxtConfig({ ${config} })`,
      [`src/${middlewareDir}/auth.ts`]:
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: "2000-01-01T00:00:00.000Z",
        appDir: "layers/old/app",
        layers: [{ root: "layers/old", srcDir: "layers/old/app", priority: 0 }],
      }),
    });
    expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(
      1,
    );
  },
);

test("NUXT0037 ignores stale registered handlers when server inventory changes", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/handlers/account.ts": "export default defineEventHandler(() => ({ private: true }))",
    "server/api/health.ts": "export default defineEventHandler(() => 'ok')",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      serverInventory: { server: [] },
      serverHandlers: [{ file: "server/handlers/account.ts", route: "/api/account" }],
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(0);
});

test("NUXT0037 finds new layer handlers when resolved server inventory is stale", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "layers/admin/backend/api/account.get.ts":
      "export default defineEventHandler(() => ({ private: true }))",
    "layers/admin/backend/api/health.get.ts":
      "export default defineEventHandler(() => ({ public: true }))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      layers: [{ root: "layers/admin", serverDir: "layers/admin/backend", priority: 0 }],
      serverInventory: { "layers/admin/backend": [] },
      resolvedServerHandlers: [],
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
  expect(result.diagnostics[0]?.file).toContain("account.get.ts");
});

test("NUXT0037 finds new root handlers under a configured serverDir", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "backend/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      layers: [{ root: ".", serverDir: "backend", priority: 0 }],
      serverInventory: { backend: [] },
      resolvedServerHandlers: [],
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
  expect(result.diagnostics[0]?.file).toContain("account.get.ts");
});

test.each(["login.post.ts", "sign-in.post.ts", "signin.post.ts", "callback.get.ts"])(
  "NUXT0037 ignores public layer endpoint %s when resolved server inventory is stale",
  async (endpoint) => {
    const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
      "app/middleware/auth.ts":
        "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
      [`layers/admin/backend/api/auth/${endpoint}`]:
        "export default defineEventHandler(() => ({ public: true }))",
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: "2100-01-01T00:00:00.000Z",
        layers: [{ root: "layers/admin", serverDir: "layers/admin/backend", priority: 0 }],
        serverInventory: { "layers/admin/backend": [] },
        resolvedServerHandlers: [],
      }),
    });
    expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(
      0,
    );
  },
);

test("NUXT0037 records an evidence gap for nonliteral changed middleware configuration", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "nuxt.config.ts": "const source = 'src'; export default defineNuxtConfig({ srcDir: source })",
    "src/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.get.ts": "export default defineEventHandler(() => ({ private: true }))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2000-01-01T00:00:00.000Z",
      appDir: "app",
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(0);
  expect(
    result.project.evidenceGaps?.some(
      (gap) => gap.source === "vite-doctor/nuxt-middleware-api-security",
    ),
  ).toBe(true);
});

test("NUXT0037 requires fresh evidence when changed config moves the server directory", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "nuxt.config.ts": "export default defineNuxtConfig({ serverDir: 'backend' })",
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "backend/api/account.ts": "export default defineEventHandler(() => ({ private: true }))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2000-01-01T00:00:00.000Z",
      appDir: "app",
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(0);
  expect(
    result.project.evidenceGaps?.some(
      (gap) => gap.source === "vite-doctor/nuxt-middleware-api-security",
    ),
  ).toBe(true);
});

test("NUXT0037 does not treat differently cased methods as matching constraints", async () => {
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/account.ts": "export default defineEventHandler(() => ({ private: true }))",
    "server/middleware/auth.ts":
      "export default defineEventHandler(event => requireUserSession(event))",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      resolvedServerHandlers: [
        { file: "server/api/account.ts", route: "/api/account", method: "GET" },
        { file: "server/middleware/auth.ts", middleware: true, method: "get" },
      ],
    }),
  });
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037")).toHaveLength(1);
});

test.each([true, false])("provider aliases follow localLayerAliases: %s", async (enabled) => {
  const handler = "layers/admin/server/api/auth/[...all].ts";
  const result = await runNuxtManifestRuleFixture(noRouteMiddlewareApiSecurity, {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    [handler]:
      "import { auth } from '~/utils/auth'; export default defineEventHandler(event => auth.handler(toWebRequest(event)))",
    "layers/admin/app/utils/auth.ts":
      "import { betterAuth } from 'better-auth'; export const auth = betterAuth({})",
    ".nuxt/doctor.manifest.json": JSON.stringify({
      generatedAt: "2100-01-01T00:00:00.000Z",
      localLayerAliases: enabled,
      layers: [{ root: "layers/admin", srcDir: "layers/admin/app", priority: 0 }],
      resolvedServerHandlers: [{ file: handler, route: "/api/auth/**" }],
    }),
  });
  expect(result.diagnostics).toHaveLength(enabled ? 0 : 1);
});

test("Nuxt captures cached wildcard overlaps and nested cache exclusions", async () => {
  await withFixture({}, {}, async (root) => {
    const hooks = new Map<string, (payload?: any) => unknown>();
    const nuxt = {
      _version: "4.5.1",
      options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
      hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
      async callHook() {},
    };
    await nuxtDoctorModule({}, nuxt as any);
    await hooks.get("nitro:init")!({
      options: {
        handlers: [{ handler: join(root, "custom/entry.ts"), route: "/api/**", method: "get" }],
        routeRules: {
          "/api/account": { cache: { maxAge: 60 } },
          "/api/admin/**": { cache: { maxAge: 60 } },
          "/api/admin/settings": { cache: false },
          "/api/profile": { cache: false },
          "/outside/account": { cache: { maxAge: 60 } },
        },
      },
      scannedHandlers: [],
      hooks: { hook() {} },
    });
    const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
    expect(manifest.resolvedServerHandlers.map((handler: any) => handler.route)).toEqual([
      "/api/account",
      "/api/admin/settings",
      "/api/admin/**",
      "/api/**",
    ]);
    expect(manifest.resolvedServerHandlers.every((handler: any) => handler.method === "get")).toBe(
      true,
    );
  });
});

test("Nuxt keeps Nitro's order for overlapping cached wildcards after the rules change", async () => {
  await withFixture({}, {}, async (root) => {
    const hooks = new Map<string, (payload?: any) => unknown>();
    const nitroHooks = new Map<string, () => unknown>();
    await nuxtDoctorModule({}, {
      _version: "4.5.1",
      options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
      hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
      async callHook() {},
    } as any);
    const cache = { maxAge: 60 };
    const nitro = {
      options: {
        preset: "node-server",
        handlers: [
          { handler: join(root, "log.ts"), route: "/docs/**", middleware: true },
          { handler: join(root, "dev.ts"), route: "/docs/**", env: "dev" },
          { handler: join(root, "exact.ts"), route: "/docs/exact" },
          { handler: join(root, "guide.ts"), route: "/docs/guide/**" },
          { handler: join(root, "all.ts"), route: "/**:slug" },
          { handler: join(root, "late.ts"), route: "/docs/api/**" },
        ],
        routeRules: {
          "/docs/api/v1/**": { cache },
          "/docs/**": { cache },
          "/docs/api/v1/users": { redirect: "/users" },
          "/docs/guide/start": {},
          "/docs/exact": { cache },
          "/docs/api/**:page": { cache },
          "/docs/api/list": { cache },
          "/docsearch": { redirect: "/search" },
        } as Record<string, object>,
      },
      scannedHandlers: [],
      hooks: { hook: (name: string, callback: () => unknown) => nitroHooks.set(name, callback) },
    };
    const handlers = () =>
      JSON.parse(
        readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"),
      ).resolvedServerHandlers.map((handler: any) => [handler.route, handler.file]);
    await hooks.get("nitro:init")!(nitro);
    expect(handlers()).toEqual([
      ["/docs/**", "log.ts"],
      ["/docs/exact", "exact.ts"],
      ["/docs/guide/start", "guide.ts"],
      ["/docs/guide/**", "guide.ts"],
      ["/docs/api/v1/users", "all.ts"],
      ["/docs/api/v1/**", "all.ts"],
      ["/docs/api/list", "all.ts"],
      ["/docs/api/**:page", "all.ts"],
      ["/docs/**", "all.ts"],
      ["/**:slug", "all.ts"],
      ["/docs/api/**", "late.ts"],
    ]);

    nitro.options.routeRules = { "/docs/api/list": { cache }, "/docs/guide/start": {} };
    await nitroHooks.get("compiled")!();
    expect(handlers()).toEqual([
      ["/docs/**", "log.ts"],
      ["/docs/exact", "exact.ts"],
      ["/docs/guide/**", "guide.ts"],
      ["/docs/api/list", "all.ts"],
      ["/**:slug", "all.ts"],
      ["/docs/api/**", "late.ts"],
    ]);
  });
});

test("Nuxt resolves Nitro handlers and plugins with the aliases set at each build", async () => {
  await withFixture(
    {
      "one/api/user.ts": "export default defineEventHandler(() => 1)",
      "one/plugin.ts": "export default defineNitroPlugin(() => {})",
      "two/api/user.ts": "export default defineEventHandler(() => 2)",
      "two/plugin.ts": "export default defineNitroPlugin(() => {})",
    },
    {},
    async (root) => {
      const hooks = new Map<string, (payload?: any) => unknown>();
      const nitroHooks = new Map<string, () => unknown>();
      await nuxtDoctorModule({}, {
        _version: "4.5.1",
        options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
        hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
        async callHook() {},
      } as any);
      const alias: Record<string, string> = {
        "#api": "#feature/api",
        "#feature": join(root, "one"),
      };
      const nitro = {
        options: {
          alias,
          handlers: [
            { handler: "#api/user.ts", route: "/user" },
            { handler: "#feature/api/user.ts", route: "/feature" },
          ],
          plugins: ["#feature/plugin.ts"],
        },
        scannedHandlers: [],
        hooks: { hook: (name: string, callback: () => unknown) => nitroHooks.set(name, callback) },
      };
      const captured = () => {
        const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
        return [
          ...manifest.resolvedServerHandlers.map((handler: any) => handler.file),
          ...manifest.nitroPlugins.map((file: string) => resolve(root, file)),
        ];
      };
      await hooks.get("nitro:init")!(nitro);
      expect(captured()).toEqual([
        "one/api/user.ts",
        "one/api/user.ts",
        join(root, "one/plugin.ts"),
      ]);
      expect(nitro.options.alias).toBe(alias);
      expect(Object.entries(alias)).toEqual([
        ["#api", "#feature/api"],
        ["#feature", join(root, "one")],
      ]);

      alias["#feature"] = join(root, "two");
      await nitroHooks.get("compiled")!();
      expect(captured()).toEqual([
        "two/api/user.ts",
        "two/api/user.ts",
        join(root, "two/plugin.ts"),
      ]);
    },
  );
});

test("Nuxt expands cached routes using the first registered wildcard handler", async () => {
  await withFixture({}, {}, async (root) => {
    const hooks = new Map<string, (payload?: any) => unknown>();
    await nuxtDoctorModule({}, {
      _version: "4.5.1",
      options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
      hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
      async callHook() {},
    } as any);
    await hooks.get("nitro:init")!({
      options: {
        handlers: [
          { handler: join(root, "custom/generic.ts"), route: "/api/**" },
          { handler: join(root, "custom/admin.ts"), route: "/api/admin/**" },
        ],
        routeRules: { "/api/admin/account": { cache: { maxAge: 60 } } },
      },
      scannedHandlers: [],
      hooks: { hook() {} },
    });
    const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
    expect(
      manifest.resolvedServerHandlers.find((handler: any) => handler.route === "/api/admin/account")
        ?.file,
    ).toBe("custom/generic.ts");
  });
});

test.each([
  "data-only",
  "delegated",
  "generated",
  "direct mount",
  "dynamic key",
  "imported config",
])("Nuxt prepare records only virtual plugin assessments (%s)", async (kind) => {
  await withFixture(
    {
      "nuxt.config.ts": "export default {}",
      "server/api/content.ts":
        "export default defineEventHandler(() => useStorage('content').getKeys())",
      "runtime/storage.mjs": "export default () => useStorage().mount('content', {})",
      "runtime/evlog.config.mjs": "export default {}",
    },
    {},
    async (root) => {
      rmSync(join(root, "node_modules"), { recursive: true });
      symlinkSync(
        fileURLToPath(new URL("../../../node_modules", import.meta.url)),
        join(root, "node_modules"),
        "junction",
      );
      const cwd = process.cwd();
      let nuxt: Awaited<ReturnType<typeof loadNuxt>> | undefined;
      const secret = "doctor-virtual-plugin-server-only-placeholder";
      const absolute = join(root, ".nuxt/virtual/startup.mjs");
      const fallback = join(root, ".nuxt/virtual/fallback.mjs");
      const complete = kind === "data-only";
      const importedConfig = kind === "imported config";
      const hasStartup = !complete && !importedConfig;
      let generatorCalled = false;
      const register = defineNuxtModule({
        setup(_options, app) {
          app.hook("nitro:init", (nitro) => {
            nitro.options.plugins.push(absolute, fallback, "#addon/./config", "#evlog/config");
            nitro.options.virtual[absolute] =
              `globalThis.config = ${JSON.stringify({ secret })}\nexport default function evlogConfig() {}`;
            nitro.options.virtual["./.nuxt/virtual/fallback.mjs"] = "export default () => {}";
            nitro.options.virtual["#addon/./config"] = "export default function config() {}";
            nitro.options.virtual["#addon/config"] =
              "export default () => useStorage().mount('content', {})";
            nitro.options.virtual["#evlog/config"] =
              'globalThis[Symbol.for("evlog.config.file")] = undefined;\nexport default function evlogConfig() {}';
            if (hasStartup) nitro.options.plugins.push("#startup");
            if (kind === "delegated") {
              nitro.options.virtual["#startup"] =
                `export { default } from ${JSON.stringify(join(root, "runtime/storage.mjs"))}`;
            } else if (kind === "generated") {
              nitro.options.virtual["#startup"] = () => {
                generatorCalled = true;
                return "export default () => {}";
              };
            } else if (kind === "direct mount") {
              nitro.options.virtual["#startup"] = nitro.options.virtual["#addon/config"];
            } else if (kind === "dynamic key") {
              nitro.options.virtual["#startup"] =
                "globalThis[Symbol.for(getKey())] = undefined;\nexport default () => {}";
            } else if (kind === "imported config") {
              nitro.options.virtual["#evlog/config"] =
                `import config from ${JSON.stringify(join(root, "runtime/evlog.config.mjs"))};\n` +
                'globalThis[Symbol.for("evlog.config.file")] = config;\nexport default function evlogConfig() {}';
            }
          });
        },
      });
      try {
        process.chdir(root);
        nuxt = await loadNuxt({
          cwd: root,
          overrides: { _prepare: true, telemetry: false, modules: [nuxtDoctorModule, register] },
        });
        await buildNuxt(nuxt);
        await nuxt.close();
        nuxt = undefined;
        const text = readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8");
        expect.soft(generatorCalled).toBe(false);
        expect.soft(text.includes(secret)).toBe(false);
        expect.soft(JSON.parse(text).nitroVirtualPluginMounts).toEqual({
          [absolute]: "no-mounts",
          [fallback]: "no-mounts",
          "#addon/./config": "no-mounts",
          "#evlog/config": importedConfig ? "unknown" : "no-mounts",
          ...(hasStartup ? { "#startup": "unknown" } : {}),
        });
        const result = await runViteDoctor({
          root,
          framework: "nuxt",
          config: { rules: { [noUndeclaredStorageMount.meta.id]: "error" } },
          rules: noUndeclaredStorageMount.meta.id,
          cache: false,
        });
        expect.soft(result.project.inventory?.nitroStorage).toMatchObject({ complete });
        expect(result.diagnostics.map(({ code }) => code)).toEqual(complete ? ["NITRO0034"] : []);
      } finally {
        process.chdir(cwd);
        await nuxt?.close();
      }
    },
  );
});

test("Nuxt inventories registered handlers outside server directories", async () => {
  await withFixture(
    { "custom/account.ts": "export default defineEventHandler(() => ({}))" },
    {},
    async (root) => {
      const hooks = new Map<string, (payload?: any) => unknown>();
      await nuxtDoctorModule({}, {
        _version: "4.5.1",
        options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
        hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
        async callHook() {},
      } as any);
      const file = join(root, "custom/account.ts");
      await hooks.get("nitro:init")!({
        options: { handlers: [{ handler: file, route: "/api/account" }] },
        scannedHandlers: [],
        hooks: { hook() {} },
      });
      const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
      expect(manifest.serverInventory[join(root, "custom")]).toEqual(["account.ts"]);
      expect(manifest.serverHandlerMtimes[file]).toEqual(expect.any(Number));
    },
  );
});

test.each([
  ["a virtual module", "#hello-handler", undefined],
  [
    "a file at the project root",
    "hook.ts",
    ["hook.ts", "nuxt.config.ts", "package.json", "server", "server/account.ts"],
  ],
])("Nuxt leaves installed packages out of the inventory of %s", async (_, handler, inventory) => {
  await withFixture(
    {
      "nuxt.config.ts": "export default defineNuxtConfig({})",
      "hook.ts": "export default defineEventHandler(() => ({}))",
      "server/account.ts": "export default defineEventHandler(() => ({}))",
      "node_modules/installed/index.js": "",
    },
    {},
    async (root) => {
      const hooks = new Map<string, (payload?: any) => unknown>();
      await nuxtDoctorModule({}, {
        _version: "4.5.1",
        options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
        hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
        async callHook() {},
      } as any);
      await hooks.get("nitro:init")!({
        options: {
          handlers: [
            { handler: inventory ? join(root, handler) : handler, route: "/hello" },
            { handler: join(root, "server/account.ts"), route: "/api/account" },
          ],
        },
        scannedHandlers: [],
        hooks: { hook() {} },
      });
      const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
      expect(manifest.resolvedServerHandlers).toHaveLength(2);
      expect(manifest.serverInventory).toEqual({
        [join(root, "server")]: ["account.ts"],
        ...(inventory && { [root]: inventory }),
      });
    },
  );
});

// `nuxt prepare` and `nuxt build` load Nuxt, which runs `nitro:init`, then clear the build
// directory, which deletes handlers a module generated there, then build.
test("Nuxt 5 manifest stays current after the CLI clears generated handlers", async () => {
  await withFixture(
    {
      "nuxt.config.ts": "export default defineNuxtConfig({})",
      "server/api/account.ts": "export default defineEventHandler(() => ({}))",
      ".nuxt/vitehub/agent/http-route.ts": "export default defineEventHandler(() => ({}))",
    },
    {},
    async (root) => {
      const hooks = new Map<string, (payload?: any) => unknown>();
      await nuxtDoctorModule({}, {
        _version: "5.0.0-2612020132-5616c73",
        options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
        hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
        async callHook() {},
      } as any);
      const account = join(root, "server/api/account.ts");
      await hooks.get("nitro:init")!({
        meta: { majorVersion: 3 },
        options: {
          handlers: [
            { handler: account, route: "/api/account" },
            { handler: join(root, ".nuxt/vitehub/agent/http-route.ts"), route: "/_vitehub/chat" },
          ],
        },
        scannedHandlers: [],
        hooks: { hook() {} },
      });
      rmSync(join(root, ".nuxt"), { recursive: true, force: true });
      await hooks.get("builder:generateApp")!();
      const manifestPath = join(root, ".nuxt/doctor.manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      expect(manifest.resolvedServerHandlers).toHaveLength(2);
      expect(isNuxtManifestCurrent(root, manifest)).toBe(true);

      writeFileSync(
        join(root, "server/api/profile.ts"),
        "export default defineEventHandler(() => ({}))",
      );
      expect(isNuxtManifestCurrent(root, manifest)).toBe(false);
    },
  );
});

test.each(["added", "removed", "modified"])(
  "Nuxt manifest stays stale when a source handler is %s between capture and write",
  async (change) => {
    await withFixture(
      {
        "nuxt.config.ts": "export default defineNuxtConfig({})",
        "server/api/account.ts": "export default defineEventHandler(() => ({}))",
      },
      {},
      async (root) => {
        const hooks = new Map<string, (payload?: any) => unknown>();
        await nuxtDoctorModule({}, {
          _version: "4.7.1",
          options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
          hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
          async callHook() {},
        } as any);
        const account = join(root, "server/api/account.ts");
        await hooks.get("nitro:init")!({
          options: { handlers: [] },
          scannedHandlers: [{ handler: account, route: "/api/account" }],
          hooks: { hook() {} },
        });
        const manifestPath = join(root, ".nuxt/doctor.manifest.json");
        expect(isNuxtManifestCurrent(root, JSON.parse(readFileSync(manifestPath, "utf8")))).toBe(
          true,
        );

        if (change === "added") {
          writeFileSync(
            join(root, "server/api/profile.ts"),
            "export default defineEventHandler(() => ({}))",
          );
        } else if (change === "removed") {
          rmSync(account);
        } else {
          utimesSync(account, 1, 1);
        }
        await hooks.get("builder:generateApp")!();
        expect(isNuxtManifestCurrent(root, JSON.parse(readFileSync(manifestPath, "utf8")))).toBe(
          false,
        );
      },
    );
  },
);

test("cached wildcard overlap respects route segment boundaries", async () => {
  await withFixture({}, {}, async (root) => {
    const hooks = new Map<string, (payload?: any) => unknown>();
    const nuxt = {
      _version: "4.5.1",
      options: { rootDir: root, srcDir: "app", buildDir: ".nuxt", modules: [] },
      hook: (name: string, callback: (payload?: any) => unknown) => hooks.set(name, callback),
      async callHook() {},
    };
    await nuxtDoctorModule({}, nuxt as any);
    await hooks.get("nitro:init")!({
      options: {
        handlers: [{ handler: join(root, "custom/entry.ts"), route: "/api/ad/**" }],
        routeRules: { "/api/admin": { cache: { maxAge: 60 } } },
      },
      scannedHandlers: [],
      hooks: { hook() {} },
    });
    const manifest = JSON.parse(readFileSync(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
    expect(manifest.resolvedServerHandlers.map((handler: any) => handler.route)).toEqual([
      "/api/ad/**",
    ]);
  });
});

test.each(["changed", "since"])(
  "NUXT0037 reports changed handlers with unchanged middleware: %s",
  async (mode) => {
    await withFixture(
      {
        "app/middleware/auth.ts":
          "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
        "server/api/account.get.ts": "export default defineEventHandler(() => ({ public: true }))",
      },
      {},
      async (root) => {
        const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
        git("init");
        git("add", ".");
        git(
          "-c",
          "user.name=Doctor",
          "-c",
          "user.email=doctor@example.com",
          "commit",
          "-m",
          "fixture",
        );
        writeFileSync(
          join(root, "server/api/account.get.ts"),
          "export default defineEventHandler(() => ({ private: true }))",
        );
        const result = await runDoctor({
          root,
          framework: "nuxt",
          ...(mode === "changed" ? { changed: true } : { since: "HEAD" }),
          extensions: [
            defineDoctorExtension({
              name: "nuxt-auth-scope",
              rulePacks: [
                defineRulePack({
                  name: "nuxt-auth-scope",
                  version: "1",
                  rules: [noRouteMiddlewareApiSecurity],
                  presets: { recommended: [noRouteMiddlewareApiSecurity.meta.id] },
                }),
              ],
            }),
          ],
        });
        expect(
          result.diagnostics.filter((diagnostic) => diagnostic.code === "NUXT0037"),
        ).toHaveLength(1);
        expect(result.diagnostics.find((diagnostic) => diagnostic.code === "NUXT0037")?.file).toBe(
          join(root, "server/api/account.get.ts"),
        );
      },
    );
  },
);

test("NUXT0037 is part of the strict preset only", () => {
  const nuxtPack = nuxtRulePacks().find((pack) => pack.name === "vite-doctor/nuxt");
  expect(nuxtPack?.presets.recommended).not.toContain(noRouteMiddlewareApiSecurity.meta.id);
  expect(nuxtPack?.presets.strict).toContain(noRouteMiddlewareApiSecurity.meta.id);
});
