import { expect, test } from "vite-plus/test";
import { noBrowserGlobalInUniversalCode } from "../../../src/rule-packs/nuxt/rules/nuxt.ts";
import { preferUseWindowSize } from "../../../src/rule-packs/nuxt/rules/vueuse.ts";
import { runRuleFixture } from "../../../src/core/testkit.ts";

async function reportedLines(file: string, code: string) {
  const { diagnostics } = await runRuleFixture({
    rule: noBrowserGlobalInUniversalCode,
    framework: "nuxt",
    files: { [file]: code },
  });
  return diagnostics.map((item) => item.range?.line ?? 0).sort((left, right) => left - right);
}

const throttledScroll = (extra: string) => `import { useThrottleFn } from '@vueuse/core'

export default function useScroll() {
  const progress = ref(0)
  const updateProgress = useThrottleFn(() => {
    progress.value = window.scrollY / document.body.clientHeight
  }, 100)
  ${extra}
  onMounted(() => window.addEventListener('scroll', updateProgress))
  onUnmounted(() => window.removeEventListener('scroll', updateProgress))
  return { progress }
}
`;

test("agency-os composables/useScroll.ts:7 skips a throttled callback only mounted code runs", async () => {
  expect(await reportedLines("app/composables/useScroll.ts", throttledScroll(""))).toEqual([]);
});

test("a throttled callback the composable body runs is still reported", async () => {
  expect(
    await reportedLines("app/composables/useScroll.ts", throttledScroll("updateProgress()")),
  ).toEqual([6, 6]);
});

test("an aliased VueUse rate limiter still defers its callback", async () => {
  const code = throttledScroll("")
    .replace("import { useThrottleFn }", "import { useThrottleFn as limit }")
    .replace("= useThrottleFn(", "= limit(");
  expect(await reportedLines("app/composables/useScroll.ts", code)).toEqual([]);
});

test.each(["lodash/throttle", "lodash/debounce", "lodash-es/throttle.js"])(
  "a default import from %s defers its callback but setup can still invoke it",
  async (source) => {
    const code = (extra: string) =>
      throttledScroll(extra)
        .replace("import { useThrottleFn } from '@vueuse/core'", `import limit from '${source}'`)
        .replace("= useThrottleFn(", "= limit(");
    expect(await reportedLines("app/composables/useScroll.ts", code(""))).toEqual([]);
    expect(await reportedLines("app/composables/useScroll.ts", code("updateProgress()"))).toEqual([
      6, 6,
    ]);
  },
);

test("a local wrapper can shadow a default rate limiter import", async () => {
  expect(
    await reportedLines(
      "app/pages/index.vue",
      `<script setup lang="ts">
import limit from 'lodash/throttle'
function setupListener() {
  function limit(fn: () => void) { fn(); return fn }
  const update = limit(() => { console.log(window.innerWidth) })
  onMounted(update)
}
setupListener()
</script>`,
    ),
  ).toEqual([5]);
});

test.each([
  [
    "a distinct same-named method called in setup",
    "const controller = { refresh() { load() } }; controller.refresh()",
    [2],
  ],
  ["a genuine cycle with only a mounted entry", "", []],
  ["a genuine cycle with a setup entry", "load(1)", [2]],
])("caller tracing handles %s", async (_label, entry, lines) => {
  const { diagnostics } = await runRuleFixture({
    rule: preferUseWindowSize,
    framework: "nuxt",
    files: {
      "app/pages/index.vue": `<script setup>
function refresh(depth) { console.log(window.innerWidth); if (depth > 0) load(depth - 1) }
function load(depth) { refresh(depth) }
${entry}
onMounted(load)
</script>`,
    },
  });
  expect(diagnostics.map(({ range }) => range?.line)).toEqual(lines);
});

const quoteListener = (
  extra: string,
) => `export const useQuoteContent = (containerRef: Ref<HTMLElement | null>) => {
  const scrollToFloor = (floor: number) => {
    document.querySelector(\`[id^="\${floor}."]\`)?.scrollIntoView()
  }
  const onClick = (event: MouseEvent) => {
    scrollToFloor(Number((event.target as HTMLElement).dataset.floor))
  }
  const setup = () => containerRef.value?.addEventListener('click', onClick)
  const cleanup = () => containerRef.value?.removeEventListener('click', onClick)
  ${extra}
  watch(containerRef, (element, previous) => {
    if (previous) cleanup()
    if (element) nextTick(setup)
  }, { flush: 'post' })
}
`;

test("kun-galgame composables/topic/useQuoteContent.ts:42 skips a function only a DOM listener calls", async () => {
  expect(await reportedLines("app/composables/useQuoteContent.ts", quoteListener(""))).toEqual([]);
});

test("a listener the composable also calls during setup is still reported", async () => {
  expect(
    await reportedLines(
      "app/composables/useQuoteContent.ts",
      quoteListener("onClick(new MouseEvent('click'))"),
    ),
  ).toEqual([3]);
});

const mask = (
  extra: string,
) => `export function useMask(options: { getContainer?: () => HTMLElement } = {}) {
  const { getContainer = () => document.body } = options
  function show() {
    getContainer().append('masked')
  }
  ${extra}
  return { show }
}
`;

test("elk composables/mask.ts:13 skips a default value only a returned function calls", async () => {
  expect(await reportedLines("app/composables/mask.ts", mask(""))).toEqual([]);
});

test("a default value the composable calls during setup is still reported", async () => {
  expect(await reportedLines("app/composables/mask.ts", mask("getContainer()"))).toEqual([2]);
});

const templateListener = (usage: string) => `<script setup>
const { getContainer = () => document.body } = {}
${usage}
</script>
<template><button @click="getContainer" /></template>`;

test("a template listener does not hide a setup call", async () => {
  expect(await reportedLines("app/pages/index.vue", templateListener("getContainer()"))).toEqual([
    2,
  ]);
});

test("a template listener can be the only use of a default callback", async () => {
  expect(await reportedLines("app/pages/index.vue", templateListener(""))).toEqual([]);
});

test("a template listener can share a default callback with mounted code", async () => {
  expect(
    await reportedLines("app/pages/index.vue", templateListener("onMounted(getContainer)")),
  ).toEqual([]);
});

test("a local wrapper named like a rate limiter can execute eagerly", async () => {
  expect(
    await reportedLines(
      "app/pages/index.vue",
      `<script setup lang="ts">
import { useThrottleFn } from '@vueuse/core'
function setupListener() {
  function useThrottleFn(fn: () => void) { fn(); return fn }
  const update = useThrottleFn(() => { console.log(window.innerWidth) })
  onMounted(update)
}
setupListener()
</script>`,
    ),
  ).toEqual([5]);
});

test("removing a listener still evaluates a setup call that creates it", async () => {
  expect(
    await reportedLines(
      "app/composables/useListener.ts",
      `export function useListener(target: EventTarget) {
  function makeHandler() {
    console.log(window.innerWidth)
    return () => {}
  }
  target.removeEventListener('click', makeHandler())
}`,
    ),
  ).toEqual([3]);
});

test("a parenthesized default callback can be mounted-only", async () => {
  expect(
    await reportedLines(
      "app/composables/useMask.ts",
      `export function useMask(options = {}) {
  const { getContainer = (() => document.body) } = options
  onMounted(() => getContainer())
}`,
    ),
  ).toEqual([]);
});
