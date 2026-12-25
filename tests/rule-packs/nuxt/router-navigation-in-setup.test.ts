import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noRouterNavigationInSetup } from "../../../src/rule-packs/nuxt/rules/nuxt/no-router-navigation-in-setup.ts";

async function reportedLines(
  script: string,
  extraFiles: Record<string, string> = {},
  template = "",
) {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noRouterNavigationInSetup,
    files: {
      ...extraFiles,
      "app/components/Search.vue": `<script setup lang="ts">\n${script}\n</script>${template}`,
    },
  });
  return result.diagnostics.map((item) => item.range?.line);
}

test.each([
  "",
  "import { useTimeoutFn } from '#imports'\n",
  "import * as helpers from '#imports'\n",
])(
  "reports a timer alias that resolves to a synchronous project function (%s)",
  async (imports) => {
    const timer = imports.includes("*") ? "helpers.useTimeoutFn" : "useTimeoutFn";
    const runtimeAutoImports = [
      { name: "runNow", as: "useTimeoutFn", from: "./app/utils/run-now" },
      { name: "useTimeoutFn", as: "later", from: "@vueuse/core" },
    ];
    expect(
      await reportedLines(`${imports}${timer}(() => router.replace('/login'), 1000)`, {
        ".nuxt/doctor.manifest.json": JSON.stringify({
          generatedAt: new Date().toISOString(),
          autoImportEnabled: true,
          runtimeAutoImports,
          autoImports: [{ name: "useTimeoutFn", from: "@vueuse/core" }, ...runtimeAutoImports],
        }),
        "app/utils/run-now.ts": "export function runNow(cb: () => void) { cb() }",
      }),
    ).toEqual([imports ? 3 : 2]);
  },
);

test.each([
  ["watchDebounced", "@vueuse/shared", false, []],
  ["watchDebounced", "@vueuse/shared", true, [2]],
  ["runNow", "./app/utils/run-now", false, [2]],
])(
  "checks the runtime winner for an implicit watcher with modules (%#)",
  async (name, from, resolver, lines) => {
    const runtimeAutoImports = [{ name, as: "watchDebounced", from }];
    expect(
      await reportedLines("watchDebounced(query, () => router.replace('/login'))", {
        "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@vueuse/nuxt'] })",
        ".nuxt/doctor.manifest.json": JSON.stringify({
          generatedAt: new Date(Date.now() + 60_000).toISOString(),
          autoImportEnabled: true,
          autoImportHasResolver: resolver,
          runtimeAutoImports,
          autoImports: runtimeAutoImports,
        }),
      }),
    ).toEqual(lines);
  },
);

test("recognizes the original VueUse export behind a generated alias", async () => {
  const runtimeAutoImports = [{ name: "useTimeoutFn", as: "later", from: "@vueuse/core" }];
  expect(
    await reportedLines(
      "import { later as defer } from '#imports'\ndefer(() => router.replace('/login'), 1000)",
      {
        ".nuxt/doctor.manifest.json": JSON.stringify({
          generatedAt: new Date().toISOString(),
          autoImportEnabled: false,
          runtimeAutoImports,
          autoImports: runtimeAutoImports,
        }),
      },
    ),
  ).toEqual([]);
});

test.each(["", ", { leading: false }"])(
  "does not report trailing-only perfect-debounce navigation (%s)",
  async (options) => {
    expect(
      await reportedLines(`import { debounce as delay } from 'perfect-debounce'
const router = useRouter()
const updateUrl = delay(() => router.replace('/search'), 200${options})
updateUrl()`),
    ).toEqual([]);
  },
);

test.each([
  ["{ leading: true }", "updateUrl()"],
  ["{ ...options }", "updateUrl()"],
  ["{}", "updateUrl(); updateUrl.flush()"],
  ["{}", "run(updateUrl)"],
])("reports perfect-debounce navigation with %s and %s", async (options, use) => {
  expect(
    await reportedLines(`import { debounce } from 'perfect-debounce'
const router = useRouter()
const updateUrl = debounce(() => router.replace('/search'), 200, ${options})
${use}`),
  ).toEqual([4]);
});

test("reports navigation when the template can flush the debounced function", async () => {
  expect(
    await reportedLines(
      `import { debounce } from 'perfect-debounce'
const router = useRouter()
const updateUrl = debounce(() => router.replace('/search'), 200)
updateUrl()`,
      {},
      "<template><p>{{ updateUrl.flush() }}</p></template>",
    ),
  ).toEqual([4]);
});

test("reports navigation passed to a local debounce", async () => {
  expect(
    await reportedLines(`function debounce(callback: () => void) { return callback }
const router = useRouter()
const updateUrl = debounce(() => router.replace('/search'))
updateUrl()`),
  ).toEqual([4]);
});

test.each([
  [
    "a deferred debounced watcher with an unrelated computed key",
    `const router = useRouter()
watchDebounced(query, () => router.replace('/login'), { immediate: false, [true]: 1 })`,
  ],
  [
    "a debounced watcher (ventic/ventic app/components/settings/Search.vue:24)",
    `const router = useRouter()
const route = useRoute()
const routed = computed(() => typeof route.query.q === 'string' ? route.query.q : '')
const query = ref(routed.value)
watchDebounced(query, q => {
  if (q === routed.value)
    return
  if (q)
    return routed.value ? router.replace({ query: { q } }) : router.push({ query: { q } })
  router.replace({ query: {} })
}, { debounce: 150 })`,
  ],
  [
    "an interval timer (ventic/ventic app/components/MpvPlayer.vue:1931)",
    `const router = useRouter()
const { pause, resume } = useIntervalFn(() => {
  const to = props.next?.to
  if (to)
    router.replace(to)
}, 1000, { immediate: false })`,
  ],
  [
    "a verified client lifecycle hook",
    `const router = useRouter()
onMounted(() => router.replace('/login'))`,
  ],
])("does not report navigation inside %s", async (_name, script) => {
  expect(await reportedLines(script)).toEqual([]);
});

test.each([
  [
    "an unverified event registration (chaotic-art/app app/components/DestroyCollectionModal.vue:26)",
    `const router = useRouter()
const { onSuccess } = useTransactionModal()
onSuccess('collection_destroy', () => {
  router.push(\`/\${props.chain}/explore\`)
})`,
    [5],
  ],
  [
    "a watchEffect (chaotic-art/app app/components/swap/DestinationProfile.vue:18)",
    `const router = useRouter()
watchEffect(() => {
  if (isCurrentAccount(route.params.id?.toString())) {
    router.push(\`/\${currentChain.value}/swap\`)
  }
})`,
    [5],
  ],
  [
    "an immediate debounced watcher",
    `const router = useRouter()
watchDebounced(query, q => router.replace({ query: { q } }), { debounce: 150, immediate: true })`,
    [3],
  ],
  [
    "a watcher source getter",
    `watchDeep(() => { router.replace('/login'); return flag.value }, () => {}, { flush: 'sync' })`,
    [2],
  ],
  [
    "a watcher with non-inline options",
    `const options = { immediate: true }
watchDeep(flag, () => router.replace('/login'), options)`,
    [3],
  ],
  [
    "a watcher with spread options",
    `watchDeep(flag, () => router.replace('/login'), { ...options })`,
    [2],
  ],
  [
    "a manually triggered watcher",
    `const { trigger } = watchTriggerable(flag, () => router.replace('/login'))
trigger()`,
    [2],
  ],
  ...(
    [
      ["useTimeoutFn", "start"],
      ["useIntervalFn", "resume"],
    ] as const
  ).map<[string, string, number[]]>(([timer, control]) => [
    `an eagerly started ${timer}`,
    `const { ${control} } = ${timer}(() => router.replace('/login'), 1000, { immediate: false, immediateCallback: true })
${control}()`,
    [2],
  ]),
  [
    "an aliased SSR hook",
    `import { onServerPrefetch as onSsrPrefetch } from 'vue'
onSsrPrefetch(() => router.replace('/login'))`,
    [3],
  ],
  [
    "an SSR watcher cleanup",
    `watchEffect(() => onWatcherCleanup(() => router.replace('/login')))`,
    [2],
  ],
  [
    "a synchronous local onReady function",
    `function onReady(callback: () => void) { callback() }
onReady(() => router.replace('/login'))`,
    [3],
  ],
  [
    "a synchronous member callback",
    `const store = { onReady(callback: () => void) { callback() } }
store.onReady(() => router.replace('/login'))`,
    [3],
  ],
  [
    "a subscription with an initial emission",
    `import { BehaviorSubject } from 'rxjs'
new BehaviorSubject(false).subscribe(() => router.replace('/login'))`,
    [3],
  ],
  [
    "a hook from a shadowed useNuxtApp",
    `function useNuxtApp() { return { hook(name: string, callback: () => void) { callback() } } }
const nuxtApp = useNuxtApp()
nuxtApp.hook('ready', () => router.replace('/login'))`,
    [4],
  ],
  [
    "a hook on a shadowed Nuxt app binding",
    `const nuxtApp = useNuxtApp()
watchEffect((nuxtApp) => nuxtApp.hook('ready', () => router.replace('/login')))`,
    [3],
  ],
  [
    "onServerPrefetch",
    `const router = useRouter()
onServerPrefetch(() => { router.replace('/login') })`,
    [3],
  ],
  ["top-level setup code", `const router = useRouter()\nawait router.replace({ query: {} })`, [3]],
])("reports navigation inside %s", async (_name, script, lines) => {
  expect(await reportedLines(script)).toEqual(lines);
});

test.each([
  [
    "a Nuxt app hook with an explicit aliased import",
    `import { useNuxtApp as getApp } from '#app'
getApp().hook('app:mounted', () => router.replace('/login'))`,
  ],
  [
    "an unresolved inner watcher inside a verified outer VueUse watcher",
    `import { watchDebounced as later } from '@vueuse/core'
function watchDebounced(source: unknown, callback: () => void) { callback() }
later(query, () => watchDebounced(query, () => router.replace('/login')))`,
  ],
  [
    "a Nuxt hook after an await (nuxt-devtools StorageDetails.vue:34)",
    `const router = useRouter()
const nuxtApp = useNuxtApp()
nuxtApp.hook('storage:key:update', async (key: string) => {
  await refresh()
  return router.replace({ query: { storage: key } })
})`,
  ],
])("does not report navigation inside %s", async (_name, script) => {
  expect(await reportedLines(script)).toEqual([]);
});

test("lowers confidence when a VueUse-named watcher cannot be resolved (nuxt-com app/pages/updates.vue:47)", async () => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noRouterNavigationInSetup,
    files: {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@vueuse/nuxt'] })",
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date(Date.now() + 60_000).toISOString(),
        autoImportEnabled: true,
        autoImportHasResolver: true,
      }),
      "app/components/Search.vue": `<script setup lang="ts">
const router = useRouter()
watchDebounced(query, (q) => { router.replace({ query: { q } }) }, { debounce: 250 })
</script>`,
    },
  });
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toMatchObject({ confidence: "heuristic-low" });
  expect(result.diagnostics[0]?.message).toContain("could not confirm that watchDebounced");
});

test("reports navigation passed to a call that is not a registration", async () => {
  expect(
    await reportedLines(`const router = useRouter()
const run = (cb: () => void) => cb()
run(() => router.replace('/login'))`),
  ).toEqual([4]);
});

test("reports a store callback fired by an immediate watcher", async () => {
  expect(
    await reportedLines(`import { defineStore } from 'pinia'
const useSession = defineStore('session', () => ({
  onReady(cb: () => void) { watch(ready, () => cb(), { immediate: true }) },
}))
const store = useSession()
store.onReady(() => router.replace('/login'))`),
  ).toEqual([7]);
});

const sinkRegistration = `const router = useRouter()
const linksStore = useDashboardLinksStore()
linksStore.onLinkUpdate((slug: string) => {
  void router.replace({ query: { slug } })
})
const links = computed(() => linksStore.links)`;

const sinkStore = `import { defineStore, createEventHook, tryOnScopeDispose } from '#imports'

export const useDashboardLinksStore = defineStore('dashboard-links', () => {
  const linkUpdateHook = createEventHook<string>()
  function onLinkUpdate(callback: (slug: string) => void) {
    const { off } = linkUpdateHook.on(callback)
    tryOnScopeDispose(off)
    return off
  }
  function notifyLinkUpdate(slug: string) {
    return linkUpdateHook.trigger(slug)
  }
  return { onLinkUpdate, notifyLinkUpdate }
})`;

const synchronousHook = "() => ({ on(cb: () => void) { cb() } })";

const sinkTypeBarrel = {
  "app/types/index.ts": "export * from './links'\nexport * from '#shared/types/links'",
  "app/types/links.ts": "export interface Link { slug: string }\nexport type LinkId = string",
  "shared/types/links.ts": "export * from './link-id'",
  "shared/types/link-id.ts": "export type SharedLinkId = string",
};

const bareImportOverrides: Record<string, string>[] = [
  {
    "nuxt.config.ts": `export default defineNuxtConfig({
      imports: { imports: [{ name: 'useSyncLinks', as: 'useDashboardLinksStore', from: '~/runtime/sync-links', priority: 100 }] },
    })`,
    "app/runtime/sync-links.ts": `import { defineStore } from 'pinia'
      export const useSyncLinks = defineStore('sync-links', () => ({ onLinkUpdate(cb) { cb('now') } }))`,
  },
  { "app/utils/create-event-hook.ts": `export default ${synchronousHook}` },
  {
    "nuxt.config.ts": "export default defineNuxtConfig({ imports: { dirs: ['stores'] } })",
    "app/stores/hooks.ts": `export const createEventHook = ${synchronousHook}`,
  },
  {
    "app/types/index.ts": "export * from '../runtime/hooks'",
    "app/runtime/hooks/index.ts": "export * from './sync'",
    "app/runtime/hooks/sync.ts": `export const createEventHook = ${synchronousHook}`,
  },
  {
    "app/types/index.ts": "export * from '../runtime/create-event-hook'",
    "app/runtime/create-event-hook.ts": `export default ${synchronousHook}`,
  },
  { "app/types/index.ts": "export * as createEventHook from '../runtime/hooks'" },
  { "app/types/index.ts": "export * from '@unknown/hooks'" },
  { "app/types/index.ts": "export * from '#shared/types/missing'" },
  { "shared/types/links/index.ts": "export type Ambiguous = string" },
  { "shared/types/link-id.ts": `export const createEventHook = ${synchronousHook}` },
  {
    "nuxt.config.ts": "export default defineNuxtConfig({ alias: { '#shared': './runtime' } })",
    "runtime/types/links.ts": `export const createEventHook = ${synchronousHook}`,
  },
];

test.each(bareImportOverrides)(
  "reports when a bare auto-import can be overridden (%#)",
  async (files) => {
    expect(
      await reportedLines(sinkRegistration, {
        "app/composables/links.ts": sinkStore,
        ...sinkTypeBarrel,
        ...files,
      }),
    ).toEqual([5]);
  },
);

test("ignores a barrel that cannot supply the queried auto-imports", async () => {
  expect(
    await reportedLines(sinkRegistration, {
      "app/composables/links.ts": sinkStore,
      "app/types/index.ts": "export * from '../runtime/helpers'",
      "app/runtime/helpers.ts": "export const unrelated = 1",
    }),
  ).toEqual([]);
});

test("resolves #shared from the configured shared directory, not srcDir", async () => {
  expect(
    await reportedLines(sinkRegistration, {
      "nuxt.config.ts":
        "export default defineNuxtConfig({ srcDir: 'app', dir: { shared: 'common' } })",
      "app/composables/links.ts": sinkStore,
      "app/types/index.ts": "export * from '#shared/types/links'",
      "common/types/links.ts": "export type SharedLinkId = string",
    }),
  ).toEqual([]);
});

test.each([
  { body: "return event.on(cb)", lines: [] },
  {
    body: "const stop = watch(ready, cb, { immediate: true }); return event.on(cb)",
    lines: [4],
  },
])("checks the whole registration action (%#)", async ({ body, lines }) => {
  expect(
    await reportedLines(
      `import { useSession } from './session'
const store = useSession()
store.onReady(() => router.replace('/login'))`,
      {
        "app/components/session.ts": `import { defineStore } from 'pinia'
import { createEventHook } from '@vueuse/core'
export const useSession = defineStore('session', () => {
  const event = createEventHook()
  return { onReady(cb) { ${body} } }
})`,
      },
    ),
  ).toEqual(lines);
});

test.each([false, true])(
  "verifies the Sink listener with a prepared manifest: %s",
  async (prepared) => {
    const imports = [
      { name: "defineStore", from: "pinia" },
      { name: "createEventHook", from: "@vueuse/core" },
      { name: "tryOnScopeDispose", from: "@vueuse/core" },
      { name: "useDashboardLinksStore", from: "./app/composables/links" },
    ];
    const manifest: Record<string, string> = prepared
      ? {
          ".nuxt/doctor.manifest.json": JSON.stringify({
            generatedAt: new Date(Date.now() + 60_000).toISOString(),
            autoImportEnabled: true,
            autoImports: imports,
            runtimeAutoImports: imports,
          }),
        }
      : {};
    const files = { ...manifest, ...sinkTypeBarrel, "app/composables/links.ts": sinkStore };
    expect(await reportedLines(sinkRegistration, files)).toEqual([]);
    expect(
      await reportedLines(
        `watch(query, () => router.replace('/login'), { immediate: true })\n${sinkRegistration}`,
        files,
      ),
    ).toEqual([2]);
    expect(
      await reportedLines(
        sinkRegistration.replace(
          "linksStore.onLinkUpdate(",
          "linksStore.onLinkUpdate = cb => cb('now')\nlinksStore.onLinkUpdate(",
        ),
        files,
      ),
    ).toEqual([6]);
  },
);

test("verifies a store whose defineStore auto-import comes from @pinia/nuxt (sink app/pages/dashboard/link.vue:68)", async () => {
  const imports = [
    {
      name: "defineStore",
      from: "/app/node_modules/.pnpm/@pinia+nuxt@0.11.3/node_modules/@pinia/nuxt/dist/runtime/composables",
    },
    { name: "createEventHook", from: "@vueuse/core" },
    { name: "tryOnScopeDispose", from: "@vueuse/core" },
    { name: "useDashboardLinksStore", from: "./app/composables/links" },
  ];
  expect(
    await reportedLines(sinkRegistration, {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date(Date.now() + 60_000).toISOString(),
        autoImportEnabled: true,
        autoImports: imports,
        runtimeAutoImports: imports,
      }),
      ...sinkTypeBarrel,
      "app/composables/links.ts": sinkStore,
    }),
  ).toEqual([]);
});

test("stays quiet in an app with ssr: false (sink app/components/dashboard/migrate/Index.vue:61)", async () => {
  const watcher = "watch(() => route.query.tab, () => router.replace('/x'), { immediate: true })";
  expect(await reportedLines(watcher)).toEqual([2]);
  expect(
    await reportedLines(watcher, {
      "nuxt.config.ts": "export default defineNuxtConfig({ ssr: false })",
    }),
  ).toEqual([]);
});

const layeredSpa = {
  "nuxt.config.ts": "export default defineNuxtConfig({ ssr: false, extends: ['./layer'] })",
  "layer/nuxt.config.ts": "export default defineNuxtConfig({})",
  "app/pages/index.vue": "<script setup>router.replace('/login')</script>",
  "layer/app/pages/from-layer.vue": "<script setup>router.replace('/login')</script>",
};

test.each([false, true])(
  "uses resolved SSR settings in an app with an inherited layer (ssr: %s)",
  async (ssr) => {
    const result = await runRuleFixture({
      framework: "nuxt",
      rule: noRouterNavigationInSetup,
      files: {
        ...layeredSpa,
        ".nuxt/doctor.manifest.json": layeredSpaManifest(ssr),
      },
    });
    expect(result.diagnostics).toHaveLength(ssr ? 2 : 0);
  },
);

function layeredSpaManifest(ssr: boolean) {
  return JSON.stringify({
    generatedAt: new Date(Date.now() + 60_000).toISOString(),
    ssr,
    layers: [
      { root: ".", srcDir: "app", priority: 0 },
      { root: "layer", srcDir: "app", priority: 1 },
    ],
  });
}

test("reports setup navigation in a nested SSR page under a SPA root", async () => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noRouterNavigationInSetup,
    files: {
      "nuxt.config.ts": "export default defineNuxtConfig({ ssr: false })",
      "demo/nuxt.config.ts": "export default defineNuxtConfig({ ssr: true })",
      "demo/app/pages/index.vue": "<script setup>router.replace('/login')</script>",
    },
  });
  expect(result.diagnostics).toHaveLength(1);
});

test("reports setup navigation in an independent SSR app alongside a layered SPA", async () => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noRouterNavigationInSetup,
    files: {
      ...layeredSpa,
      ".nuxt/doctor.manifest.json": layeredSpaManifest(false),
      "demo/nuxt.config.ts": "export default defineNuxtConfig({ ssr: true })",
      "demo/app/pages/index.vue": "<script setup>router.replace('/login')</script>",
    },
  });
  expect(result.diagnostics.map(({ file }) => file)).toContainEqual(
    expect.stringMatching(/(?:^|\/)demo\/app\/pages\/index\.vue$/),
  );
});

test("reports setup navigation in a nested SPA component rendered by an SSR app", async () => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noRouterNavigationInSetup,
    files: {
      "nuxt.config.ts": "export default defineNuxtConfig({ ssr: true })",
      "app/pages/index.vue": `<script setup>
import Redirect from '../../demo/app/components/Redirect.vue'
</script>
<template><Redirect /></template>`,
      "demo/nuxt.config.ts": "export default defineNuxtConfig({ ssr: false })",
      "demo/app/components/Redirect.vue": "<script setup>router.replace('/login')</script>",
    },
  });
  expect(result.diagnostics).toHaveLength(1);
});

test("keeps reporting when an on* callback cannot be verified", async () => {
  expect(await reportedLines(sinkRegistration)).toEqual([5]);
  expect(
    await reportedLines(sinkRegistration, {
      "app/composables/links.ts": sinkStore.replace("tryOnScopeDispose(off)", "callback('now')"),
    }),
  ).toEqual([5]);
  expect(
    await reportedLines(sinkRegistration, {
      "app/composables/links.ts": sinkStore,
      "app/utils/hooks.ts": "export const createEventHook = () => ({ on(cb) { cb() } })",
    }),
  ).toEqual([5]);
  expect(
    await reportedLines(`const useSession = () => ({ onReady(cb) { cb() } })
const store = useSession()
store.onReady(() => router.replace('/login'))`),
  ).toEqual([4]);
  expect(
    await reportedLines(`const useSession = () => ({ onReady(cb) { cb() } })
let store = useSession()
store = useSession()
store.onReady(() => router.replace('/login'))`),
  ).toEqual([5]);
});

test.each([
  ["const active = useRouter(); const router = active; router.push('/login')", [2]],
  ["const queue = []; const router = queue; router.push(123)", []],
  ["const router = other; const other = router; router.push(123)", []],
  ["const router = { push: console.log }; router.push('log')", []],
  ["const router = [] as string[]; router.push('item')", []],
  [
    "const useRouter = () => ({ replace: console.log }); const router = useRouter(); router.replace('log')",
    [],
  ],
  ["import { useRouter } from './queue'; const router = useRouter(); router.push('log')", []],
  ["const router = useRouter(); router[push]('item')", []],
  [
    "import { useRouter as current } from 'vue-router'; const nav = current(); nav.replace('/login')",
    [2],
  ],
  ["import * as app from '#app'; app.useRouter().push('/login')", [2]],
  ["let router = useRouter(); router.replace('/login')", [2]],
  ["let router = useRouter(); router = queue; router.push('log')", []],
  ["useRouter().push('/login')", [2]],
  ["const nav = useRouter(); onMounted(() => nav.push('/login'))", []],
  ["const { $router: router } = useNuxtApp(); router.push('/login')", [2]],
  ["const app = useNuxtApp(); const { $router: nav } = app; nav.replace('/login')", [2]],
  ["const { $router: router } = fake; router.push('log')", []],
  ["const { $other: router, $router: nav } = useNuxtApp(); router.push('log')", []],
  ["const { [key]: router } = useNuxtApp(); router.push('log')", []],
  ["const router = useNuxtApp().$router; router.replace('/login')", [2]],
] as const)("checks which object receives the navigation call: %s", async (source, expected) => {
  expect(await reportedLines(source)).toEqual(expected);
});

test("ignores a project auto-import that shadows useRouter", async () => {
  const imports = [{ name: "useRouter", from: "./app/composables/queue" }];
  expect(
    await reportedLines("const router = useRouter(); router.push('log')", {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date(Date.now() + 60_000).toISOString(),
        autoImportEnabled: true,
        autoImports: imports,
        runtimeAutoImports: imports,
      }),
    }),
  ).toEqual([]);
});

test.each([
  "const { $router: router } = useNuxtApp(); router.push('/login')",
  "import { useRouter } from '#imports'; const router = useRouter(); router.push('/login')",
])("recognizes Nuxt built-ins with a partial manifest: %s", async (script) => {
  expect(
    await reportedLines(script, {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date(Date.now() + 60_000).toISOString(),
        autoImportEnabled: true,
      }),
    }),
  ).toEqual([2]);
});

test("keeps checking the built-in router with modules before manifest generation", async () => {
  expect(
    await reportedLines("const router = useRouter(); router.push('/login')", {
      "nuxt.config.ts": "export default defineNuxtConfig({ modules: ['@vueuse/nuxt'] })",
    }),
  ).toEqual([2]);
});
