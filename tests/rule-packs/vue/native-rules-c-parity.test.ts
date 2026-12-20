import { describe, expect, test } from "vite-plus/test";
import type { DoctorRule } from "../../../src/core/index.ts";
import { noMutatingProps, noUnusedProps } from "../../../src/rule-packs/vue/rules/vue/index.ts";
import { withCompleteReferences } from "../../../src/rule-packs/vue/rules/vue/no-unused-props.ts";
import { createEslintVueRule } from "../../../src/rule-packs/vue/rules/vue/shared.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";

// The reference: the eslint-plugin-vue rules the native ports replaced, run through the bridge.
// The `.value` severity classifier of no-mutating-props is covered by vue-0027-precision.test.ts,
// so its corpus avoids `.value` writes.
const mutatingReference = createEslintVueRule({
  doctorId: noMutatingProps.meta.id,
  eslintId: "vue/no-mutating-props",
  meta: noMutatingProps.meta,
});
// The Doctor filters that keep props off the report (fallthrough roots, bound contracts) are
// not in the reference, so this corpus declares no prop those filters would drop.
const unusedReference = withCompleteReferences(
  createEslintVueRule({
    doctorId: noUnusedProps.meta.id,
    eslintId: "vue/no-unused-properties",
    eslintOptions: () => ({ groups: ["props"] }),
    templateReferences: true,
    meta: noUnusedProps.meta,
  }),
);

async function run(rule: DoctorRule, source: string, options?: unknown) {
  const result = await runProjectFixture({
    rules: [rule],
    framework: "vue",
    files: { "app.vue": source },
    config: options === undefined ? undefined : { rules: { [rule.meta.id]: ["error", options] } },
  });
  return result.diagnostics.map(({ range, code, severity, confidence, why, fix }) => ({
    range,
    code,
    severity,
    confidence,
    why,
    fix,
  }));
}

interface Case {
  name: string;
  source: string;
  options?: unknown;
  /** How many Diagnostics both Rules report: a corpus entry that reports nothing proves little. */
  count?: number;
}

async function expectParity(native: DoctorRule, reference: DoctorRule, item: Case) {
  const expected = await run(reference, item.source, item.options);
  const actual = await run(native, item.source, item.options);
  expect(actual).toEqual(expected);
  if (item.count !== undefined) expect(expected).toHaveLength(item.count);
}

const script = (body: string, lang = "ts") => `<script setup lang="${lang}">\n${body}\n</script>`;
const options = (body: string) => `<script lang="ts">\n${body}\n</script>`;

const mutatingCases: Case[] = [
  {
    name: "options API writes through this",
    count: 4,
    source: `${options(`export default {
  props: ['foo', 'bar'],
  methods: {
    run() { this.foo = 1; this.bar.baz = 1; this.foo++; delete this.bar.baz },
    read() { return this.foo + this.bar },
  },
}`)}\n<template><div /></template>`,
  },
  {
    name: "options API mutating array methods and Object.assign",
    count: 3,
    source: options(`export default {
  props: { items: Array, user: Object },
  methods: {
    run() { this.items.push(1); this.items.sort(); Object.assign(this.user, { a: 1 }) },
    safe() { const copy = [...this.items]; copy.push(1); return this.items.map((x) => x) },
  },
}`),
  },
  {
    name: "options API shallowOnly reports only the direct write",
    options: { shallowOnly: true },
    count: 2,
    source: options(`export default {
  props: ['foo', 'bar'],
  methods: { run() { this.foo = 1; this.foo++; this.bar.baz = 1; this.bar.push(1) } },
}`),
  },
  {
    name: "this alias and computed members",
    count: 2,
    source: options(`export default {
  props: ['foo'],
  methods: { run() { const self = this; self.foo = 1; this['foo'] = 2; this[key] = 3 } },
}`),
  },
  {
    name: "setup(props) writes",
    count: 2,
    source: options(`export default {
  props: ['foo', 'bar'],
  setup(props) {
    props.foo = 1
    props.bar.baz = 2
    const { foo } = props
    foo.x = 1
    return {}
  },
}`),
  },
  {
    name: "setup destructured param and rest",
    count: 3,
    source: options(`export default {
  props: ['foo', 'bar'],
  setup({ foo, bar: { baz } }, ...rest) {
    foo.a = 1
    baz.b = 2
    foo.push(1)
    return { rest }
  },
}`),
  },
  {
    name: "script setup defineProps",
    count: 4,
    source:
      script(`const props = defineProps<{ foo: string; list: number[]; user: { name: string } }>()
props.foo = 'x'
props.user.name = 'y'
props.list.push(1)
const local = [...props.list]
local.push(2)
function run() { props.foo += 'z' }`),
  },
  {
    name: "script setup defineProps destructure and withDefaults",
    count: 2,
    source:
      script(`const { foo, user } = withDefaults(defineProps<{ foo?: string; user: { name: string } }>(), { foo: 'a' })
foo.length
user.name = 'x'
user.tags.push('a')
const props = { user: {} }
props.user.name = 'safe'
function shadow(user: { name: string }) { user.name = 'shadowed' }`),
  },
  {
    name: "script setup runtime props and shadowing",
    count: 2,
    source: script(`const props = defineProps({ foo: String, list: Array })
props.foo = 'x'
props.list.pop()
function run(props: { foo: string }) { props.foo = 'local' }`),
  },
  {
    name: "script setup shallowOnly",
    options: { shallowOnly: true },
    count: 2,
    source: script(`const props = defineProps<{ foo: string; user: { name: string } }>()
props.foo = 'x'
props.foo++
props.user.name = 'y'
props.user.tags.push('a')`),
  },
  {
    name: "template v-model on props",
    count: 4,
    source: `${script(`const props = defineProps<{ foo: string; user: { name: string } }>()
const local = ref('')`)}
<template>
  <input v-model="foo" />
  <input v-model="props.foo" />
  <input v-model="props.user.name" />
  <input v-model:arg="user.name" />
  <input v-model="local" />
</template>`,
  },
  {
    name: "template v-model with shallowOnly",
    options: { shallowOnly: true },
    count: 2,
    source: `${script(`const props = defineProps<{ foo: string; user: { name: string } }>()`)}
<template>
  <input v-model="foo" />
  <input v-model="props.foo" />
  <input v-model="props.user.name" />
  <input v-model="user.name" />
</template>`,
  },
  {
    name: "template handlers write props",
    count: 5,
    source: `${script(`const props = defineProps<{ foo: string; list: string[]; user: { name: string } }>()`)}
<template>
  <button @click="foo = 'x'" />
  <button @click="props.foo = 'x'" />
  <button @click="props.list.push('a')" />
  <button @click="user.name = 'a'" />
  <button @click="foo++" />
  <button v-for="item in list" @click="item = 1" />
</template>`,
  },
  {
    name: "template v-for locals shadow props",
    count: 1,
    source: `${script(`defineProps<{ foo: string; list: string[] }>()`)}
<template>
  <input v-for="foo in list" v-model="foo" />
  <input v-model="foo" />
</template>`,
  },
  {
    name: "template .sync binding on a prop",
    count: 2,
    source: `${script(`const props = defineProps<{ foo: string; user: { name: string } }>()`)}
<template>
  <Comp :value.sync="foo" :other.sync="user.name" :plain="foo" />
</template>`,
  },
  {
    name: "options API template writes through this",
    count: 3,
    source: `${options(`export default { props: ['foo', 'user'] }`)}
<template>
  <input v-model="foo" />
  <button @click="this.foo = 1" />
  <button @click="user.name = 'a'" />
</template>`,
  },
  {
    name: "prop names that are globals or local declarations are not props",
    count: 1,
    source: script(`const props = defineProps<{ Math: number; local: string; foo: string }>()
const local = ref('')
Math.max = 1
local.value = 'x'
props.foo = 'x'`),
  },
  {
    name: "defineProps outside the top level is not a macro",
    count: 0,
    source: script(`function run() {
  const props = defineProps<{ foo: string }>()
  props.foo = 'x'
}`),
  },
  {
    name: "components that are not exported do not own props",
    count: 0,
    source: options(`const component = { props: ['foo'], methods: { run() { this.foo = 1 } } }
export default { props: ['bar'] }`),
  },
  {
    name: "defineComponent, Vue.extend and marked objects",
    count: 2,
    source: options(`import { defineComponent } from 'vue'
import Vue from 'vue'
export const a = defineComponent({ props: ['foo'], methods: { run() { this.foo = 1 } } })
export const b = Vue.extend({ props: ['foo'], methods: { run() { this.foo = 1 } } })
/** @vue/component */
export const c = { props: ['foo'], methods: { run() { this.foo = 1 } } }`),
  },
  {
    name: "optional chains and TypeScript wrappers",
    count: 1,
    source: script(`const props = defineProps<{ user: { name: string } | null; list: string[] }>()
props.user!.name = 'x'
;(props.user as { name: string }).name = 'y'
props.user?.name
props.list?.length
props.list.length = 0`),
  },
  {
    name: "writes in nested functions, loops and callbacks",
    count: 2,
    source: script(`const props = defineProps<{ list: { done: boolean }[]; name: string }>()
props.list.forEach((item) => { item.done = true })
for (const item of props.list) item.done = false
const run = () => { props.name = 'x' }
function other() { return () => props.list.push({ done: true }) }
const { list } = props
list.splice(0, 1)
list[0].done = true`),
  },
  {
    name: "array and nested destructuring of props",
    count: 1,
    source: options(`export default {
  props: ['a', 'b'],
  setup(props) {
    const { a: { x }, b: [first] } = props
    props.a.q = 1
    x.y = 1
    first.z = 2
    const { a = {} } = props
    a.w = 3
    return {}
  },
}`),
  },
  {
    name: "this in template expressions and computed keys",
    count: 3,
    source: `${options(`export default { props: ['foo', 'user'] }`)}
<template>
  <input v-model="this.user.name" />
  <input v-model="$props.foo" />
  <input v-model="user['name']" />
  <input v-model="user[key]" />
</template>`,
  },
  {
    name: "Object.assign and spread targets",
    count: 1,
    source: script(`const props = defineProps<{ user: { a: number } }>()
Object.assign(props.user, { a: 1 })
Object.assign({}, props.user)
Object['assign'](props.user, { a: 2 })
const copy = { ...props.user }
copy.a = 3`),
  },
  {
    name: "reads and non-mutating methods",
    count: 0,
    source: script(`const props = defineProps<{ list: string[]; n: number }>()
const copy = props.list.slice().sort()
const doubled = props.n * 2
const sorted = [...props.list].sort()
console.log(props.list.map((x) => x), doubled, copy, sorted)`),
  },
];

const unusedCases: Case[] = [
  {
    name: "options API array props",
    count: 2,
    source: `${options(`export default { props: ['used', 'unusedA', 'unusedB'] , methods: { run() { return this.used } } }`)}
<template><div /></template>`,
  },
  {
    name: "options API object props read in template and script",
    count: 1,
    source: `${options(`export default {
  props: { title: String, count: Number, visible: Boolean },
  computed: { double() { return this.count * 2 } },
}`)}
<template><h1>{{ title }} {{ double }}</h1></template>`,
  },
  {
    name: "options API reads through watchers and computed parameters",
    count: 2,
    source: `${options(`export default {
  props: ['watched', 'viaParam', 'viaGetter', 'nested', 'never', 'also'],
  data(vm) { return { a: vm.viaParam } },
  computed: { b: { get(vm) { return vm.viaGetter } } },
  watch: { watched() {}, 'nested.deep': { handler() {} } },
}`)}
<template><div /></template>`,
  },
  {
    name: "options API this alias and destructuring",
    count: 2,
    source: `${options(`export default {
  props: ['a', 'b', 'c', 'd'],
  methods: {
    run() {
      const self = this
      const { b } = this
      return self.a + b
    },
  },
}`)}
<template><div /></template>`,
  },
  {
    name: "options API setup props, toRef and toRefs",
    count: 2,
    source: `${options(`import { toRef, toRefs } from 'vue'
export default {
  props: ['a', 'b', 'c', 'd'],
  setup(props) {
    const a = toRef(props, 'a')
    const { b } = toRefs(props)
    return { a, b }
  },
}`)}
<template><div /></template>`,
  },
  {
    name: "options API setup reads one prop",
    count: 1,
    source: options(`export default {
  props: ['a', 'b'],
  setup(props) { return () => props.a },
}`),
  },
  {
    name: "options API render function and functional components",
    count: 2,
    source: options(`export default {
  functional: true,
  props: ['a', 'b', 'c'],
  render(h, context) { return h('div', context.props.a) },
}`),
  },
  {
    name: "options API render reading props",
    count: 1,
    source: options(`export default {
  props: ['a', 'b'],
  render() { return this.a },
}`),
  },
  {
    name: "options API expose",
    count: 1,
    source: options(`export default {
  props: ['a', 'b'],
  expose: ['a'],
}`),
  },
  {
    name: "options API mapState and friends",
    count: 4,
    source: options(`import { mapState } from 'vuex'
export default {
  props: ['a'],
  computed: { ...mapState(['one', 'two']), ...mapState('ns', { three: 'x' }) },
}`),
  },
  {
    name: "defineProps type literal",
    count: 2,
    source: `${script(`defineProps<{ used: string; unusedA: number; unusedB?: boolean }>()`)}
<template><p>{{ used }}</p></template>`,
  },
  {
    name: "defineProps interface and type alias",
    count: 2,
    source: `${script(`interface Base { id: number; skipped: string }
type Extra = { label: string; skippedToo: string }
defineProps<Base & Extra>()`)}
<template><p>{{ id }} {{ label }}</p></template>`,
  },
  {
    name: "defineProps array and object runtime declarations",
    count: 2,
    source: `${script(`defineProps(['a', 'b'])
defineProps({ c: String, d: Number })`)}
<template><p>{{ a }} {{ d }}</p></template>`,
  },
  {
    name: "defineProps never props are not declared props",
    count: 1,
    source: `${script(`defineProps<{ a: never; b: string }>()`)}
<template><div /></template>`,
  },
  {
    name: "withDefaults and the props object",
    count: 2,
    source: `${script(`const props = withDefaults(defineProps<{ a?: string; b?: string; c?: string }>(), { a: 'x' })
console.log(props.b)`)}
<template><div /></template>`,
  },
  {
    name: "props destructure",
    count: 2,
    source: `${script(`const { a, b: renamed, c = 1 } = defineProps<{ a: string; b: string; c?: number; d: string; e: string }>()
console.log(a, renamed)`)}
<template><div /></template>`,
  },
  {
    name: "props read in the template through props and $props",
    count: 2,
    source: `${script(`const props = defineProps<{ a: string; b: string; c: string; d: string }>()`)}
<template>
  <p>{{ props.a }} {{ $props.b }}</p>
</template>`,
  },
  {
    name: "template directives, attributes and handlers",
    count: 1,
    source: `${script(`defineProps<{ a: string; b: string; c: string; d: string; e: string; f: string; g: string }>()`)}
<template>
  <input v-model="a" :class="b" @input="c = $event" />
  <p v-if="d" :[e]="1">text</p>
  <Comp v-for="item in f" :key="item" />
</template>`,
  },
  {
    name: "kebab-case and camelCase in the template",
    count: 1,
    source: `${script(`defineProps<{ fooBar: string; bazQux: string }>()`)}
<template><p :title="fooBar" /></template>`,
  },
  {
    name: "script reads through props, destructuring and toRefs",
    count: 2,
    source: `${script(`import { toRef, toRefs } from 'vue'
const props = defineProps<{ a: string; b: string; c: string; d: string; e: string; f: string }>()
const { a } = props
const c = toRef(props, 'c')
const { d } = toRefs(props)
console.log(props.b, a, c.value, d.value)`)}
<template><div /></template>`,
  },
  {
    name: "props handed to a function or stored whole are not followed, so nothing is reported",
    count: 0,
    source: `${script(`import { somethingElse } from './x'
const props = defineProps<{ a: string; b: string; c: string }>()
function read(p: { a: string }) { return p.a }
read(props)
somethingElse(props)
const copy = { ...props }`)}
<template><div /></template>`,
  },
  {
    name: "props read through destructured parameters",
    count: 2,
    source: `${options(`export default {
  props: ['a', 'b', 'c', 'd'],
  setup({ a, b: renamed }) { return { a, renamed } },
}`)}
<template><div /></template>`,
  },
  {
    name: "options API string and array watch handlers",
    count: 2,
    source: `${options(`export default {
  props: ['a', 'b', 'c', 'd', 'e'],
  watch: { a: 'onA', b: [{ handler: 'onB' }, 'onC'], 'c.nested': { handler() {}, deep: true } },
  methods: { onA() {}, onB() {}, onC() {} },
}`)}
<template><div /></template>`,
  },
  {
    name: "options API props read in nested functions and callbacks",
    count: 1,
    source: `${options(`export default {
  props: ['a', 'b', 'c'],
  methods: { run() { return [1].map(() => this.a + this.b) } },
}`)}
<template><div /></template>`,
  },
  {
    name: "template references through $props and nested members",
    count: 2,
    source: `${options(`export default { props: ['a', 'b', 'c', 'd'] }`)}
<template>
  <p>{{ $props.a }} {{ b.c.d }}</p>
</template>`,
  },
  {
    name: "functional templates read props",
    count: 2,
    source: `${options(`export default { props: ['a', 'b', 'c'] }`)}
<template functional><p>{{ props.a }}</p></template>`,
  },
  {
    name: "template literal and computed names",
    count: 2,
    source: `${script(`defineProps<{ 'kebab-case': string; plain: string; second: string }>()`)}
<template><p>{{ plain }}</p></template>`,
  },
  {
    name: "props used inside template statements and arrow functions",
    count: 1,
    source: `${script(`defineProps<{ a: string; b: string; c: string; d: string }>()`)}
<template>
  <button @click="() => a" @keyup="(e) => { b }" />
  <p v-text="c ? 1 : 2" />
</template>`,
  },
  {
    name: "script setup with a regular script block and a default export",
    count: 2,
    source: `<script lang="ts">
export default { props: ['plain', 'unusedPlain'], inheritAttrs: false }
</script>
${script(`defineProps<{ a: string; b: string }>()
console.log(a)`)}
<template><p>{{ plain }} {{ a }}</p></template>`,
  },
  {
    name: "style v-bind",
    count: 2,
    source: `${script(`defineProps<{ color: string; size: string; unusedStyle: string; other: string }>()`)}
<template><div /></template>
<style>
.a { color: v-bind(color); width: v-bind('size'); }
</style>`,
  },
  {
    name: "defineModel",
    count: 2,
    source: `${script(`const model = defineModel<string>()
const other = defineModel<string>('other')
defineModel<string>('unusedModel')
defineModel<string>('another')
console.log(model.value, other.value)`)}
<template><div /></template>`,
  },
  {
    name: "defineExpose does not read props",
    count: 1,
    source: `${script(`const props = defineProps<{ a: string; b: string }>()
defineExpose({ a: props.a })`)}
<template><div /></template>`,
  },
  {
    name: "v-for aliases and slot scope shadow props",
    count: 3,
    source: `${script(`defineProps<{ item: string; list: string[]; used: string; other: string }>()`)}
<template>
  <Comp v-for="item in list" :key="item" />
  <Slot v-slot="{ used: other }">{{ other }}</Slot>
</template>`,
  },
  {
    name: "props used through a rendered object in the template",
    count: 1,
    source: `${script(`const props = defineProps<{ a: string; b: string; c: string }>()`)}
<template><Comp :value="props.a" :opts="{ b }" /></template>`,
  },
  {
    name: "no props declared",
    count: 0,
    source: `${script(`const a = 1`)}
<template><p>{{ a }}</p></template>`,
  },
  {
    name: "two components in one file",
    count: 2,
    source: `${options(`export default { props: ['a', 'b'], methods: { run() { return this.a } } }`)}
${script(`defineProps<{ c: string; d: string }>()`)}
<template><p>{{ c }}</p></template>`,
  },
];

describe("native no-mutating-props matches eslint-plugin-vue", () => {
  test.each(mutatingCases)("$name", (item) =>
    expectParity(noMutatingProps, mutatingReference, item),
  );
});

describe("native no-unused-props matches eslint-plugin-vue", () => {
  test.each(unusedCases)("$name", (item) => expectParity(noUnusedProps, unusedReference, item));
});
