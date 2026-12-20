import { describe, expect, test } from "vite-plus/test";
import type { DoctorRule } from "../../../src/core/index.ts";
import {
  noComputedSideEffects,
  noRefAsOperand,
} from "../../../src/rule-packs/vue/rules/vue/index.ts";
import { createEslintVueRule } from "../../../src/rule-packs/vue/rules/vue/shared.ts";
import { runProjectFixture } from "../../../src/core/testkit.ts";

// The reference: the eslint-plugin-vue rules the native ports replaced, run through the bridge.
const computedReference = createEslintVueRule({
  doctorId: noComputedSideEffects.meta.id,
  eslintId: ["vue/no-side-effects-in-computed-properties", "vue/no-async-in-computed-properties"],
  eslintOptions: (options, eslintId) =>
    eslintId === "vue/no-async-in-computed-properties" ? options : undefined,
  keepMessage: (message) => !message.message.startsWith("Unexpected await operator in "),
  meta: noComputedSideEffects.meta,
});
const refReference = createEslintVueRule({
  doctorId: noRefAsOperand.meta.id,
  eslintId: "vue/no-ref-as-operand",
  meta: noRefAsOperand.meta,
});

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

const computedCases: Case[] = [
  {
    name: "options API getters that write, sort, and push",
    count: 8,
    source: options(`import Vue from 'vue'
export default {
  computed: {
    a() { this.count++; return 1 },
    b() { this.items.push(1); return 2 },
    c() { return this.items.sort() },
    d() { delete this.map.key; return 1 },
    e() { this.list = []; return 1 },
    f() { Object.assign(this.state, { a: 1 }); return 1 },
    g: { get() { this.$set(this.obj, 'a', 1); return 1 }, set(value) { this.x = value } },
    h() { Vue.set(this.obj, 'a', 1); return 1 },
    clean() { return this.items.slice().sort() },
    reads() { return this.items.length + this.other },
  },
}`),
  },
  {
    name: "options API arrow getters and methods are not getters",
    source: options(`export default {
  computed: {
    a: () => { this.count++ },
    b: { get: () => { this.count++ } },
  },
  methods: { run() { this.count++; this.items.sort() } },
}`),
  },
  {
    name: "options API this alias and nested functions",
    count: 1,
    source: options(`export default {
  computed: {
    a() { const self = this; self.count++; return 1 },
    b() { const run = () => { this.count++ }; return run },
    c() { return this.items.map((item) => { this.seen.push(item); return item }) },
    d() { const items = [...this.items]; items.sort(); return items },
    e() { let self = this; self.count++; return 1 },
  },
}`),
  },
  {
    name: "options API async getters, Promises, timers, and next tick",
    count: 9,
    source: options(`import Vue from 'vue'
export default {
  computed: {
    a: async function () { return 1 },
    b() { return Promise.resolve(1) },
    c() { return new Promise((resolve) => resolve(1)) },
    d() { setTimeout(() => {}, 10); return 1 },
    e() { window.setInterval(() => {}, 10); return 1 },
    f() { this.$nextTick(() => {}); return 1 },
    g() { Vue.nextTick(() => {}); return 1 },
    h() { return this.fetch().then((value) => value) },
    i() { return fetch('/a').catch(() => null) },
    j() { return requestAnimationFrame },
    k() { return 'setTimeout' },
  },
}`),
  },
  {
    name: "options API async arrow getter and awaits",
    source: options(`export default {
  computed: {
    a() { const run = async () => { await this.load() }; return run },
    b: {
      get() { return async function () { await 1 } },
    },
  },
}`),
  },
  {
    name: "options API async function with a multi-line parameter list",
    source: options(`export default {
  computed: {
    a() {
      return async (
        first,
        second,
      ) => { return first }
    },
  },
}`),
  },
  {
    name: "defineComponent and a marked object",
    count: 3,
    source: options(`import { defineComponent } from 'vue'
export const A = defineComponent({
  computed: { a() { this.count++; return 1 } },
})
/** @vue/component */
const B = {
  computed: { b() { this.count++; return 1 } },
}
const C = defineComponent({ computed: { c: { get() { this.list.reverse(); return 1 } } } })
const D = { computed: { d() { this.count++; return 1 } } }`),
  },
  {
    name: "extend and component calls",
    count: 4,
    source: options(`import Vue from 'vue'
Vue.extend({ computed: { a() { this.count++; return 1 } } })
Vue.component('x', { computed: { a() { this.count++; return 1 } } })
new Vue({ computed: { a() { this.count-- ; return 1 } } })
foo.component('y', { computed: { a() { this.count++; return 1 } } })`),
  },
  {
    name: "composition computed that writes outer state",
    count: 6,
    source: script(`import { computed, ref, reactive } from 'vue'
const count = ref(0)
const items = ref([3, 1, 2])
const state = reactive({ a: 1, list: [] as number[] })
const a = computed(() => { count.value++; return 1 })
const b = computed(() => items.value.sort())
const c = computed(() => { state.a = 2; return 1 })
const d = computed(() => { delete state.a; return 1 })
const e = computed(() => { state.list.push(1); return 1 })
const f = computed(() => { Object.assign(state, { a: 1 }); return 1 })
const g = computed({ get: () => { count.value = 3; return 1 }, set: (value) => { count.value = value } })
const h = computed(() => [...items.value].sort())
const i = computed(() => { const local = [1]; local.push(2); return local })
const j = computed(() => items.value.map((item) => item * 2))`),
  },
  {
    name: "composition computed with parameters, shadowing, and nested functions",
    count: 1,
    source: script(`import { computed, ref } from 'vue'
const count = ref(0)
const list = ref<number[]>([])
const a = computed(() => { const count = { value: 0 }; count.value++; return count })
const b = computed(() => { const run = () => { count.value++ }; return run })
const c = computed(() => list.value.map((n) => { list.value.push(n); return n }))
function plain(list: number[]) { list.push(1); list.sort() }
const d = computed(() => { for (const count of [{ value: 1 }]) count.value++; return 1 })
const e = computed(function () { count.value += 1; return 1 })
const f = computed(() => { (count.value as number)++; return 1 })`),
  },
  {
    name: "composition computed that is aliased, namespaced, or auto-imported",
    count: 3,
    source: script(`import { computed as memo, ref } from 'vue'
import * as Vue from 'vue'
const count = ref(0)
const a = memo(() => { count.value++; return 1 })
const b = Vue.computed(() => { count.value++; return 2 })
const alias = Vue.computed
const c = alias(() => { count.value++; return 3 })
const d = other.computed(() => { count.value++; return 4 })`),
  },
  {
    name: "computed that is not imported from Vue",
    source: script(`const count = ref(0)
const a = computed(() => { count.value++; return 1 })
function computed(fn: () => number) { return fn }`),
  },
  {
    name: "computed imported from another module",
    source: script(`import { computed } from './mine'
let count = 0
const a = computed(() => { count++; return 1 })`),
  },
  {
    name: "composition async, Promise, timers",
    count: 7,
    source: script(`import { computed, nextTick, ref } from 'vue'
const items = ref<number[]>([])
const a = computed(async () => items.value)
const b = computed(() => Promise.resolve(items.value))
const c = computed(() => new Promise((resolve) => resolve(1)))
const d = computed(() => { setTimeout(() => {}, 5); return 1 })
const e = computed(() => fetch('/x').then((r) => r.json()))
const f = computed(() => { nextTick(() => {}); return 1 })
const g = computed(() => { window.requestAnimationFrame(() => {}); return 1 })
const h = computed(() => { setTimeout; return 1 })
const i = computed(() => { Promise.all([1]); return 1 })
const j = computed(() => { items.value.then; return 1 })`),
  },
  {
    name: "ignoredObjectNames skips non-Promise .catch() chains",
    options: { ignoredObjectNames: ["z", "schema"] },
    count: 1,
    source: script(`import { computed } from 'vue'
import { z } from 'zod'
const a = computed(() => z.string().catch('fallback'))
const b = computed(() => schema.parse(1).then((v) => v))
const c = computed(() => other.get().finally(() => {}))
const d = computed(() => (z as any).string().catch('x'))`),
  },
  {
    name: "unconfigured ignoredObjectNames reports the same chains",
    count: 4,
    source: script(`import { computed } from 'vue'
import { z } from 'zod'
const a = computed(() => z.string().catch('fallback'))
const b = computed(() => schema.parse(1).then((v) => v))
const c = computed(() => other.get().finally(() => {}))
const d = computed(() => (z as any).string().catch('x'))`),
  },
  {
    name: "setup() in an options object",
    count: 3,
    source: options(`import { computed, ref, defineComponent } from 'vue'
export default defineComponent({
  setup() {
    const count = ref(0)
    const a = computed(() => { count.value++; return 1 })
    const b = computed(() => { setTimeout(() => {}, 1); return 2 })
    return { a, b, c: computed(async () => 1) }
  },
})
const outside = ref(0)
const w = computed(() => { outside.value++; return 1 })`),
  },
  {
    name: "script setup beside a plain script",
    count: 1,
    source: `<script lang="ts">
import { computed, ref } from 'vue'
const shared = ref(0)
export const early = computed(() => { shared.value++; return 1 })
export default { computed: { a() { this.n++; return 1 } } }
</script>
<script setup lang="ts">
import { computed, ref } from 'vue'
const count = ref(0)
const b = computed(() => { count.value++; return 1 })
</script>`,
  },
  {
    name: "computed called with no getter or with a variable getter",
    source: script(`import { computed, ref } from 'vue'
const count = ref(0)
const getter = () => { count.value++; return 1 }
const a = computed(getter)
const b = computed()
const c = computed({ set: (v: number) => { count.value = v } })`),
  },
  {
    name: "member chains in getters",
    count: 4,
    source: script(`import { computed, ref } from 'vue'
const state = ref({ list: [3, 1], nested: { items: [] as number[] } })
const a = computed(() => state.value.list.sort())
const b = computed(() => state.value.nested.items.push(1))
const c = computed(() => { state.value.nested = { items: [] }; return 1 })
const d = computed(() => { state?.value.list.reverse(); return 1 })
const e = computed(() => state.value.list.indexOf(1))
const f = computed(() => state.value['list'].sort)`),
  },
  {
    name: "JavaScript script blocks",
    count: 2,
    source: `<script setup>
import { computed, ref } from 'vue'
const count = ref(0)
const a = computed(() => { count.value++; return 1 })
const b = computed(() => { setTimeout(() => {}); return 1 })
</script>`,
  },
  {
    name: "a getter on a type assertion and non-null wrapper",
    count: 0,
    source: script(`import { computed, ref } from 'vue'
const list = ref<number[]>([])
const a = computed(() => (list.value as number[]).sort())
const b = computed(() => list!.value.push(1))
const c = computed(() => { ;(list as any).value = 1; return 1 })`),
  },
  {
    name: "multi-line promise chains and nested callbacks",
    source: script(`import { computed, ref } from 'vue'
const items = ref<number[]>([])
const a = computed(() =>
  fetch('/x')
    .then((r) => r.json())
    .catch(() => []),
)
const b = computed(() => {
  const inner = async () => {
    await Promise.resolve(1)
  }
  return inner
})
const c = computed(() => items.value.map((n) => new Promise((resolve) => resolve(n))))`),
  },
  {
    name: "CRLF line endings",
    source: script(`import { computed, ref } from 'vue'
const count = ref(0)
const a = computed(() => {
  count.value++
  setTimeout(() => {}, 1)
  return 1
})`).replaceAll("\n", "\r\n"),
  },
];

const refCases: Case[] = [
  {
    name: "refs read as operands",
    count: 14,
    source: script(`import { ref, computed, shallowRef, toRef, customRef } from 'vue'
const count = ref(0)
const other = ref(1)
const name = ref('x')
const total = computed(() => 1)
const shallow = shallowRef(0)
const custom = customRef(() => ({ get: () => 0, set: () => {} }))
const props = defineProps<{ id: number }>()
const id = toRef(props, 'id')
if (count) {}
if (total) {}
const a = count + 1
const b = !other
const c = typeof name
count++
shallow--
const d = custom === 1
const e = id > 0
const f = count ? 1 : 2
const g = \`\${name} and \${other}\`
switch (count) {}
let h = 0
h += count`),
  },
  {
    name: "refs used correctly",
    count: 0,
    source: script(`import { ref, computed } from 'vue'
const count = ref(0)
const list = ref<number[]>([])
if (count.value) {}
const a = count.value + 1
count.value++
const b = list.value.length
const c = { count }
const d = [count]
const e = count
const fn = () => count
console.log(count)
const f = count.effect
const g = (count as any)
const h = tag\`\${count}\`
const total = computed(() => count.value + 1)`),
  },
  {
    name: "assignments",
    count: 3,
    source: script(`import { ref } from 'vue'
let count = ref(0)
const other = ref(1)
count = 5
other.value = 2
let n = 0
n = other
n += other
n -= 1
count += 1`),
  },
  {
    name: "logical expressions",
    count: 5,
    source: script(`import { ref } from 'vue'
const flag = ref(false)
const other = ref(false)
let loose = ref(false)
const a = flag && 1
const b = 1 && flag
const c = !(1 && flag)
if (other || 0) {}
const d = (other || 0) ? 1 : 2
const e = \`\${flag || 'x'}\`
const f = 1 || flag
if (1 || loose) {}
const g = loose && 1
const h = 1 ?? flag`),
  },
  {
    name: "member access on refs",
    count: 5,
    source: script(`import { ref } from 'vue'
const state = ref({ a: 1 })
const a = state.a
const b = state['a']
const c = state.value.a
const d = state[0]
const key = 'a'
const e = state[key]
const f = state?.a
const g = state.effect
state.a = 2`),
  },
  {
    name: "copies of a ref follow the chain",
    count: 5,
    source: script(`import { ref } from 'vue'
const count = ref(0)
const alias = count
const again = alias
let late = count
let assigned
assigned = count
if (alias) {}
if (again) {}
if (late) {}
if (assigned) {}
const copy = { value: count }
const [first] = [count]
if (first) {}
const sibling = alias, third = again
if (sibling) {}
if (third) {}`),
  },
  {
    name: "toRefs destructuring and copies",
    count: 6,
    source: script(`import { reactive, toRefs, toRef } from 'vue'
const state = reactive({ a: 1, b: 2, c: { d: 3 } })
const { a, b } = toRefs(state)
const refs = toRefs(state)
const c = refs.c
const aliasB = refs.b
const e = toRef(state, 'a')
const { a: renamed } = toRefs(state)
if (a) {}
if (b) {}
if (c) {}
if (aliasB) {}
if (renamed) {}
if (e) {}
if (refs) {}
function useIt({ a }: { a: unknown }) { if (a) {} }
useIt(refs)`),
  },
  {
    name: "toRefs assigned and nested",
    count: 1,
    source: script(`import { reactive, toRefs } from 'vue'
const state = reactive({ a: 1, list: [1] })
let x
let y
;({ a: x } = toRefs(state))
y = toRefs(state).list
const { list = [] } = toRefs(state)
if (x) {}
if (y) {}
if (list) {}
const [z] = toRefs(state) as any
if (z) {}`),
  },
  {
    name: "defineModel",
    count: 3,
    source: script(`const model = defineModel<string>()
const [value, mods] = defineModel<number>('count')
const plain = defineModel()
if (model) {}
const a = value + 1
if (mods) {}
const b = \`\${plain}\`
const c = model.value`),
  },
  {
    name: "useTemplateRef and shadowing",
    count: 2,
    source: script(`import { ref, useTemplateRef } from 'vue'
const el = useTemplateRef<HTMLElement>('el')
const count = ref(0)
if (el) {}
function f(count: number) { if (count) {} return count + 1 }
function g() { const count = 1; return count + 1 }
function h() { return count + 1 }
{
  let el = null
  if (el) {}
}`),
  },
  {
    name: "refs that are not imported from Vue",
    source: script(`const count = ref(0)
if (count) {}
const other = Vue.ref(0)
if (other) {}
import { ref as mine } from './mine'
const third = mine(0)
if (third) {}`),
  },
  {
    name: "namespaced and aliased Vue imports",
    count: 4,
    source: script(`import * as Vue from 'vue'
import { ref as r, computed as c2 } from 'vue'
const a = Vue.ref(0)
const b = r(1)
const c = c2(() => 1)
const make = Vue.ref
const d = make(2)
if (a) {}
if (b) {}
if (c) {}
if (d) {}`),
  },
  {
    name: "refs from #imports and the composition API packages",
    count: 2,
    source: script(`import { ref } from '#imports'
import { ref as legacy } from '@vue/composition-api'
const a = ref(0)
const b = legacy(0)
if (a) {}
if (b) {}`),
  },
  {
    name: "a ref overwritten by a later define wins",
    count: 0,
    source: script(`import { ref } from 'vue'
let x = ref(0)
x = ref(1)
if (x) {}`),
  },
  {
    name: "emit with a ref argument in script setup",
    count: 3,
    source: script(`import { ref } from 'vue'
const emit = defineEmits<{ change: [value: number]; (e: 'x', value: unknown): void }>()
const count = ref(0)
const text = ref('')
emit('change', count)
emit('x', text, 1)
emit('x', count.value)
emit(count)
function later() { emit(\`x\`, text) }`),
  },
  {
    name: "emit that is not the defineEmits variable",
    source: script(`import { ref } from 'vue'
const count = ref(0)
const emit = (name: string, value: unknown) => {}
emit('x', count)
defineEmits(['x'])
const props = defineProps<{ a: number }>()
const emits = { emit }
emits.emit('x', count)`),
  },
  {
    name: "defineEmits that is not a plain declaration",
    source: script(`import { ref } from 'vue'
const count = ref(0)
const emit = defineEmits(['x']) as any
emit('x', count)
export const other = defineEmits(['y'])
other('y', count)
const { a } = { a: defineEmits(['z']) }
a('z', count)`),
  },
  {
    name: "setup context emit in an options object",
    count: 4,
    source: options(`import { defineComponent, ref } from 'vue'
export default defineComponent({
  setup(props, { emit }) {
    const count = ref(0)
    emit('x', count)
    return {}
  },
})
export const B = defineComponent({
  setup(props, context) {
    const count = ref(0)
    context.emit('x', count)
    context?.emit('x', count)
    context['emit']('y', count)
    context.emit('z', count.value)
    return {}
  },
})
export const C = defineComponent({
  setup(props, { emit = null }) {
    const count = ref(0)
    emit('x', count)
  },
})
export const D = defineComponent({
  setup(props, [ctx]) {
    const count = ref(0)
    ctx.emit('x', count)
  },
})`),
  },
  {
    name: "setup context with a default parameter value",
    count: 1,
    source: options(`import { defineComponent, ref } from 'vue'
export default defineComponent({
  setup(props, context = {}) {
    const count = ref(0)
    context.emit('x', count)
  },
})`),
  },
  {
    name: "refs in a plain options-object component",
    count: 3,
    source: options(`import { ref } from 'vue'
export default {
  setup() {
    const count = ref(0)
    if (count) {}
    return { total: count + 1, count }
  },
  methods: {
    run() {
      const local = ref(0)
      return !local
    },
  },
}`),
  },
  {
    name: "tagged templates and parentheses",
    count: 3,
    source: script(`import { ref } from 'vue'
const count = ref(0)
const a = html\`\${count}\`
const b = \`\${(count)}\`
const c = (count) + 1
const d = ((count)) ? 1 : 2
const e = (count).value
const f = (count as any) + 1
const g = count! + 1`),
  },
  {
    name: "ref defined in an expression without a binding",
    source: script(`import { ref } from 'vue'
if (ref(0)) {}
const a = [ref(0)]
const b = { c: ref(1) }
function f() { return ref(0) }`),
  },
  {
    name: "ref reassigned to a plain value is still reported where the ref was read",
    count: 3,
    source: script(`import { ref } from 'vue'
let count = ref(0)
if (count) {}
count = 1 as any
if (count) {}`),
  },
  {
    name: "refs in loops, classes, and the left side of for-of",
    count: 1,
    source: script(`import { ref } from 'vue'
const count = ref(0)
for (const x of [count]) { if (x) {} }
while (count) { break }
class K { value = count + 1 }
for (count in {}) {}`),
  },
  {
    name: "refs inside a plain script beside script setup",
    count: 2,
    source: `<script lang="ts">
import { ref } from 'vue'
export const shared = ref(0)
if (shared) {}
</script>
<script setup lang="ts">
import { ref } from 'vue'
const count = ref(0)
if (count) {}
</script>`,
  },
  {
    name: "refs in JavaScript",
    count: 2,
    source: `<script setup>
import { ref } from 'vue'
const count = ref(0)
if (count) {}
const other = ref(1)
const x = other + 1
</script>`,
  },
  {
    name: "CRLF line endings and refs used in the template",
    source:
      script(`import { ref } from 'vue'
const count = ref(0)
if (count) {}
const doubled = count + 1`).replaceAll("\n", "\r\n") +
      `\r\n<template><p>{{ count + 1 }}</p></template>`,
  },
  {
    name: "satisfies, instantiation expressions and optional calls",
    source: script(`import { ref } from 'vue'
const count = ref(0)
const a = (count satisfies unknown) + 1
const b = count?.toString()
const c = typeof count
const d = void count
const e = -count
const f = count in { a: 1 }
const g = count instanceof Object`),
  },
  {
    name: "a ref passed to functions that destructure it as a toRefs source",
    source: script(`import { reactive, toRefs } from 'vue'
const state = reactive({ a: 1, b: 2 })
function build(source: { a: number }) { return toRefs(source) }
const { a } = build(state)
const refs = toRefs(state)
const { b } = refs
function useIt(r: typeof refs) { const { a: inner } = r; if (inner) {} }
useIt(refs)
if (a) {}
if (b) {}`),
  },
];

describe("computed side effects match eslint-plugin-vue", () => {
  test.each(computedCases)("$name", (item) =>
    expectParity(noComputedSideEffects, computedReference, item),
  );
});

describe("refs as operands match eslint-plugin-vue", () => {
  test.each(refCases)("$name", (item) => expectParity(noRefAsOperand, refReference, item));
});
