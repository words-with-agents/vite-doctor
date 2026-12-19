import type { ESLint, Linter } from "eslint";
import { describe, expect, test } from "vite-plus/test";
import type { DoctorRule } from "../../../src/core/index.ts";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import {
  noDuplicateAttrInheritance,
  noRequiredPropWithDefault,
  noVIfWithVFor,
} from "../../../src/rule-packs/vue/rules/vue/index.ts";
import { rangeFromLintMessage } from "../../../src/rule-packs/vue/rules/vue/shared.ts";

/**
 * The three rules used to run eslint-plugin-vue. Each fixture runs both the native rule and the
 * upstream rule on the same source and expects the same ranges.
 */

interface Range {
  start: number;
  end: number;
  line: number;
  column: number;
}

type Fixture = readonly [name: string, source: string, reports: number];

function defaultExport<T>(mod: T): T {
  // Boundary: a CommonJS module imported as ESM may put its exports under `default`.
  return (mod as { default?: T }).default ?? mod;
}

const upstream = (async () => {
  const [{ Linter }, plugin, vueParser, tsParser] = await Promise.all([
    import("eslint"),
    import("eslint-plugin-vue"),
    import("vue-eslint-parser"),
    import("@typescript-eslint/parser"),
  ]);
  const ts = defaultExport(tsParser);
  const languageOptions = {
    // Boundary: the parser modules type their default exports more narrowly than flat config does.
    parser: defaultExport(vueParser),
    ecmaVersion: "latest",
    sourceType: "module",
    parserOptions: {
      parser: { js: ts, jsx: ts, ts, tsx: ts, "<template>": "espree" },
      ecmaVersion: "latest",
      sourceType: "module",
    },
  } as Linter.LanguageOptions;
  return {
    linter: new Linter({ configType: "flat" }),
    languageOptions,
    plugin: defaultExport(plugin) as ESLint.Plugin,
  };
})();

async function upstreamRanges(
  eslintId: string,
  source: string,
  keep: (message: Linter.LintMessage) => boolean = () => true,
) {
  const { linter, languageOptions, plugin } = await upstream;
  const messages = linter.verify(
    source,
    [
      {
        files: ["**/*.vue"],
        languageOptions,
        plugins: { vue: plugin },
        rules: { [`vue/${eslintId}`]: "error" },
      },
    ],
    { filename: "app.vue" },
  );
  expect(messages.filter((message) => message.fatal)).toEqual([]);
  return messages.filter(keep).map((message) => rangeFromLintMessage(source, message));
}

async function nativeRanges(rule: DoctorRule, source: string): Promise<Range[]> {
  const result = await runRuleFixture({ rule, framework: "vue", files: { "app.vue": source } });
  return result.diagnostics.map(({ ruleId, range }) => {
    expect(ruleId).toBe(rule.meta.id);
    if (!range) throw new Error("a diagnostic has no range");
    return { start: range.start, end: range.end, line: range.line, column: range.column };
  });
}

const byStart = (a: Range, b: Range) => a.start - b.start;

function parity(
  rule: DoctorRule,
  eslintId: string,
  fixtures: readonly Fixture[],
  keep?: (message: Linter.LintMessage) => boolean,
) {
  describe(rule.meta.id, () => {
    test.each(fixtures)("%s", async (_name, source, reports) => {
      const expected = (await upstreamRanges(eslintId, source, keep)).sort(byStart);
      const actual = (await nativeRanges(rule, source)).sort(byStart);
      expect(expected).toHaveLength(reports);
      expect(actual).toEqual(expected);
    });
  });
}

parity(
  noVIfWithVFor,
  "no-use-v-if-with-v-for",
  [
    [
      "v-if reads the alias",
      `<template><ul><li v-for="item in items" v-if="item.active">{{ item.name }}</li></ul></template>`,
      1,
    ],
    [
      "v-if reads a destructured alias",
      `<template><li v-for="{ id, name } in items" v-if="name" :key="id">x</li></template>`,
      1,
    ],
    [
      "v-if reads the index",
      `<template><li v-for="(item, idx) in items" v-if="idx > 1" :key="idx">{{ item }}</li></template>`,
      1,
    ],
    [
      "v-if reads the key of an object loop",
      `<template><li v-for="(value, key, index) in object" v-if="key !== 'a' && index">{{ value }}</li></template>`,
      1,
    ],
    [
      "v-if ignores the alias",
      `<template><li v-for="item in items" v-if="show" :key="item">{{ item }}</li></template>`,
      0,
    ],
    [
      "v-if on a template v-for",
      `<template><template v-for="item in items" v-if="item.ok"><b>{{ item }}</b></template></template>`,
      1,
    ],
    [
      "nested loops",
      `<template><ul v-for="item in items"><li v-for="sub in item.subs" v-if="sub.x" :key="sub.id">a</li><li v-for="sub in item.subs" v-if="item.x" :key="sub.id">b</li></ul></template>`,
      1,
    ],
    [
      "an arrow parameter shadows the alias",
      `<template><li v-for="item in items" v-if="items.some((item) => item.ok)">{{ item }}</li></template>`,
      0,
    ],
    [
      "alias read inside a nested call",
      `<template><li v-for="item in items" v-if="items.some((other) => other.id === item.id)">{{ item }}</li></template>`,
      1,
    ],
    [
      "v-else-if is not v-if",
      `<template><li v-if="a">a</li><li v-for="item in items" v-else-if="item.ok">{{ item }}</li></template>`,
      0,
    ],
    [
      "the alias of another element",
      `<template><div v-for="item in items"><p v-if="item.ok">{{ item }}</p></div></template>`,
      0,
    ],
    ["v-for over a number", `<template><li v-for="n in 5" v-if="n % 2">{{ n }}</li></template>`, 1],
    [
      "v-if with a call on the alias",
      `<template><li v-for="item in items" v-if="isVisible(item)" :key="item.id">x</li></template>`,
      1,
    ],
  ],
  (message) => message.messageId === "shouldUseComputed",
);

// Doctor keeps only the bindings that duplicate attrs: not one on the root element itself, and not
// one under a root component it cannot read down to an element.
const filteredByDoctor = new Map([
  ["$attrs on the root element", 0],
  ["$attrs in a slot of a component root", 0],
]);

describe(noDuplicateAttrInheritance.meta.id, () => {
  test.each(attrsFixtures())("%s", async (name, source, reports) => {
    const expected = (await upstreamRanges("no-duplicate-attr-inheritance", source)).sort(byStart);
    const actual = (await nativeRanges(noDuplicateAttrInheritance, source)).sort(byStart);
    expect(expected).toHaveLength(reports);
    expect(actual).toHaveLength(filteredByDoctor.get(name) ?? reports);
    for (const range of actual) expect(expected).toContainEqual(range);
  });
});

function attrsFixtures(): Fixture[] {
  return [
    [
      "$attrs on an inner element",
      `<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "$attrs on the root element",
      `<template><div v-bind="$attrs"><span></span></div></template>`,
      1,
    ],
    [
      "$attrs spread in an object",
      `<template><div><span v-bind="{ ...$attrs, id: 'a' }"></span></div></template>`,
      1,
    ],
    [
      "$attrs read twice in one binding",
      `<template><div><span v-bind="[$attrs, $attrs]"></span></div></template>`,
      1,
    ],
    [
      "attrs from useAttrs",
      `<script setup>
import { useAttrs } from 'vue'
const attrs = useAttrs()
</script>
<template><div><span v-bind="attrs"></span></div></template>`,
      0,
    ],
    [
      "a bound argument is not v-bind",
      `<template><div><span :title="$attrs.title" v-bind:[key]="$attrs"></span></div></template>`,
      0,
    ],
    [
      "inheritAttrs false in the script",
      `<script>
export default { inheritAttrs: false }
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "inheritAttrs true in the script",
      `<script>
export default { inheritAttrs: true }
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "inheritAttrs false through defineComponent",
      `<script>
import { defineComponent } from 'vue'
export default defineComponent({ inheritAttrs: false })
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "inheritAttrs false through defineComponent from another package",
      `<script>
import { defineComponent } from 'other'
export default defineComponent({ inheritAttrs: false })
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "inheritAttrs false in defineOptions",
      `<script setup>
defineOptions({ inheritAttrs: false })
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "inheritAttrs true in defineOptions",
      `<script setup>
defineOptions({ inheritAttrs: true })
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "inheritAttrs read from a variable",
      `<script>
const off = false
export default { inheritAttrs: off }
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "defineOptions after the component options",
      `<script>
export default { inheritAttrs: false }
</script>
<script setup>
defineOptions({ inheritAttrs: true })
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "component options after defineOptions",
      `<script setup>
defineOptions({ inheritAttrs: true })
</script>
<script>
export default { inheritAttrs: false }
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "defineOptions in a nested block",
      `<script setup>
{
  defineOptions({ inheritAttrs: false })
}
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      1,
    ],
    [
      "inheritAttrs false in new Vue",
      `<script>
export default { name: 'a' }
new Vue({ inheritAttrs: false })
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "inheritAttrs false in a marked object",
      `<script>
/** @vue/component */
const options = { inheritAttrs: false }
export default { name: 'a' }
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "the first inheritAttrs property wins",
      `<script>
export default { inheritAttrs: false, 'inheritAttrs': true }
</script>
<template><div><span v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "multiple roots",
      `<template><div v-bind="$attrs"></div><span v-bind="$attrs"></span></template>`,
      0,
    ],
    [
      "a conditional group is one root",
      `<template><div v-if="a"><i v-bind="$attrs"></i></div><div v-else><b v-bind="$attrs"></b></div></template>`,
      2,
    ],
    [
      "an element bound twice",
      `<template><div><span v-bind="$attrs" v-bind:id="x"></span><i v-bind="$attrs"></i></div></template>`,
      2,
    ],
    [
      "$attrs declared by v-for",
      `<template><div><span v-for="$attrs in list" v-bind="$attrs"></span></div></template>`,
      0,
    ],
    [
      "$attrs declared by v-slot on an ancestor",
      `<template><Comp><template #default="{ $attrs }"><span v-bind="$attrs"></span></template></Comp></template>`,
      0,
    ],
    [
      "$attrs in a slot of a component root",
      `<template><Layout><span v-bind="$attrs"></span></Layout></template>`,
      1,
    ],
  ];
}

parity(noRequiredPropWithDefault, "no-required-prop-with-default", [
  [
    "options props with default and required",
    `<script>
export default {
  props: { a: { type: Number, required: true, default: 1 }, b: { type: String, default: 'x' }, c: { required: true } }
}
</script>
<template><div /></template>`,
    1,
  ],
  [
    "options props with required false or a variable",
    `<script>
const yes = true
export default {
  props: { a: { required: false, default: 1 }, b: { required: yes, default: 1 }, c: { required: 1, default: 1 }, d: { required: 0, default: 1 } }
}
</script>
<template><div /></template>`,
    1,
  ],
  [
    "options props as an array, a call and a spread",
    `<script>
export default { props: ['a', 'b'] }
</script>
<template><div /></template>`,
    0,
  ],
  [
    "options props with quoted and computed keys",
    `<script>
export default {
  props: { 'a-b': { required: true, default: 1 }, ['c']: { required: true, default: 2 }, [d]: { required: true, default: 3 }, ...rest }
}
</script>
<template><div /></template>`,
    2,
  ],
  [
    "options props with a typed object",
    `<script lang="ts">
import { defineComponent, type PropType } from 'vue'
export default defineComponent({
  props: { a: { type: Object as PropType<{ x: 1 }>, required: true, default: () => ({ x: 1 }) } as const }
})
</script>
<template><div /></template>`,
    1,
  ],
  [
    "Vue.component, mixin and new Vue",
    `<script>
Vue.component('a', { props: { a: { required: true, default: 1 } } })
Vue.mixin({ props: { b: { required: true, default: 1 } } })
Vue.extend({ props: { c: { required: true, default: 1 } } })
other.component('d', { props: { d: { required: true, default: 1 } } })
other.extend({ props: { e: { required: true, default: 1 } } })
new Vue({ props: { f: { required: true, default: 1 } } })
export default { name: 'x' }
</script>
<template><div /></template>`,
    5,
  ],
  [
    "createApp, component and defineNuxtComponent",
    `<script>
import { createApp, component } from 'vue'
import { defineComponent } from 'other'
createApp({ props: { a: { required: true, default: 1 } } })
component('x', { props: { b: { required: true, default: 1 } } })
defineComponent({ props: { c: { required: true, default: 1 } } })
defineNuxtComponent({ props: { d: { required: true, default: 1 } } })
export default { name: 'x' }
</script>
<template><div /></template>`,
    3,
  ],
  [
    "defineComponent that is global or required",
    `<script>
const { defineComponent } = require('vue')
defineComponent({ props: { a: { required: true, default: 1 } } })
export default { name: 'x' }
</script>
<template><div /></template>`,
    1,
  ],
  [
    "defineComponent required from another package",
    `<script>
const { defineComponent } = require('other')
defineComponent({ props: { a: { required: true, default: 1 } } })
export default { name: 'x' }
</script>
<template><div /></template>`,
    0,
  ],
  [
    "a marked component object",
    `<script>
/** @vue/component */
const component = { props: { a: { required: true, default: 1 } } }
// not marked
const other = { props: { b: { required: true, default: 1 } } }
export default { name: 'x' }
</script>
<template><div /></template>`,
    1,
  ],
  [
    "defineProps with a runtime object",
    `<script setup>
const props = defineProps({ a: { type: Number, required: true, default: 1 }, b: { type: String, default: 'x' }, c: Boolean })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "defineProps with a runtime object held in a const",
    `<script setup>
const definition = { a: { required: true, default: 1 } }
defineProps(definition)
</script>
<template><div /></template>`,
    1,
  ],
  [
    "defineProps with a runtime object held in a let",
    `<script setup>
let definition = { a: { required: true, default: 1 } }
defineProps(definition)
</script>
<template><div /></template>`,
    0,
  ],
  [
    "defineProps with a runtime array",
    `<script setup>
defineProps(['a', 'b'])
</script>
<template><div /></template>`,
    0,
  ],
  [
    "defineProps with a runtime object and withDefaults keys",
    `<script setup lang="ts">
withDefaults(defineProps({ a: { required: true }, b: { required: true, type: String } }), { a: 1 })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "withDefaults with a type literal",
    `<script setup lang="ts">
withDefaults(defineProps<{ a: string; b?: number; c: boolean }>(), { a: 'x', b: 1 })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "withDefaults assigned to a variable",
    `<script setup lang="ts">
const props = withDefaults(defineProps<{ a: string; b: number }>(), { a: 'x', b: 1 })
</script>
<template><div /></template>`,
    2,
  ],
  [
    "withDefaults with a const object and a spread",
    `<script setup lang="ts">
const base = { a: 'x' }
const defaults = { ...base, b: 1 }
defineProps<{ a: string; b: number; c: string }>()
withDefaults(defineProps<{ a: string; b: number; c: string }>(), defaults)
</script>
<template><div /></template>`,
    2,
  ],
  [
    "withDefaults with computed and quoted keys",
    `<script setup lang="ts">
withDefaults(defineProps<{ 'a-b': string; c: string; d: string }>(), { 'a-b': 'x', ['c']: 'y', [dynamic]: 'z' })
</script>
<template><div /></template>`,
    2,
  ],
  [
    "props destructure with defaults",
    `<script setup lang="ts">
const { a = 'x', b, c: renamed = 1 } = defineProps<{ a: string; b: string; c: number }>()
</script>
<template><div /></template>`,
    2,
  ],
  [
    "props destructure with defaults in withDefaults",
    `<script setup lang="ts">
const { a = 'x' } = withDefaults(defineProps<{ a: string; b: string }>(), { b: 'y' })
</script>
<template><div /></template>`,
    2,
  ],
  [
    "optional props with defaults",
    `<script setup lang="ts">
const { a = 'x' } = defineProps<{ a?: string }>()
withDefaults(defineProps<{ b?: string }>(), { b: 'x' })
</script>
<template><div /></template>`,
    0,
  ],
  [
    "an interface",
    `<script setup lang="ts">
interface Props { a: string; b?: string; c: number }
withDefaults(defineProps<Props>(), { a: 'x', b: 'y' })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "an interface with extends",
    `<script setup lang="ts">
interface Base { base: string }
interface Props extends Base { a: string }
withDefaults(defineProps<Props>(), { a: 'x', base: 'y' })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "a type alias, a union and an intersection",
    `<script setup lang="ts">
type A = { a: string }
type B = { b: string } | { b: number; c: number }
type Props = A & B
withDefaults(defineProps<Props>(), { a: 'x', b: 'y', c: 1 })
</script>
<template><div /></template>`,
    4,
  ],
  [
    "a recursive alias",
    `<script setup lang="ts">
type Props = { a: string } & Props
withDefaults(defineProps<Props>(), { a: 'x' })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "a merged interface",
    `<script setup lang="ts">
interface Props { a: string }
interface Props { b: string }
withDefaults(defineProps<Props>(), { a: 'x', b: 'y' })
</script>
<template><div /></template>`,
    0,
  ],
  [
    "a generic alias",
    `<script setup lang="ts" generic="T extends string">
type Props<U> = { a: U; b: string }
withDefaults(defineProps<Props<T>>(), { a: 'x' as T })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "an imported type",
    `<script setup lang="ts">
import type { Props } from './props'
withDefaults(defineProps<Props>(), { a: 'x' })
</script>
<template><div /></template>`,
    0,
  ],
  [
    "an interface in the module script",
    `<script lang="ts">
export interface Props { a: string }
</script>
<script setup lang="ts">
withDefaults(defineProps<Props>(), { a: 'x' })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "method, getter and computed members",
    `<script setup lang="ts">
withDefaults(defineProps<{ onClick(): void; get value(): string; [key]: string; ['lit']: string; 'quoted': string; 42: string }>(), { onClick: () => {}, value: 'x', lit: 'x', quoted: 'x', 42: 'x' })
</script>
<template><div /></template>`,
    3,
  ],
  [
    "members separated by commas and semicolons",
    `<script setup lang="ts">
withDefaults(defineProps<{ a: string, b: string; c: string
  d: string }>(), { a: 'x', b: 'y', c: 'z', d: 'w' })
</script>
<template><div /></template>`,
    4,
  ],
  [
    "multi-line members",
    `<script setup lang="ts">
interface Props {
  /** The label. */
  label: string
  count: number;
}
const props = withDefaults(defineProps<Props>(), {
  label: 'x',
  count: 1,
})
</script>
<template><div /></template>`,
    2,
  ],
  [
    "defineProps outside the top level",
    `<script setup lang="ts">
function setup() {
  withDefaults(defineProps<{ a: string }>(), { a: 'x' })
}
const wrapped = [withDefaults(defineProps<{ b: string }>(), { b: 'x' })]
const asserted = withDefaults(defineProps<{ c: string }>(), { c: 'x' }) as unknown
</script>
<template><div /></template>`,
    0,
  ],
  [
    "defineProps from a second declarator",
    `<script setup lang="ts">
const one = 1, props = withDefaults(defineProps<{ a: string }>(), { a: 'x' })
</script>
<template><div /></template>`,
    1,
  ],
  [
    "both script blocks",
    `<script lang="ts">
export default { props: { a: { required: true, default: 1 } } }
</script>
<script setup lang="ts">
const props = withDefaults(defineProps<{ b: string }>(), { b: 'x' })
</script>
<template><div /></template>`,
    2,
  ],
  [
    "defineProps with type arguments and a runtime argument",
    `<script setup lang="ts">
defineProps<{ a: string }>({ b: { required: true, default: 1 } })
</script>
<template><div /></template>`,
    1,
  ],
]);
