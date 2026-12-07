import { expect, test } from "vite-plus/test";
import { noBrowserGlobalInUniversalCode } from "../../../src/rule-packs/nuxt/rules/nuxt.ts";
import { runRuleFixture } from "../../../src/core/testkit.ts";

async function reportedLines(file: string, code: string) {
  const { diagnostics } = await runRuleFixture({
    rule: noBrowserGlobalInUniversalCode,
    framework: "nuxt",
    files: { [file]: code },
  });
  return diagnostics.map((item) => item.range?.line).sort();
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
