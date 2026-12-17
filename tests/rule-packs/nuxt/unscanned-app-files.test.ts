import { statSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { join } from "pathe";
import { defineDoctorExtension, defineRulePack, runDoctor } from "../../../src/core/index.ts";
import type { DoctorRunResult } from "../../../src/core/index.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import {
  noBrowserGlobalInUniversalCode,
  noBrowserSideEffectsInSetup,
  noModuleScopeRequestState,
  preferUseCookieForInitialClientState,
} from "../../../src/rule-packs/nuxt/rules/nuxt.ts";
import { withFixture, writeFileManifest } from "./nuxt-modern-rules-fixture.ts";

const rules = [
  noBrowserGlobalInUniversalCode,
  noBrowserSideEffectsInSetup,
  noModuleScopeRequestState,
  preferUseCookieForInitialClientState,
];
const ALL_CODES = ["NUXT0029", "NUXT0030", "NUXT0033", "NUXT0084"];

const script = (exported: "export " | "") => `import { defineStore } from 'pinia'

let pending: Promise<void> | null = null

const saved = sessionStorage.getItem('route')
sessionStorage.setItem('route', location.pathname)
document.body.dataset.route = saved ?? ''

${exported}const useBoot = defineStore('boot', {
  state: () => ({ routes: [] as string[] }),
  actions: {
    async boot() {
      if (!pending) {
        pending = (async () => {
          this.routes = await $fetch('/api/boot')
        })()
      }
      try {
        await pending
      }
      finally {
        pending = null
      }
    },
  },
})

void useBoot().boot()
`;
const browserScript = script("");
const exportingScript = script("export ");
const config = "export default defineNuxtConfig({})\n";
const page = `<script setup lang="ts">const title = 'Home'</script><template><h1>{{ title }}</h1></template>`;
const importing = (specifier: string) =>
  `<script setup lang="ts">
import { useBoot } from '${specifier}'
await useBoot().boot()
</script>
<template><div /></template>`;

function codesByFile(diagnostics: DoctorRunResult["diagnostics"], root?: string) {
  const codes: Record<string, string[]> = {};
  for (const { code, file } of diagnostics) {
    if (!code || !file) continue;
    const path = root
      ? file.slice(root.length + 1)
      : file.replace(/^.*\/vite-doctor-fixture-[^/]+\//, "");
    codes[path] = [...new Set([...(codes[path] ?? []), code])].sort();
  }
  return codes;
}

async function reported(files: Record<string, string>) {
  const result = await runProjectFixture({ framework: "nuxt", files, rules });
  return codesByFile(result.diagnostics);
}

async function reportedWithManifest(files: Record<string, string>, manifest: object) {
  let codes: Record<string, string[]> = {};
  await withFixture(files, {}, async (root) => {
    const configMtime = statSync(join(root, "nuxt.config.ts")).mtimeMs;
    await writeFileManifest(root, [], {
      generatedAt: new Date(Math.ceil(configMtime)).toISOString(),
      srcDir: join(root, "app"),
      autoImportEnabled: true,
      ...manifest,
    });
    const result = await runDoctor({
      root,
      framework: "nuxt",
      cache: false,
      extensions: [
        defineDoctorExtension({
          name: "fixture",
          rulePacks: [
            defineRulePack({
              name: "fixture",
              version: "0.0.0",
              rules,
              presets: { recommended: rules.map((rule) => rule.meta.id) },
            }),
          ],
        }),
      ],
    });
    expect(result.project.nuxt?.autoImportsAuthoritative).toBe(true);
    codes = codesByFile(result.diagnostics, root);
  });
  return codes;
}

test("a browser script under the app directory that nothing imports is not app code", async () => {
  expect(
    await reported({
      "nuxt.config.ts": config,
      "app/pages/index.vue": page,
      "app/server-app/runner.ts": browserScript,
      "app/server-app/main.ts": "import './runner'\n",
      "scripts/server-app-runtime.ts": "import '../app/server-app/main'\n",
    }),
  ).toEqual({});
});

test("an import from a scanned file makes the same script app code", async () => {
  expect(
    await reported({
      "nuxt.config.ts": config,
      "app/pages/index.vue": importing("~/server-app/runner"),
      "app/server-app/runner.ts": exportingScript,
    }),
  ).toEqual({ "app/server-app/runner.ts": ALL_CODES });
});

test("an import chain through other unscanned files reaches the script", async () => {
  expect(
    await reported({
      "nuxt.config.ts": config,
      "app/pages/index.vue": page,
      "app/composables/useBooted.ts": "import '../lib/boot'\nexport const useBooted = () => true\n",
      "app/lib/boot.ts": "import '../server-app/runner'\n",
      "app/server-app/runner.ts": browserScript,
    }),
  ).toEqual({ "app/server-app/runner.ts": ALL_CODES });
});

test("a module outside app connects a script to a page but is not itself an entry", async () => {
  const files = {
    "nuxt.config.ts": config,
    "lib/boot.ts": "import '../app/lib/runner'\n",
    "app/lib/runner.ts": browserScript,
  };
  expect(await reported({ ...files, "app/pages/index.vue": page })).toEqual({});
  expect(
    await reported({
      ...files,
      "app/pages/index.vue": `<script setup lang="ts">import '../../lib/boot'</script>`,
    }),
  ).toEqual({ "app/lib/runner.ts": ALL_CODES });
});

test("without a current manifest a file with exports stays app code", async () => {
  expect(
    await reported({
      "nuxt.config.ts": config,
      "app/pages/index.vue": page,
      "app/stores/boot.ts": exportingScript,
    }),
  ).toEqual({ "app/stores/boot.ts": ALL_CODES });
});

test("a current manifest tells registered files from the ones nothing loads", async () => {
  expect(
    await reportedWithManifest(
      {
        "nuxt.config.ts": config,
        "app/pages/index.vue": page,
        "app/stores/boot.ts": exportingScript,
        "app/extra/boot.ts": exportingScript,
        "app/state/boot.ts": exportingScript,
        "app/server-app/runner.ts": "import './relay'\n",
        "app/server-app/relay.ts": exportingScript,
        "app/server-app/types.ts":
          "import type { useBoot } from './relay'\nexport type Boot = typeof useBoot\n",
        "app/components/Boot.vue": `<script setup lang="ts">import type { Boot } from '../server-app/types'
defineProps<{ boot?: Boot }>()</script><template><div /></template>`,
      },
      {
        importsDirs: ["app/composables", "app/stores"],
        pluginFiles: ["app/extra/boot.ts"],
        autoImports: [{ name: "useBoot", from: "app/state/boot.ts" }],
      },
    ),
  ).toEqual({
    "app/extra/boot.ts": ALL_CODES,
    "app/state/boot.ts": ALL_CODES,
    "app/stores/boot.ts": ALL_CODES,
  });
});

test("files in scanned directories and app entries stay app code without an importer", async () => {
  const width = `<script setup lang="ts">const width = window.innerWidth</script>`;
  expect(
    await reported({
      "nuxt.config.ts": config,
      "app/app.vue": `${width}<template><NuxtPage /></template>`,
      "app/error.vue": `${width}<template><div /></template>`,
      "app/plugins/boot.ts": browserScript,
      "app/utils/boot.ts": browserScript,
      "app/composables/boot.ts": browserScript,
      "app/middleware/boot.global.ts": browserScript,
    }),
  ).toEqual({
    "app/app.vue": ["NUXT0029"],
    "app/composables/boot.ts": ALL_CODES,
    "app/error.vue": ["NUXT0029"],
    "app/middleware/boot.global.ts": ALL_CODES,
    "app/plugins/boot.ts": ALL_CODES,
    "app/utils/boot.ts": ALL_CODES,
  });
});

test("the Nuxt 3 layout and a custom srcDir follow the same rule", async () => {
  expect(
    await reported({
      "nuxt.config.ts": config,
      "app.vue": `<script setup lang="ts">const width = window.innerWidth</script><template><NuxtPage /></template>`,
      "utils/boot.ts": browserScript,
    }),
  ).toEqual({ "app.vue": ["NUXT0029"], "utils/boot.ts": ALL_CODES });
  expect(
    await reported({
      "nuxt.config.ts": "export default defineNuxtConfig({ srcDir: 'src' })\n",
      "src/pages/index.vue": importing("../lib/used"),
      "src/lib/used.ts": exportingScript,
      "src/standalone/runner.ts": browserScript,
      "src/utils/boot.ts": browserScript,
    }),
  ).toEqual({ "src/lib/used.ts": ALL_CODES, "src/utils/boot.ts": ALL_CODES });
});
