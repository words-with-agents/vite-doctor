import { parseSync } from "oxc-parser";
import { expect, test, vi } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noIndexKeyOnStatefulList } from "../../../src/rule-packs/vue/rules/vue/no-index-key-on-stateful-list.ts";
import { requireVForKey } from "../../../src/rule-packs/vue/rules/vue/require-v-for-key.ts";

vi.mock("oxc-parser", async (original) => {
  const parser = await original<typeof import("oxc-parser")>();
  return { ...parser, parseSync: vi.fn(parser.parseSync) };
});

async function scriptParses(lists: number) {
  vi.mocked(parseSync).mockClear();
  const { diagnostics } = await runProjectFixture({
    framework: "vue",
    rules: [requireVForKey, noIndexKeyOnStatefulList],
    files: {
      "app.vue": `<script lang="ts">
import Row from './Row.vue'
</script>
<script setup lang="ts">
interface Item { id: number; name: string }
const items = ref<Item[]>([])
</script>
<template><div>${'<Row v-for="item in items" /><Row v-for="(item, index) in items" :key="index" />'.repeat(lists)}</div></template>`,
      "Row.vue": `<script setup lang="ts">\nconst open = ref(false)\n</script>\n<template><p @click="open = !open" /></template>`,
    },
  });
  expect(diagnostics).toHaveLength(lists * 2);
  for (const diagnostic of diagnostics) expect(JSON.stringify(diagnostic)).toContain("item.id");
  return vi.mocked(parseSync).mock.calls.filter(([file]) => file.endsWith("app.vue")).length;
}

test("parses a component's script the same number of times however many lists it has", async () => {
  const single = await scriptParses(1);
  expect(single).toBeGreaterThan(0);
  expect(await scriptParses(20)).toBe(single);
});
