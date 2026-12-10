import { expect, test } from "vite-plus/test";
import { runNuxtAppRuleFixture } from "../../rule-fixtures.ts";
import { noTimeDependentRenderWithoutNuxtTimeOrClientOnly } from "../../../src/rule-packs/nuxt/rules/nuxt/no-time-dependent-render-without-nuxt-time-or-client-only.ts";

async function reportedLines(source: string) {
  const result = await runNuxtAppRuleFixture(
    noTimeDependentRenderWithoutNuxtTimeOrClientOnly,
    source,
  );
  return result.diagnostics.map((item) => item.range?.line);
}

test.each([
  ["true", "value.stable", []],
  ["null", "value.stable", []],
  ["true", "value[true]", [2]],
])("projects a time-dependent [%s] property into %s", async (key, expression, lines) => {
  expect(
    await reportedLines(`<script setup lang="ts">
function clock() { return Date.now() }
const value = { stable: 'ready', [${key}]: clock() }
</script><template>{{ ${expression} }}</template>`),
  ).toEqual(lines);
});

test("follows a rendered call to a static boolean method", async () => {
  expect(
    await reportedLines(`<script setup lang="ts">
class Clock { static [true]() { return Date.now() } }
const time = Clock[true]()
</script><template>{{ time }}</template>`),
  ).toEqual([2]);
});

test.each([
  ["field", "static #time: number", "Clock.#time = Date.now(); return Clock.#time"],
  ["method", "static #read() { return Date.now() }", "return Clock.#read()"],
])("follows a private static %s into rendered output", async (_kind, member, body) => {
  expect(
    await reportedLines(`<script setup lang="ts">
class Clock { ${member}; static render() { ${body} } }
const time = Clock.render()
</script><template>{{ time }}</template>`),
  ).toEqual([2]);
});

test.each([
  ["time", "Clock.time"],
  ["['#time']", "Clock['#time']"],
])("does not project a private static field write onto %s", async (key, read) => {
  expect(
    await reportedLines(`<script setup lang="ts">
class Clock {
  static #time: number
  static ${key} = 0
  static render() { Clock.#time = Date.now(); return ${read} }
}
const time = Clock.render()
</script><template>{{ time }}</template>`),
  ).toEqual([]);
});

test.each(["read", "#read"])(
  "does not resolve a public %s call to a private method",
  async (key) => {
    expect(
      await reportedLines(`<script setup lang="ts">
class Clock {
  static #read() { return Date.now() }
  static ['${key}']() { return 0 }
  static render() { return Clock['${key}']() }
}
const time = Clock.render()
</script><template>{{ time }}</template>`),
    ).toEqual([]);
  },
);

test.each([
  ["new Date(value.year, value.month - 1, 1)"],
  ["new Date(value)"],
  ["new Date(now.value - 844 * 1_000)"],
])("does not treat Date construction from inputs as time-dependent: %s", async (expression) => {
  const lines = await reportedLines(`<script setup lang="ts">
const value = { year: 2026, month: 10 }
const now = useState("clock", () => 0)
const label = new Intl.DateTimeFormat("en").format(${expression})
</script>
<template><span>{{ label }}</span></template>`);
  expect(lines).toEqual([]);
});

test.each([["new Date()"], ["Date.now()"], ["new Date(Date.now() - 1_000)"]])(
  "still reports current-time reads rendered during SSR: %s",
  async (expression) => {
    const lines = await reportedLines(`<script setup lang="ts">
const label = String(${expression})
</script>
<template><span>{{ label }}</span></template>`);
    expect(lines).toEqual([2]);
  },
);

test("ignores time output rendered only inside ClientOnly", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template><ClientOnly><span>{{ label }}</span></ClientOnly></template>`);
  expect(lines).toEqual([]);
});

test("ignores direct interpolation rendered only inside ClientOnly", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template><ClientOnly>{{ label }}</ClientOnly></template>`);
  expect(lines).toEqual([]);
});

test("reports time output outside ClientOnly in a file that also uses ClientOnly", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const clientLabel = String(Date.now())
const label = String(new Date())
</script>
<template>
  <div>
    <ClientOnly><span>{{ clientLabel }}</span></ClientOnly>
    <span>{{ label }}</span>
  </div>
</template>`);
  expect(lines).toEqual([3]);
});

test("reports time output outside NuxtTime in a file that also uses NuxtTime", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template>
  <div>
    <NuxtTime :datetime="Date.now()" />
    <span>{{ label }}</span>
  </div>
</template>`);
  expect(lines).toEqual([2]);
});

test("reports time output in a ClientOnly fallback slot rendered during SSR", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template><ClientOnly><span>live</span><template #fallback>{{ label }}</template></ClientOnly></template>`);
  expect(lines).toEqual([2]);
});

test("ignores an unused ClientOnly placeholder when fallback is present", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template><ClientOnly><span>live</span><template #fallback>stable</template><template #placeholder>{{ label }}</template></ClientOnly></template>`);
  expect(lines).toEqual([]);
});

test("reports the ClientOnly placeholder when fallback is absent", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template><ClientOnly><span>live</span><template #placeholder>{{ label }}</template></ClientOnly></template>`);
  expect(lines).toEqual([2]);
});

test.each([
  ['<ClientOnly :fallback="label"><span>live</span></ClientOnly>'],
  ['<ClientOnly :title="label"><span>live</span></ClientOnly>'],
])("reports time output bound on ClientOnly, which SSR renders: %s", async (template) => {
  const lines = await reportedLines(`<script setup lang="ts">
const label = String(Date.now())
</script>
<template>${template}</template>`);
  expect(lines).toEqual([2]);
});

test.each([
  ['<NuxtTime v-if="show" :datetime="stable" />'],
  ['<NuxtTime v-show="show" :datetime="stable" />'],
  ['<span v-if="!stable" /><NuxtTime v-else-if="show" :datetime="stable" />'],
  ['<NuxtTime v-for="item in (show ? [stable] : [])" :key="item" :datetime="item" />'],
])("reports a time-dependent control directive on NuxtTime: %s", async (template) => {
  const lines = await reportedLines(`<script setup lang="ts">
const stable = "2026-01-01"
const show = new Date().getSeconds() < 30
</script>
<template>${template}</template>`);
  expect(lines).toEqual([3]);
});

test("ignores the time value NuxtTime formats", async () => {
  const lines = await reportedLines(`<script setup lang="ts">
const now = Date.now()
</script>
<template><NuxtTime v-if="true" :datetime="now" /></template>`);
  expect(lines).toEqual([]);
});

test.each(["trail.at(-1)", "trail. at(-1)", "trail?. at(-1)", "trail./* last */at(-1)"])(
  "ignores a local time name used only as a member call (DocsL10nEditor.vue:304): %s",
  async (expression) => {
    const lines = await reportedLines(`<script setup lang="ts">
const known = ref(new Map<string, { status: string, at: number }>())
const trail = ref<string[]>([])
async function save() {
  const response = await $fetch("/api/save", { method: "POST" })
  const at = Date.now()
  known.value.set("key", { status: response.status, at })
}
</script>
<template>
  <span>{{ ${expression} }}</span>
  <button @click="save">Save</button>
</template>`);
    expect(lines).toEqual([]);
  },
);

test.each(["at", "String(at)"])(
  "still reports a local time name read in an interpolation: %s",
  async (expression) => {
    const lines = await reportedLines(`<script setup lang="ts">
const trail = ref<string[]>([])
const at = Date.now()
</script>
<template><span>{{ trail.at(-1) }} {{ ${expression} }}</span></template>`);
    expect(lines).toEqual([3]);
  },
);

test("nuxt-ui-dashboard HomeSales.vue: a useAsyncData handler reads the clock once on the server", async () => {
  expect(
    await reportedLines(`<script setup lang="ts">
const { data } = await useAsyncData('sales', async () => {
  const now = new Date()
  return { at: now.getTime(), id: Date.now() }
})
</script><template><p>{{ data?.at }}</p></template>`),
  ).toEqual([]);
});

test("agency-os layers/portal projects/[id].vue: a Math.random() async data key never renders", async () => {
  expect(
    await reportedLines(`<script setup lang="ts">
const { data } = await useAsyncData('project-' + Math.random(), () => $fetch('/api/p'))
</script><template><p>{{ data }}</p></template>`),
  ).toEqual([]);
});

test.each(["useAsyncData", "useLazyAsyncData"])(
  "%s exempts inline handlers only when the options preserve payload reuse",
  async (composable) => {
    for (const [args, lines] of [
      ["'clock', async () => Date.now()", []],
      ["async () => Date.now(), { lazy: true }", []],
      ["'clock', async () => Date.now(), { serialize: true, getCachedData: null }", []],
      ["'clock', async () => Date.now(), { ['getCachedData']: () => undefined }", [2]],
      ["async () => Date.now(), { serialize: false }", [2]],
      ["'clock', async () => Date.now(), { ...options }", [2]],
      ["'clock', async () => Date.now(), options", [2]],
    ] as const) {
      expect(
        await reportedLines(`<script setup lang="ts">
const { data } = await ${composable}(${args})
</script><template><p>{{ data }}</p></template>`),
        args,
      ).toEqual(lines);
    }
  },
);

test.each(["useAsyncData", "useLazyAsyncData"])(
  "%s exempts transforms only when the options preserve payload reuse",
  async (composable) => {
    for (const [args, lines] of [
      [
        "'sales', async () => ({ total: 3 }), { transform: result => ({ ...result, at: Date.now() }) }",
        [],
      ],
      [
        "async () => ({ total: 3 }), { ['transform'](result) { return { ...result, at: Date.now() } } }",
        [],
      ],
      [
        "'sales', async () => ({}), { getCachedData: () => undefined, transform: () => ({ at: Date.now() }) }",
        [2],
      ],
      ["async () => ({}), { serialize: false, transform: () => ({ at: Date.now() }) }", [2]],
      ["'sales', async () => ({}), { transform: makeTransform(Date.now()) }", [2]],
    ] as const) {
      expect(
        await reportedLines(`<script setup lang="ts">
const { data } = await ${composable}(${args})
</script><template><p>{{ data?.at }}</p></template>`),
        args,
      ).toEqual(lines);
    }
  },
);

test.each([
  ["transform", "stamp.value = Date.now(); return result"],
  ["transform", "const now = Date.now(); stamp.value = now; return result"],
  ["transform", "await Promise.resolve(); stamp.value = Date.now(); return result"],
  ["handler", "stamp.value = Date.now(); return { total: 3 }"],
])("reports rendered setup writes in an async-data %s: %s", async (callback, body) => {
  for (const composable of ["useAsyncData", "useLazyAsyncData"]) {
    const args =
      callback === "handler"
        ? `async () => { ${body} }`
        : `async () => ({ total: 3 }), { transform: async result => { ${body} } }`;
    expect(
      await reportedLines(`<script setup lang="ts">
const stamp = ref(0)
const { data } = await ${composable}('sales', ${args})
</script><template><p>{{ stamp }} {{ data?.total }}</p></template>`),
      composable,
    ).toEqual([3]);
  }
});

test.each([
  ["an unrendered ref", "", "stamp.value = Date.now()", "data?.total"],
  ["a shadowed ref", "", "const stamp = ref(0); stamp.value = Date.now()", "stamp"],
  ["server fetching disabled", "server: false,", "stamp.value = Date.now()", "stamp"],
  ["initial fetching disabled", "immediate: false,", "stamp.value = Date.now()", "stamp"],
])("ignores a payload-backed transform with %s", async (_name, options, body, rendered) => {
  expect(
    await reportedLines(`<script setup lang="ts">
const stamp = ref(0)
const { data } = await useAsyncData('sales', async () => ({ total: 3 }), {
  ${options} transform: result => { ${body}; return result }
})
</script><template><p>{{ ${rendered} }}</p></template>`),
  ).toEqual([]);
});

test.each([
  ["a footer year", "const year = new Date().getFullYear()", "{{ year }}", [2]],
  ["a rendered date", "const now = new Date()", "{{ now.toISOString() }}", [2]],
  ["a rendered timestamp", "const year = new Date().getTime()", "{{ year }}", [2]],
])("%s", async (_name, script, template, lines) => {
  expect(
    await reportedLines(`<script setup lang="ts">
${script}
</script><template><p>${template}</p></template>`),
  ).toEqual(lines);
});

test("a time value outside the async data handler still reports", async () => {
  expect(
    await reportedLines(`<script setup lang="ts">
const stamp = Date.now()
const { data } = await useAsyncData('sales', async () => new Date().getTime())
</script><template><p>{{ stamp }}</p></template>`),
  ).toEqual([2]);
});
