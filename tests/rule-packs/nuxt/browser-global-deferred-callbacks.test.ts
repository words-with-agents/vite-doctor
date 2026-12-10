import { expect, test } from "vite-plus/test";
import { noBrowserGlobalInUniversalCode } from "../../../src/rule-packs/nuxt/rules/nuxt.ts";
import { runRuleFixture } from "../../../src/core/testkit.ts";

async function reported(files: Record<string, string>) {
  const result = await runRuleFixture({
    rule: noBrowserGlobalInUniversalCode,
    framework: "nuxt",
    files,
  });
  return result.diagnostics
    .map((item) => `${item.file?.replace(/^.*?\/app\//, "app/")}:${item.range?.line}`)
    .sort();
}

const gridMenus = `export function createExcelExportMenuItems(params: { node?: { data?: Record<string, string> } }, exportAction: () => void) {
  const items = [{ name: 'Export', action: exportAction }]
  const sku = params.node?.data?.sku
  if (sku) {
    items.push({
      name: 'Copy SKU',
      action: () => navigator.clipboard.writeText(sku),
    })
  }
  return items
}

export function productContextMenuItems(product: (params: { node: unknown }) => { name: string, sku?: string } | undefined) {
  return (params: { node: unknown, defaultItems?: string[] }) => {
    const target = product(params)
    const productItems = target?.sku
      ? [
          { name: 'Copy name', action: () => navigator.clipboard.writeText(target.name) },
          { name: 'Copy SKU', action: () => navigator.clipboard.writeText(target.sku!) },
        ]
      : []
    return [...productItems, ...(params.defaultItems ?? [])]
  }
}
`;

test("AG Grid menu actions that a column definition built during setup holds are not reported (Quiver Portal app/utils/aggrid.ts:64)", async () => {
  expect(
    await reported({
      "app/utils/aggrid.ts": gridMenus,
      "app/components/SkuTable.vue": `<script setup lang="ts">
import { productContextMenuItems } from '~/utils/aggrid'
function productColumns(colId: string) {
  const productOf = ({ node }: { node: unknown }) => node ? { name: colId, sku: colId } : undefined
  return [{ colId, contextMenuItems: productContextMenuItems(productOf) }]
}
const columnDefs = computed(() => [...productColumns('replaced'), ...productColumns('replacing')])
</script>
<template><AgGridVue :column-defs="columnDefs" /></template>`,
    }),
  ).toEqual([]);
});

test("a menu action pushed into the items a grid callback returns is not reported (Quiver Portal app/utils/aggrid.ts:41)", async () => {
  expect(
    await reported({
      "app/utils/aggrid.ts": gridMenus,
      "app/components/DashboardTable.vue": `<script setup lang="ts">
import { createExcelExportMenuItems } from '~/utils/aggrid'
function getContextMenuItems(params: { node?: { data?: Record<string, string> }, api: { exportDataAsExcel(): void } }) {
  return createExcelExportMenuItems(params, () => params.api.exportDataAsExcel())
}
</script>
<template><AgGridVue :get-context-menu-items="getContextMenuItems" /></template>`,
    }),
  ).toEqual([]);
});

test("helpers that only Chart.js scriptable options and legend callbacks call are not reported (Quiver Portal InventoryChart.vue:181, chartLegendMarker.ts:15)", async () => {
  expect(
    await reported({
      "app/utils/chartLegendMarker.ts": `const markers: Record<string, HTMLImageElement> = {}
export function getLegendMarker(fill: string) {
  if (!markers[fill]) {
    const ratio = window.devicePixelRatio || 1
    const canvas = document.createElement('canvas')
    canvas.width = 16 * ratio
    markers[fill] = new Image(16, 16)
  }
  return markers[fill]
}
`,
      "app/components/InventoryChart.vue": `<script setup lang="ts">
import { getLegendMarker } from '~/utils/chartLegendMarker'
const props = defineProps<{ points: { x: string, y: number }[] }>()
function createPattern(context: CanvasRenderingContext2D, color: string) {
  const tile = document.createElement('canvas')
  return context.createPattern(tile, 'repeat') ?? color
}
function getPattern(ctx: { chart: { ctx: CanvasRenderingContext2D } }, hover = false) {
  return createPattern(ctx.chart.ctx, hover ? 'red' : 'blue')
}
function overdueDataset(points: { x: string, y: number }[]) {
  if (!points.length)
    return []
  return [{
    type: 'bar' as const,
    backgroundColor: getPattern,
    hoverBackgroundColor: (ctx: { chart: { ctx: CanvasRenderingContext2D } }) => getPattern(ctx, true),
    data: points,
  }]
}
const chartData = computed(() => ({ datasets: [{ data: props.points }, ...overdueDataset(props.points)] }))
const chartOptions = computed(() => ({
  plugins: {
    legend: {
      labels: {
        generateLabels: (chart: { data: { datasets: unknown[] } }) => chart.data.datasets.map(() => ({ pointStyle: getLegendMarker('transparent') })),
      },
    },
  },
}))
</script>
<template><Bar :data="chartData" :options="chartOptions" /></template>`,
    }),
  ).toEqual([]);
});

test("a helper whose own code runs the global while a page sets up is still reported", async () => {
  expect(
    await reported({
      "app/utils/size.ts": `export function readWidth() {
  const read = () => window.innerWidth
  return read()
}

export function readHeights(rows: number[]) {
  return rows.map(() => window.innerHeight)
}

export function menuWidth() {
  return {
    width: window.innerWidth,
    onSelect: () => navigator.clipboard.writeText('x'),
  }
}

export function readName() {
  const api = { load: () => window.name }
  return api.load()
}

export function viewport() {
  return { get height() { return window.innerHeight } }
}
`,
      "app/pages/index.vue": `<script setup lang="ts">
import { menuWidth, readHeights, readName, readWidth, viewport } from '~/utils/size'
const width = readWidth()
const heights = readHeights([1])
const menu = menuWidth()
const name = readName()
const height = viewport().height
</script>
<template><span>{{ width }} {{ heights }} {{ menu.width }} {{ name }} {{ height }}</span></template>`,
    }),
  ).toEqual([
    "app/utils/size.ts:12",
    "app/utils/size.ts:18",
    "app/utils/size.ts:2",
    "app/utils/size.ts:23",
    "app/utils/size.ts:7",
  ]);
});

test.each([
  ["a returned member", "return { read: () => window.innerWidth }", "makeReader().read()"],
  ["a returned closure", "return () => window.innerWidth", "makeReader()()"],
  [
    "a callback used by a sibling getter",
    "return { read: () => window.innerWidth, get width() { return this.read() } }",
    "makeReader().width",
  ],
  [
    "a returned callback accessed with a dynamic key",
    "return { read: () => window.innerWidth }",
    "makeReader()[String('read')]()",
  ],
  [
    "an inserted array callback",
    "const readers = []; readers.push(() => window.innerWidth); return readers[0]()",
    "makeReader()",
  ],
  [
    "an assigned member",
    "const api = {}; api.read = () => window.innerWidth; return api.read()",
    "makeReader()",
  ],
  [
    "a custom push",
    "const sink = { push: fn => fn() }; return sink.push(() => window.innerWidth)",
    "makeReader()",
  ],
  [
    "a reassigned array method",
    "const sink = []; sink.push = fn => fn(); return sink.push(() => window.innerWidth)",
    "makeReader()",
  ],
  [
    "a method named length",
    "const api = { length: () => window.innerWidth }; return api.length()",
    "makeReader()",
  ],
])("reports an eager call to %s", async (_label, body, call) => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function makeReader() { ${body} }`,
      "app/pages/index.vue": `<script setup lang="ts">
import { makeReader } from '~/utils/reader'
const width = ${call}
</script>
<template><span>{{ width }}</span></template>`,
    }),
  ).toEqual(["app/utils/reader.ts:1"]);
});

test("reports a computed callback the template calls, including a separate helper", async () => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function readWidth() { return window.innerWidth }`,
      "app/pages/index.vue": `<script setup lang="ts">
import { readWidth } from '~/utils/reader'
const api = computed(() => ({ read: () => readWidth(), name: () => window.name }))
</script>
<template><span>{{ api.read() }} {{ api.name() }}</span></template>`,
    }),
  ).toEqual(["app/pages/index.vue:3", "app/utils/reader.ts:1"]);
});

test.each([
  ["a sibling field", "const api = makeReader(); const width = api.label", "{{ width }}"],
  ["a discarded result", "makeReader()", ""],
  ["a separate mounted call", "makeReader(); onMounted(() => makeReader().read())", ""],
  [
    "a mounted consumer of a setup result",
    "const api = makeReader(); onMounted(() => api.read())",
    "",
  ],
  [
    "a sibling field in a template call",
    "const api = makeReader(); const format = (label) => label",
    "{{ format(api.label) }}",
  ],
  [
    "an uncalled callback reference",
    "const api = makeReader(); const reader = api.read; void reader",
    "",
  ],
])("does not report a callback when setup uses %s", async (_label, setup, template) => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function makeReader() {
  return { label: 'Width', read: () => window.innerWidth }
}`,
      "app/pages/index.vue": `<script setup lang="ts">
import { onMounted } from 'vue'
import { makeReader } from '~/utils/reader'
${setup}
</script>
<template><span>${template}</span></template>`,
    }),
  ).toEqual([]);
});

test.each([
  ["setup reads a sibling field", "const label = api.value.label", "{{ label }}", []],
  [
    "setup maps a computed callback",
    ";[1].map(api.value.reader.read)",
    "",
    ["app/pages/index.vue:3"],
  ],
  [
    "the template maps a computed callback",
    "",
    "{{ [1].map(api.reader.read) }}",
    ["app/pages/index.vue:3"],
  ],
  [
    "setup calls the callback",
    "const width = api.value.reader.read()",
    "{{ width }}",
    ["app/pages/index.vue:3"],
  ],
  ["the template reads a sibling field", "", "{{ String(api.reader.label) }}", []],
  ["the template calls the callback", "", "{{ api.reader.read() }}", ["app/pages/index.vue:3"]],
])("traces nested computed fields: %s", async (_label, setup, template, expected) => {
  expect(
    await reported({
      "app/pages/index.vue": `<script setup lang="ts">
import { computed } from 'vue'
const api = computed(() => ({ label: 'Width', reader: { label: 'Width', read: () => window.innerWidth } }))
${setup}
</script>
<template><span>${template}</span></template>`,
    }),
  ).toEqual(expected);
});

test("a callback can appear twice in the same deferred options object", async () => {
  expect(
    await reported({
      "app/pages/index.vue": `<script setup lang="ts">
function makeOptions() {
  const read = () => window.innerWidth
  const options = { onOpen: read, onClose: read }
  return options
}
const options = makeOptions()
</script>
<template><Chart :options="options" /></template>`,
    }),
  ).toEqual([]);
});

test("reports a stored callback invoked by a local component during SSR", async () => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function makeReader() { return { read: () => window.innerWidth } }`,
      "app/pages/index.vue": `<script setup lang="ts">
import ReadWidth from '../components/ReadWidth.vue'
import { makeReader } from '~/utils/reader'
const api = makeReader()
</script>
<template><ReadWidth :api="api" /></template>`,
      "app/components/ReadWidth.vue": `<script setup lang="ts">
const props = defineProps<{ api: { read(): number } }>()
</script>
<template><span>{{ props.api.read() }}</span></template>`,
    }),
  ).toEqual(["app/utils/reader.ts:1"]);
});

test("a callback assigned to a plain object that is only stored remains deferred", async () => {
  expect(
    await reported({
      "app/pages/index.vue": `<script setup lang="ts">
function makeOptions() {
  const options = { onOpen: () => 0 }
  options.onOpen = () => window.innerWidth
  return options
}
const options = makeOptions()
</script>
<template><Chart :options="options" /></template>`,
    }),
  ).toEqual([]);
});

test.each([
  [
    "a destructured callback",
    "const { read } = makeReader()\nconst width = read()",
    "{{ width }}",
    1,
  ],
  ["a template call", "", "{{ makeReader().read() }}", 1],
  ["an immediately called bound callback", "makeReader().read.bind(null)()", "", 1],
  ["a bound alias", "const read = makeReader().read.bind(null); read()", "", 1],
  ["an uncalled bound callback", "const read = makeReader().read.bind(null)", "", 0],
  [
    "eager construction of a mounted callback",
    "const api = makeReader(); onMounted(api.read())",
    "",
    1,
  ],
  [
    "eager construction in a conditional branch",
    "const api = makeReader(); onMounted(enabled ? api.read() : () => {})",
    "",
    1,
  ],
  [
    "a conditionally registered callback",
    "const api = makeReader(); onMounted(enabled ? api.read : () => {})",
    "",
    0,
  ],
  ["an eager array consumer in setup", "[1].map(makeReader().read)", "", 1],
  [
    "a conditionally registered inline callback",
    "onMounted(enabled ? () => window.innerWidth : () => {})",
    "",
    0,
  ],
  ["an eager array consumer in the template", "", "{{ [1].map(makeReader().read) }}", 1],
  ["an eager consumer of a stored alias", "const api = makeReader()", "{{ [1].map(api.read) }}", 1],
  [
    "an unrelated Object.assign write",
    "const api = makeReader(); Object.assign(api, {}, { ['label']: 'New' })",
    "{{ api.read() }}",
    1,
  ],
  [
    "an Object.assign replacement",
    "const api = makeReader(); Object.assign(api, { label: 'New' }, { read: () => 0 })",
    "{{ api.read() }}",
    0,
  ],
  [
    "an Object.assign replacement from a spread",
    "const api = makeReader(); const replacement = { read: () => 0 }; Object.assign(api, { ...replacement })",
    "{{ api.read() }}",
    0,
  ],
  [
    "a callback destructured before replacement",
    "const api = makeReader(); const { read: saved } = api; api.read = () => 0; saved()",
    "",
    1,
  ],
  [
    "a callback destructured after replacement",
    "const api = makeReader(); api.read = () => 0; const { read } = api; read()",
    "",
    0,
  ],
  [
    "a write after an alias is reassigned",
    "const api = makeReader(); let other = api; other = { read: () => 0, label: '' }; other.read = () => 1",
    "{{ api.read() }}",
    1,
  ],
  [
    "a write before an alias is reassigned",
    "const api = makeReader(); let other = api; other.read = () => 0; other = { read: () => 1, label: '' }",
    "{{ api.read() }}",
    0,
  ],
  [
    "a write after a conditional alias reassignment",
    "const api = makeReader(); let other = api; if (false) other = { read: () => 0, label: '' }; other.read = () => 1",
    "{{ api.read() }}",
    0,
  ],
  [
    "a shadowing loop alias",
    "const api = makeReader(); const rows = [{ read: () => 0 }]",
    '<i v-for="api in rows">{{ [1].map(api.read) }}</i>',
    0,
  ],
  [
    "a loop source evaluated outside the alias scope",
    "const api = makeReader()",
    '<i v-for="api in [api.read()]">{{ api }}</i>',
    1,
  ],
  [
    "a shadowing scoped slot alias",
    "const api = makeReader()",
    '<List v-slot="{ api }">{{ [1].map(api.read) }}</List>',
    0,
  ],
  [
    "a condition evaluated before its loop alias is bound",
    "const api = makeReader(); const rows = []",
    '<i v-for="api in rows" v-if="api.read()">{{ api }}</i>',
    1,
  ],
  ["an eager local helper", "const invoke = fn => fn(); invoke(makeReader().read)", "", 1],
  [
    "an overwritten property in a local helper",
    "const run = fn => { const api = { fn }; api.fn = () => 0; return api.fn() }; run(makeReader().read)",
    "",
    0,
  ],
  [
    "an untouched property in a local helper",
    "const run = fn => { const api = { fn, label: '' }; api.label = 'Width'; return api.fn() }; run(makeReader().read)",
    "",
    1,
  ],
  ["a lazy local helper", "const wrap = fn => () => fn(); wrap(makeReader().read)", "", 0],
  ["a sparse map", "[,].map(makeReader().read)", "", 0],
  ["a singleton reduce", "[1].reduce(makeReader().read)", "", 0],
  ["an empty Array.from", "Array.from([], makeReader().read)", "", 0],
  [
    "a shadowed Array",
    "const Array = { from: (_, fn) => fn }; Array.from([1], makeReader().read)",
    "",
    0,
  ],
  ["an empty template map", "", "{{ [].map(makeReader().read) }}", 0],
  [
    "a custom template map",
    "const lazy = { map: fn => ({ run: fn }) }",
    "{{ lazy.map(makeReader().read) }}",
    0,
  ],
  ["an unreassigned let", "let api = makeReader()\nconst width = api.read()", "{{ width }}", 1],
  ["a destructured sibling field", "const { label } = makeReader()", "{{ label }}", 0],
  [
    "a handler passed to withModifiers",
    "import { withModifiers } from 'vue'",
    `<button :onClick="withModifiers(makeReader().read, ['stop'])"></button>`,
    0,
  ],
  ["a template argument", "", "{{ Boolean(makeReader().read) }}", 0],
  [
    "a setup argument",
    "declare function register(fn: () => number): void\nregister(makeReader().read)",
    "{{ 1 }}",
    0,
  ],
])("traces %s of a factory result", async (_label, setup, template, count) => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function makeReader() { return { label: 'Width', read: () => window.innerWidth } }`,
      "app/pages/index.vue": `<script setup lang="ts">
import { makeReader } from '~/utils/reader'
import { onMounted } from 'vue'
${setup}
</script>
<template><span>${template}</span></template>`,
    }),
  ).toEqual(count ? ["app/utils/reader.ts:1"] : []);
});

test.each([
  ["api.width", "", 1],
  ["api.label", "", 0],
  ["api.width", "api.read = () => 0", 0],
  ["api.width", "Object.defineProperty(api, 'width', { value: 0 })", 0],
  ["api.width", "const alias = api; alias.read = () => 0", 0],
  ["api.width", "api.label = 'Other'", 1],
  ["api.width", "Object.assign(api, { label: 'Other' })", 1],
  ["api.width", "Object.defineProperties(api, { label: { value: 'Other' } })", 1],
  ["api.width", "Object.defineProperties(api, { width: { value: 0 } })", 0],
  ["api.width", "onMounted(() => { api.read = () => 0 })", 1],
  ["width", "api.read = () => 0; const width = api.width", 0],
  ["width", "const width = api.width; api.read = () => 0", 1],
])("traces getter calls for %s after %s", async (expression, setup, count) => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function makeReader() { return { label: 'Width', read: () => window.innerWidth, get width() { return this.read() } } }`,
      "app/pages/index.vue": `<script setup lang="ts">
import { makeReader } from '~/utils/reader'
import { onMounted } from 'vue'
const api = makeReader()
${setup}
</script>
<template><span>{{ ${expression} }}</span></template>`,
    }),
  ).toEqual(count ? ["app/utils/reader.ts:1"] : []);
});

test("does not count a sibling method call in the template as a call of the stored callback", async () => {
  expect(
    await reported({
      "app/utils/reader.ts": `export function makeReader() { return { label: () => 'Width', read: () => window.innerWidth } }`,
      "app/pages/index.vue": `<script setup lang="ts">
import { makeReader } from '~/utils/reader'
const api = makeReader()
</script>
<template><span>{{ api.label() }}</span></template>`,
    }),
  ).toEqual([]);
});
