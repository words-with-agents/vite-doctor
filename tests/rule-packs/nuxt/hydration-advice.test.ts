import { expect, test } from "vite-plus/test";
import {
  noBrowserGlobalInUniversalCode,
  noBrowserSideEffectsInSetup,
} from "../../../src/rule-packs/nuxt/rules/nuxt.ts";
import { runRuleFixture } from "../../../src/core/testkit.ts";

async function reported(rule: any, files: Record<string, string>) {
  const result = await runRuleFixture({ rule, framework: "nuxt", files });
  return result.diagnostics.map((item) => ({
    at: `${item.file?.replace(/^.*?\/app\//, "app/")}:${item.range?.line}`,
    severity: item.severity,
    fix: item.suggestion ?? (item as any).fix ?? (item as any).remediation,
  }));
}

const graphHelpers = `export function saveZoomTransform(transform: { k: number }, storageKey: string) {
  sessionStorage.setItem(storageKey, JSON.stringify({ k: transform.k }))
}
`;

test("NUXT0030 stays an error for an auto-import traced to universal setup", async () => {
  expect(
    (
      await reported(noBrowserSideEffectsInSetup, {
        "app/composables/useGraphHelpers.ts": graphHelpers,
        "app/components/Graph.vue": `<script setup lang="ts">
const props = defineProps<{ storageKey: string }>()
saveZoomTransform({ k: 1 }, props.storageKey)
</script>`,
      })
    ).map(({ at, severity }) => `${at} ${severity}`),
  ).toEqual(["app/composables/useGraphHelpers.ts:2 error"]);
});

test("NUXT0030 stays an error in component setup", async () => {
  expect(
    (
      await reported(noBrowserSideEffectsInSetup, {
        "app/pages/index.vue": `<script setup lang="ts">
localStorage.setItem('seen', '1')
</script>`,
      })
    ).map(({ at, severity }) => `${at} ${severity}`),
  ).toEqual(["app/pages/index.vue:2 error"]);
});

test("NUXT0030 stays an error for an imported helper traced to SSR setup", async () => {
  expect(
    await reported(noBrowserSideEffectsInSetup, {
      "app/utils/save.ts": `export function save() { localStorage.setItem('seen', '1') }`,
      "app/pages/index.vue": `<script setup lang="ts">
import { save } from '~/utils/save'
save()
</script>`,
    }),
  ).toMatchObject([{ at: "app/utils/save.ts:1", severity: "error" }]);
});

test.each([
  ["a ready callback and a submit handler", "", '<form @submit.prevent="submit" />', false, false],
  ["a call in setup", "submit()", "<div />", true, false],
  ["a non-null assertion in setup", "connect!()", "<div />", true, false],
  ["an unknown consumer", "useUnknownConsumer(connect)", "<div />", true, false],
  ["a Nuxt module auto-import", "", '<form @submit.prevent="submit" />', false, true],
])(
  "traces shared composable methods used by %s",
  async (_label, setup, template, warns, autoImport) => {
    const findings = await reported(noBrowserSideEffectsInSetup, {
      ...(autoImport
        ? { "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@vueuse/nuxt'] })" }
        : {}),
      "app/composables/useConnector.ts": `${autoImport ? "" : "import { createSharedComposable } from '@vueuse/core'"}
export const useConnector = createSharedComposable(function useConnector() {
  function connect() { localStorage.setItem('connector', 'connected') }
  function reconnect() { connect() }
  onNuxtReady(() => reconnect())
  return { connect }
})`,
      "app/pages/index.vue": `<script setup lang="ts">
const { connect } = useConnector()
function submit() { connect() }
${setup}
</script>
<template>${template}</template>`,
    });
    expect(findings.map(({ at }) => at)).toEqual(
      warns ? ["app/composables/useConnector.ts:3"] : [],
    );
  },
);

test("a shared composable that calls its own method while it is created still reports", async () => {
  const findings = await reported(noBrowserSideEffectsInSetup, {
    "app/composables/useConnector.ts": `import { createSharedComposable } from '@vueuse/core'
export const useConnector = createSharedComposable(() => {
  function connect() { localStorage.setItem('connector', 'connected') }
  function reconnect() { connect() }
  reconnect!()
  return { connect }
})`,
    "app/pages/index.vue": `<script setup lang="ts">
const { connect } = useConnector()
</script>
<template><form @submit.prevent="connect" /></template>`,
  });
  expect(findings.map(({ at }) => at)).toEqual(["app/composables/useConnector.ts:3"]);
});

test("a client build does not prove that an unclassified side effect runs during SSR", async () => {
  const files = {
    ".nuxt/doctor.manifest.json": JSON.stringify({
      nuxtVersion: "4.6.4",
      appDir: "app",
      buildManifest: { hasBuildManifest: true, chunks: [] },
    }),
    "app/utils/actions.ts": `export const actions = { save() { localStorage.setItem('seen', '1') } }`,
    "app/pages/index.vue": `<script setup lang="ts">
import { actions } from '~/utils/actions'
</script>
<template><button @click="actions.save()" /></template>`,
  };
  expect(await reported(noBrowserSideEffectsInSetup, files)).toMatchObject([
    { at: "app/utils/actions.ts:1", severity: "warn" },
  ]);
  expect(await reported(noBrowserGlobalInUniversalCode, files)).toMatchObject([
    { at: "app/utils/actions.ts:1", severity: "error" },
  ]);
});

const env = `export const isProduction = ['production.domain.com'].includes(
  window?.location.hostname,
)
export const isMobile = window.innerWidth < 768
`;

test("module-scope reads get import-time advice (chaotic-art/app app/utils/env.ts:2)", async () => {
  const [location, width] = await reported(noBrowserGlobalInUniversalCode, {
    "app/utils/env.ts": env,
    "app/components/Navbar.vue": `<script setup lang="ts">
import { isProduction, isMobile } from '~/utils/env'
</script>
<template><nav v-if="isProduction || isMobile" /></template>`,
  });
  expect(location?.at).toBe("app/utils/env.ts:2");
  expect(location?.fix).toContain("useRequestURL()");
  expect(location?.fix).toContain("when the module is imported");
  expect(width?.at).toBe("app/utils/env.ts:4");
  expect(width?.fix).toContain("when the module is imported");
  expect(width?.fix).not.toContain("useRequestURL()");
  expect(width?.fix).toContain("same initial value");
  expect(width?.fix).toContain("invoke it in onMounted()");
});

test.each([
  ["window['location'].hostname", true],
  ["location.pathname", true],
  ["window.location.replace('/welcome')", false],
  ["window.location.hash", false],
  ["window.location.href", false],
  ["window.location.pathname = '/welcome'", false],
  ["[window.location.pathname] = ['/welcome']", false],
  ["localStorage.location", false],
])("request URL advice for %s: %s", async (expression, readsRequestUrl) => {
  const [diagnostic] = await reported(noBrowserGlobalInUniversalCode, {
    "app/utils/env.ts": `${expression};`,
  });
  expect(diagnostic?.fix).toContain("when the module is imported");
  expect(diagnostic?.fix?.includes("useRequestURL()")).toBe(readsRequestUrl);
});

test("only the plain SFC script and static class initializers get import-time advice", async () => {
  const diagnostics = await reported(noBrowserGlobalInUniversalCode, {
    "app/pages/index.vue": `<script lang="ts">
const width = window.innerWidth
class Screen {
  width = window.innerWidth
  static width = window.innerWidth
}
</script>
<script setup lang="ts">
const height = window.innerHeight
</script>`,
    "app/utils/screen.ts": `export class Screen { width = window.innerWidth }`,
  });
  expect(
    diagnostics.map(({ at, fix }) => [at, fix?.includes("when the module is imported")]),
  ).toEqual([
    ["app/pages/index.vue:2", true],
    ["app/pages/index.vue:4", false],
    ["app/pages/index.vue:5", true],
    ["app/pages/index.vue:9", false],
    ["app/utils/screen.ts:1", false],
  ]);
});

test("reads in component setup keep the onMounted() advice", async () => {
  const [width] = await reported(noBrowserGlobalInUniversalCode, {
    "app/pages/index.vue": `<script setup lang="ts">
const width = window.innerWidth
</script>
<template>{{ width }}</template>`,
  });
  expect(width?.at).toBe("app/pages/index.vue:2");
  expect(width?.fix).toContain("onMounted()");
});
