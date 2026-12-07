import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noHashSensitiveRouteFullpathInSsrMarkup } from "../../../src/rule-packs/nuxt/rules/nuxt/no-hash-sensitive-route-fullpath-in-ssr-markup.ts";

function run(file: string, source: string, config = "{ ssr: true }") {
  return runRuleFixture({
    rule: noHashSensitiveRouteFullpathInSsrMarkup,
    framework: "nuxt",
    files: { [file]: source, "nuxt.config.ts": `export default defineNuxtConfig(${config})` },
  });
}

test("Nagell/portfolio-nuxt app/pages/admin.vue:2 reports only the NuxtPage page key", async () => {
  const result = await run(
    "app/pages/admin.vue",
    `<template>
  <div>
    <NuxtPage :page-key="(route: RouteLocationNormalized) => route.fullPath" />
  </div>
</template>
<script setup lang="ts">
import type { RouteLocationNormalized } from 'vue-router'
</script>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([3]);
});

test("Ark-Aak/cp-oauth components/CpSidebar.vue:68 reports the computed login link", async () => {
  const result = await run(
    "components/CpSidebar.vue",
    `<template>
  <div v-else class="cp-rail__guest">
    <NuxtLink :to="signInTarget" class="cp-rail__cta" @click="emit('navigate')">
      {{ t('common.actions.signIn') }}
    </NuxtLink>
  </div>
</template>
<script setup lang="ts">
import { buildLoginPath } from '~/utils/auth-redirect'
const route = useRoute()
const signInTarget = computed(() =>
  route.path === '/' || route.path === '/login' ? '/login' : buildLoginPath(route.fullPath)
)
</script>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([3]);
});

test("harlan-zw/requestindexing.com layers/core/app/error.vue:106 reads the fragment on click", async () => {
  const result = await run(
    "app/error.vue",
    `<script setup>
const route = useRoute()
</script>
<template>
  <NuxtLayout v-if="loggedIn" name="pro-dashboard">
    <UiEmptyState>
      <UiButton v-if="!isNotFound" purpose="secondary" icon="refresh" @click="clearError({ redirect: route.fullPath })">
        Try again
      </UiButton>
      <a :href="route.fullPath">Current URL</a>
    </UiEmptyState>
  </NuxtLayout>
</template>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([10]);
});

test("harlan-zw/requestindexing.com submit.vue:284 does not trace a different computed field", async () => {
  const result = await run(
    "app/pages/pro/dashboard/sites/[id]/indexing/submit.vue",
    `<script setup lang="ts">
import { resolveSubmitAction } from '#layers/indexing/app/utils/indexing-grant'
const route = useRoute()
const submitAction = computed(() => resolveSubmitAction({
  grant: grant.value ?? null,
  grantUnavailable: !!grantError.value,
  refusal: grantRefusal.value,
  returnTo: route.fullPath,
}))
</script>
<template>
  <UiButton v-if="submitAction._tag === 'GrantAccess'" />
  <UiButton v-else :disabled="!url.trim() || submitAction._tag !== 'Submit'" />
</template>`,
  );
  expect(result.diagnostics).toEqual([]);
});

test("checks eager component directives but not deferred event handlers", async () => {
  const result = await run(
    "app/pages/index.vue",
    `<script setup>
const route = useRoute()
</script>
<template>
  <MyButton :onClick="route.fullPath.includes('#') ? handler : undefined" />
  <MyButton @[route.fullPath]="handler" />
  <MyButton v-on="{ click: handlers[route.fullPath] }" />
  <MyButton @click="handlers[route.fullPath]" />
  <MyButton><template #[route.fullPath]>Named slot</template></MyButton>
  <MyButton v-model:[route.fullPath]="value" />
  <MyButton @click="handler(route.fullPath)" />
  <MyButton @click="() => handler(route.fullPath)" />
  <MyButton :onClick="() => handler(route.fullPath)" />
  <button @click="handlers[route.fullPath]" />
</template>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([5, 6, 7, 8, 9, 10]);
});

test("slot aliases shadow only slot content while loop aliases also shadow props", async () => {
  const result = await run(
    "app/pages/index.vue",
    `<script setup>
const route = useRoute()
</script>
<template>
  <MyComponent v-slot="{ route }" :href="route.fullPath">{{ route.fullPath }}</MyComponent>
  <MyComponent v-for="route in otherRoutes" :href="route.fullPath" />
</template>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([5]);
});

test("traces conditions that select a computed result or page key", async () => {
  const result = await run(
    "app/pages/index.vue",
    `<script setup>
const route = useRoute()
const url = computed(() => { if (route.fullPath.includes('#')) return '/a'; return '/b' })
const ternary = computed(() => route.fullPath.includes('#') ? '/a' : '/b')
const constant = computed(() => {
  if (route.fullPath.includes('#')) log()
  onMounted(() => { if (route.fullPath.includes('#')) return '/a' })
  return '/b'
})
</script>
<template>
  <a :href="url" />
  <a :href="ternary" />
  <NuxtPage :page-key="route => { if (route.fullPath.includes('#')) return '/a'; return '/b' }" />
  <a :href="constant" />
</template>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([12, 13, 14]);
});

test("does not assign a whole destructured initializer to one binding", async () => {
  const result = await run(
    "app/pages/index.vue",
    `<script setup>
const route = useRoute()
const { help } = { current: route.fullPath, help: '/help' }
const [, safe] = [route.fullPath, '/safe']
const { query } = useRoute()
const alias = help
const local = computed(() => {
  const { other } = { current: route.fullPath, other: '/other' }
  return other
})
</script>
<template>
  <a :href="help" /><a :href="safe" /><a :href="query.fullPath" />
  <a :href="alias" /><a :href="local" />
</template>`,
  );
  expect(result.diagnostics).toEqual([]);
});

test("checks ClientOnly fallback but not default content", async () => {
  const result = await run(
    "app/pages/index.vue",
    `<script setup>
const route = useRoute()
const url = computed(() => route.fullPath)
</script>
<template>
  <ClientOnly :fallback="url">
    <a :href="url" />{{ url }}
    <template #default><a :href="url" /></template>
    <template #placeholder><a :href="url" /></template>
    <template #fallback><a :href="url" /></template>
  </ClientOnly>
  <client-only><template #placeholder><a :href="url" /></template></client-only>
</template>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([6, 10, 12]);
});

test("checks ClientOnly slots that can render before mount", async () => {
  const result = await run(
    "app/pages/index.vue",
    `<script setup>
const slotName = 'fallback'
</script>
<template>
  <ClientOnly>
    <template v-if="showFallback" #fallback><a :href="$route.fullPath" /></template>
    <template v-else-if="showAlternate" #fallback><a :href="$route.fullPath" /></template>
    <template #placeholder><a :href="$route.fullPath" /></template>
  </ClientOnly>
  <ClientOnly>
    <template v-for="entry in entries" #fallback><a :href="$route.fullPath" /></template>
    <template #placeholder><a :href="$route.fullPath" /></template>
  </ClientOnly>
  <ClientOnly>
    <template #[slotName]><a :href="$route.fullPath" /></template>
    <template #placeholder><a :href="$route.fullPath" /></template>
    <template #default><a :href="$route.fullPath" /></template>
    <template #other><a :href="$route.fullPath" /></template>
  </ClientOnly>
</template>`,
  );
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([6, 7, 8, 11, 12, 15, 16]);
});

test.each([
  { config: "{ ssr: false }", lines: [] },
  { config: "{ routeRules: { '/admin': { ssr: false } } }", lines: [5] },
])(
  "only skips SSR analysis when server exclusion is proven: $config",
  async ({ config, lines }) => {
    const result = await run(
      "app/pages/admin.vue",
      `<script setup>
const route = useRoute()
const url = computed(() => route.fullPath)
</script>
<template><a :href="url" /></template>`,
      config,
    );
    expect(result.diagnostics.map(({ range }) => range?.line)).toEqual(lines);
  },
);

test("elk app/pages/[[server]]/collections.vue:18 skips a page key behind a client-set hydration flag", async () => {
  const result = await runRuleFixture({
    rule: noHashSensitiveRouteFullpathInSsrMarkup,
    framework: "nuxt",
    files: {
      "nuxt.config.ts": "export default defineNuxtConfig({ ssr: true })",
      "app/composables/vue.ts": `import { ref } from 'vue'
export const isHydrated = ref(false)`,
      "app/plugins/hydration.client.ts": `export default defineNuxtPlugin(() => { isHydrated.value = true })`,
      "app/composables/server.ts": `export const isReady = ref(false)
export function ready() { isReady.value = true }`,
      "app/pages/collections.vue": `<script setup lang="ts">
const route = useRoute()
</script>
<template>
  <NuxtPage v-if="isHydrated" :key="route.fullPath" />
  <NuxtPage v-if="isReady" :key="route.fullPath" />
</template>`,
    },
  });
  expect(result.diagnostics.map(({ range }) => range?.line)).toEqual([6]);
});

test.each([
  [
    "aliased script write",
    `import { isHydrated as ready } from '../composables/vue'
export default defineNuxtPlugin(() => { ready.value = true })`,
    `<div v-if="isHydrated">{{ $route.fullPath }}</div>`,
    1,
  ],
  [
    "compound template write",
    "",
    `<div v-if="(ready ||= true)" /><div v-if="ready">{{ $route.fullPath }}</div>`,
    1,
  ],
  [
    "loop shadowing",
    "",
    `<template v-for="isHydrated in [true]"><div v-if="isHydrated">{{ $route.fullPath }}</div></template>`,
    1,
  ],
  [
    "slot shadowing",
    "",
    `<Panel v-slot="{ isHydrated }"><div v-if="isHydrated">{{ $route.fullPath }}</div></Panel>`,
    1,
  ],
  [
    "same-element loop",
    "",
    `<div v-for="isHydrated in [true]" v-if="isHydrated">{{ $route.fullPath }}</div>`,
    0,
  ],
  ["template-only auto-import", "", `<div v-if="isHydrated">{{ $route.fullPath }}</div>`, 0],
] as const)("NUXT0045 handles %s", async (name, plugin, template, expected) => {
  const script =
    name === "template-only auto-import"
      ? ""
      : `<script setup lang="ts">import { isHydrated as ready } from '../composables/vue'</script>`;
  const result = await runRuleFixture({
    rule: noHashSensitiveRouteFullpathInSsrMarkup,
    framework: "nuxt",
    files: {
      "app/composables/vue.ts": `import { ref } from 'vue'; export const isHydrated = ref(false)`,
      "app/plugins/hydration.client.ts": `export default defineNuxtPlugin(() => { isHydrated.value = true })`,
      ...(plugin && { "app/plugins/universal.ts": plugin }),
      "app/pages/index.vue": `${script}<template>${template}</template>`,
    },
  });
  expect(result.diagnostics).toHaveLength(expected);
});

test.each([
  ["export { useRoute } from '#imports'", 0],
  ["export { useRoute as isHydrated } from '#imports'", 0],
  ["export { type isHydrated } from '#imports'", 0],
  ["export { isHydrated as ready } from '#imports'", 1],
  ["export { unrelated } from '../composables/vue'", 0],
  ["export { isHydrated as ready } from '../composables/vue'", 1],
  ["export * from '#imports'", 1],
])("NUXT0045 tracks flag re-exports: %s", async (barrel, expected) => {
  const result = await runRuleFixture({
    rule: noHashSensitiveRouteFullpathInSsrMarkup,
    framework: "nuxt",
    files: {
      "app/composables/vue.ts": `import { ref } from 'vue'
export const isHydrated = ref(false)
export const unrelated = 0`,
      "app/plugins/hydration.client.ts": `export default defineNuxtPlugin(() => { isHydrated.value = true })`,
      "app/utils/barrel.ts": barrel,
      "app/pages/index.vue": `<template><div v-if="isHydrated">{{ $route.fullPath }}</div></template>`,
    },
  });
  expect(result.diagnostics).toHaveLength(expected);
});

test.each([
  ["export { isHydrated } from '#imports'", 0],
  ["export { hydrated as ready } from '#imports'", 1],
])("NUXT0045 tracks the registered public flag name: %s", async (barrel, expected) => {
  const result = await runRuleFixture({
    rule: noHashSensitiveRouteFullpathInSsrMarkup,
    framework: "nuxt",
    files: {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: "2100-01-01T00:00:00.000Z",
        autoImportEnabled: true,
        autoImports: [{ name: "isHydrated", as: "hydrated", from: "app/composables/vue.ts" }],
      }),
      "app/composables/vue.ts": `import { ref } from 'vue'; export const isHydrated = ref(false)`,
      "app/plugins/hydration.client.ts": `export default defineNuxtPlugin(() => { hydrated.value = true })`,
      "app/utils/barrel.ts": barrel,
      "app/pages/index.vue": `<template><div v-if="hydrated">{{ $route.fullPath }}</div></template>`,
    },
  });
  expect(result.diagnostics).toHaveLength(expected);
});
