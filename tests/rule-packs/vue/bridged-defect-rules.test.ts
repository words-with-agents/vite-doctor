import { expect, test } from "vite-plus/test";
import type { DoctorRule } from "../../../src/core/index.ts";
import { vueRulePack } from "../../../src/rule-packs/vue/index.ts";
import {
  noComputedSideEffects,
  noDuplicateAttrInheritance,
  noMutatingProps,
  noRequiredPropWithDefault,
  noVIfWithVFor,
} from "../../../src/rule-packs/vue/rules/vue/index.ts";
import { runProjectFixture, runRuleFixture } from "../../../src/core/testkit.ts";

const nativeRules = new Set<DoctorRule>([
  noVIfWithVFor,
  noDuplicateAttrInheritance,
  noRequiredPropWithDefault,
]);

async function lines(rule: DoctorRule, source: string) {
  const result = await runRuleFixture({ rule, framework: "vue", files: { "app.vue": source } });
  for (const diagnostic of result.diagnostics) {
    expect(diagnostic.ruleId).toBe(rule.meta.id);
    if (!nativeRules.has(rule)) expect(diagnostic.tags).toContain("eslint-plugin-vue");
  }
  return result.diagnostics.map((diagnostic) => diagnostic.range?.line);
}

async function codes(rule: DoctorRule, source: string) {
  const result = await runRuleFixture({ rule, framework: "vue", files: { "app.vue": source } });
  return result.diagnostics.map((diagnostic) => diagnostic.code);
}

test("a component root without an attrs binding needs no component graph", async () => {
  const rule: DoctorRule = {
    ...noDuplicateAttrInheritance,
    create(ctx) {
      return noDuplicateAttrInheritance.create({
        ...ctx,
        inventory: {
          ...ctx.inventory,
          componentUsage() {
            throw new Error("Unexpected component graph read");
          },
        },
      });
    },
  };
  const result = await runRuleFixture({
    rule,
    framework: "vue",
    files: { "app.vue": '<template><Panel><input v-bind="field" /></Panel></template>' },
  });
  expect(result.diagnostics).toEqual([]);
});

test("the bridged defect rules are in the recommended preset", () => {
  const recommended = vueRulePack.presets?.recommended ?? [];
  for (const rule of [
    noMutatingProps,
    noComputedSideEffects,
    noVIfWithVFor,
    noDuplicateAttrInheritance,
    noRequiredPropWithDefault,
  ])
    expect(recommended).toContain(rule.meta.id);
});

test("VUE0027 reports shallow and deep prop writes", async () => {
  const source = `<script setup lang="ts">
const props = defineProps<{ count: number; user: { name: string } }>()
function bump() {
  props.count++
}
function rename() {
  props.user.name = 'renamed'
}
</script>
<template>
  <input v-model="props.user.name">
  <button type="button" @click="bump(); rename()">{{ count }}</button>
</template>`;

  expect(await lines(noMutatingProps, source)).toEqual([4, 7, 11]);
  expect(await codes(noMutatingProps, source)).toContain("VUE0027");
});

test("VUE0027 stays silent for local copies, emits, and defineModel", async () => {
  expect(
    await lines(
      noMutatingProps,
      `<script setup lang="ts">
import { ref } from 'vue'
const props = defineProps<{ count: number; user: { name: string } }>()
const emit = defineEmits<{ 'update:count': [value: number] }>()
const model = defineModel<string>()
const draft = ref(props.count)
const user = ref({ ...props.user })
function bump() {
  draft.value++
  user.value.name = 'renamed'
  model.value = 'next'
  emit('update:count', props.count + 1)
}
</script>
<template><input v-model="model"><button type="button" @click="bump">{{ draft }}</button></template>`,
    ),
  ).toEqual([]);
});

test("VUE0028 reports in-place sorts, writes, and async getters in computed", async () => {
  const source = `<script setup lang="ts">
import { computed, ref } from 'vue'
const items = ref([3, 1, 2])
const total = ref(0)
const sorted = computed(() => items.value.sort())
const counted = computed(() => {
  total.value = items.value.length
  return items.value
})
const remote = computed(async () => {
  return await fetch('/api/items')
})
</script>`;

  expect(await lines(noComputedSideEffects, source)).toEqual([5, 7, 10]);
  expect(new Set(await codes(noComputedSideEffects, source))).toEqual(new Set(["VUE0028"]));
});

test("VUE0028 stays silent for pure getters and side effects outside computed", async () => {
  expect(
    await lines(
      noComputedSideEffects,
      `<script setup lang="ts">
import { computed, ref, watch } from 'vue'
const items = ref([3, 1, 2])
const total = ref(0)
const sorted = computed(() => [...items.value].sort())
const reversed = computed(() => items.value.toReversed())
const local = computed(() => {
  const out: number[] = []
  for (const item of items.value) out.push(item * 2)
  return out.sort()
})
const loaded = ref<Response | null>(null)
watch(items, async () => {
  total.value = items.value.length
  loaded.value = await fetch('/api/items')
})
</script>`,
    ),
  ).toEqual([]);
});

test("VUE0028 accepts ignoredObjectNames for non-Promise .catch() APIs", async () => {
  const source = `<script setup lang="ts">
import { computed } from 'vue'
import { z } from 'zod'
const schema = computed(() => z.string().catch('fallback'))
</script>`;

  expect(await lines(noComputedSideEffects, source)).toEqual([4]);
  const configured = await runProjectFixture({
    rules: [noComputedSideEffects],
    framework: "vue",
    files: { "app.vue": source },
    config: {
      rules: { [noComputedSideEffects.meta.id]: ["error", { ignoredObjectNames: ["z"] }] },
    },
  });
  expect(configured.diagnostics).toEqual([]);
});

test("VUE0029 reports v-if that reads the v-for variable on the same element", async () => {
  const source = `<script setup lang="ts">
defineProps<{ items: Array<{ id: string; active: boolean }> }>()
</script>
<template>
  <ul>
    <li v-for="item in items" :key="item.id" v-if="item.active">{{ item.id }}</li>
  </ul>
</template>`;

  expect(await lines(noVIfWithVFor, source)).toEqual([6]);
  expect(await codes(noVIfWithVFor, source)).toEqual(["VUE0029"]);
});

test("VUE0029 resolves the condition in the enclosing loop or slot", async () => {
  const source = `<template>
  <div v-for="row in rows">
    <i v-if="row.enabled" v-for="row in row.children">{{ row }}</i>
    <i v-if="row.enabled && child.active" v-for="child in row.children" />
  </div>
  <List v-slot="{ item: row }">
    <i v-if="row.enabled" v-for="row in row.children" />
  </List>
  <i v-if="row.enabled" v-for="row in rows" />
</template>`;

  expect(await lines(noVIfWithVFor, source)).toEqual([4, 9]);
});

test("VUE0029 respects props and setup bindings visible before the loop", async () => {
  const source = `<script setup lang="ts">
defineProps<{ show: boolean }>()
const ready = true
</script>
<template>
  <i v-if="show" v-for="show in shows" />
  <i v-if="ready" v-for="ready in items" />
  <i v-if="item.active" v-for="item in items" />
</template>`;

  expect(await lines(noVIfWithVFor, source)).toEqual([8]);
});

test("VUE0029 respects Options API props visible before the loop", async () => {
  const source = `<script>export default { props: ['show', 'items'] }</script>
<template>
  <i v-if="show" v-for="show in items" />
  <i v-if="item.active" v-for="item in items" />
</template>`;

  expect(await lines(noVIfWithVFor, source)).toEqual([4]);
});

test("VUE0029 stays silent when v-if ignores the loop variable or sits on a wrapper", async () => {
  expect(
    await lines(
      noVIfWithVFor,
      `<script setup lang="ts">
defineProps<{ items: Array<{ id: string; active: boolean }>; show: boolean }>()
</script>
<template>
  <ul>
    <li v-for="item in items" :key="item.id" v-if="show">{{ item.id }}</li>
    <template v-for="item in items" :key="item.id">
      <li v-if="item.active">{{ item.id }}</li>
    </template>
  </ul>
</template>`,
    ),
  ).toEqual([]);
});

test("VUE0030 reports $attrs bound to an inner element while attrs still fall through", async () => {
  const source = `<script setup lang="ts">
defineProps<{ label: string }>()
</script>
<template>
  <label class="field">
    {{ label }}
    <input v-bind="$attrs">
  </label>
</template>`;

  expect(await lines(noDuplicateAttrInheritance, source)).toEqual([7]);
  expect(await codes(noDuplicateAttrInheritance, source)).toEqual(["VUE0030"]);
});

test("VUE0030 stays silent with inheritAttrs false, multiple roots, or $attrs on the root", async () => {
  for (const source of [
    `<script setup lang="ts">
defineOptions({ inheritAttrs: false })
</script>
<template>
  <label class="field"><input v-bind="$attrs"></label>
</template>`,
    `<script setup lang="ts">
defineProps<{ label: string }>()
</script>
<template>
  <label>{{ label }}</label>
  <input v-bind="$attrs">
</template>`,
    `<script setup lang="ts">
defineProps<{ label: string }>()
</script>
<template>
  <button type="button" v-bind="$attrs">{{ label }}</button>
</template>`,
  ])
    expect(await lines(noDuplicateAttrInheritance, source)).toEqual([]);
});

test("VUE0030 stays silent when the root is a fragment or a Teleport", async () => {
  for (const source of [
    `<template>
  <template v-if="ready">
    <Row v-for="row in rows" :key="row.id" v-bind="$attrs" />
  </template>
</template>`,
    `<template>
  <Row v-for="row in rows" :key="row.id"><input v-bind="$attrs"></Row>
</template>`,
    `<template>
  <slot><input v-bind="$attrs"></slot>
</template>`,
    `<template>
  <Teleport to="body"><input v-bind="$attrs"></Teleport>
</template>`,
  ])
    expect(await lines(noDuplicateAttrInheritance, source)).toEqual([]);
});

test("VUE0030 reports through a single-child template wrapper but not a multi-child one", async () => {
  const wrapped = (children: string) => `<template>
  <template v-if="ready">${children}</template>
</template>`;

  expect(
    await lines(noDuplicateAttrInheritance, wrapped(`<label><input v-bind="$attrs"></label>`)),
  ).toEqual([2]);
  expect(
    await lines(noDuplicateAttrInheritance, wrapped(`<label><input v-bind="$attrs"></label><p />`)),
  ).toEqual([]);
});

test.each([
  [
    "nested conditional",
    `<template v-if="ready"><div v-if="open"><input v-bind="$attrs" /></div></template>`,
    [],
  ],
  [
    "comment inside a conditional wrapper",
    `<template v-if="ready"><!-- comment --><div><input v-bind="$attrs" /></div></template>`,
    [],
  ],
  [
    "Teleport branch",
    `<div v-if="ready"/><Teleport v-else to="body"><input v-bind="$attrs" /></Teleport>`,
    [],
  ],
  [
    "native branch next to a slot",
    `<div v-if="ready"><input v-bind="$attrs" /></div><slot v-else />`,
    ["proven"],
  ],
  [
    "unread branch next to a native root",
    `<div v-if="ready"/><TooltipProvider v-else><input v-bind="$attrs" /></TooltipProvider>`,
    [],
  ],
  [
    "untagged TransitionGroup",
    `<TransitionGroup><div v-for="n in 2" :key="n" v-bind="$attrs" /></TransitionGroup>`,
    [],
  ],
  [
    "tagged TransitionGroup",
    `<transition-group tag="ul"><li v-for="n in 2" :key="n" v-bind="$attrs" /></transition-group>`,
    ["proven"],
  ],
  [
    "dynamic TransitionGroup wrapper",
    `<TransitionGroup :tag="wrapper"><div v-for="n in 2" :key="n" v-bind="$attrs" /></TransitionGroup>`,
    [],
  ],
] as const)("VUE0030 uses only the rendered root: %s", async (_name, template, expected) => {
  const { diagnostics } = await runRuleFixture({
    rule: noDuplicateAttrInheritance,
    framework: "vue",
    files: { "app.vue": `<template>${template}</template>` },
  });
  expect(diagnostics.map(({ confidence }) => confidence)).toEqual(expected);
});

test.each([
  [
    "stays silent when the Transition child binds $attrs itself (nuxt/devtools NDrawer.vue:74)",
    `<Transition name="fade"><div v-if="open" v-bind="$attrs" /></Transition>`,
    [],
  ],
  [
    "still reports an inner element below the Transition child",
    `<Transition name="fade"><div v-if="open"><input v-bind="$attrs" /></div></Transition>`,
    ["proven"],
  ],
  [
    "still reports when the child merges a local listener",
    `<Transition><button v-bind="$attrs" @click="local" /></Transition>`,
    ["proven"],
  ],
  [
    "still reports when the child binds a listener prop",
    `<Transition><button v-bind="$attrs" :onClick="local" /></Transition>`,
    ["proven"],
  ],
])("VUE0030 under a Transition root %s", async (_name, root, expected) => {
  const { diagnostics } = await runRuleFixture({
    rule: noDuplicateAttrInheritance,
    framework: "vue",
    files: { "app.vue": `<template>\n  ${root}\n</template>` },
  });
  expect(diagnostics.map(({ confidence }) => confidence)).toEqual(expected);
});

test.each([
  ["re-emitted click", `@click="emit('click', $event)"`, []],
  ["declared listener prop", `:onClick="local"`, []],
  ["declared once listener", `@click.once="local"`, []],
  ["different event", `@focus="local"`, ["proven"]],
  ["case-sensitive native listener", `@Click="local"`, ["proven"]],
  ["right click compiles to contextmenu", `@click.right="local"`, ["proven"]],
  ["capture listener has its own key", `@click.capture="local"`, ["proven"]],
  ["dynamic listener", `@[event]="local"`, ["proven"]],
])("VUE0030 with a declared click and a %s", async (_name, listener, expected) => {
  const { diagnostics } = await runRuleFixture({
    rule: noDuplicateAttrInheritance,
    framework: "vue",
    files: {
      "app.vue": `<script setup>
const emit = defineEmits(['click'])
</script>
<template><Transition><button v-bind="$attrs" ${listener} /></Transition></template>`,
    },
  });
  expect(diagnostics.map(({ confidence }) => confidence)).toEqual(expected);
});

test.each(["Transition", "KeepAlive"])("VUE0030 reports under a replaced %s root", async (tag) => {
  const { diagnostics } = await runRuleFixture({
    rule: noDuplicateAttrInheritance,
    framework: "vue",
    files: {
      "app.vue": `<script setup>
import Card from './Card.vue'
</script>
<template><${tag} is="vue:Card"><button v-bind="$attrs" /></${tag}></template>`,
      "Card.vue": `<template><section><slot /></section></template>`,
    },
  });
  expect(diagnostics.map(({ code }) => code)).toEqual(["VUE0030"]);
});

test.each([
  ["renders an element", "<template><section><slot /></section></template>", [6]],
  [
    "receives the binding through a single-child Transition",
    "<template><section><slot /></section></template>",
    [6],
    '<Transition><input v-bind="$attrs" /></Transition>',
  ],
  [
    "renders its slot through a single-child transition",
    "<template><section><transition><slot /></transition></section></template>",
    [6],
  ],
  [
    "renders its slot through Transition's explicit default slot",
    "<template><section><Transition><template #default><slot /></template></Transition></section></template>",
    [6],
  ],
  [
    "renders a single VNode from a named slot through Transition",
    '<template><section><Transition><slot name="body" /></Transition></section></template>',
    [6],
    '<template #body><input v-bind="$attrs" /></template>',
  ],
  [
    "counts only the selected named slot's children under Transition",
    '<template><section><Transition><slot name="body" /></Transition><slot name="title" /></section></template>',
    [6],
    '<template #body><input v-bind="$attrs" /></template><template #title><h2 /></template>',
  ],
  [
    "counts implicit default content separately from a named slot",
    '<template><section><Transition><slot /></Transition><slot name="title" /></section></template>',
    [6],
    '<input v-bind="$attrs" /><template #title><h2 /></template>',
  ],
  [
    "cannot rule out a dynamic assignment overriding the selected slot",
    '<template><section><Transition><slot name="body" /></Transition></section></template>',
    [],
    '<template #body><input v-bind="$attrs" /></template><template v-slot:[name]><span /></template>',
  ],
  [
    "forwards an outlet inside a single VNode through a nested host's Transition",
    '<script setup>\nimport Inner from "./Inner.vue";\n</script>\n<template><section><Inner><div><slot /></div></Inner></section></template>',
    [6],
    '<span /><input v-bind="$attrs" />',
    "<template><div><Transition><slot /></Transition></div></template>",
  ],
  [
    "cannot prove a bare forwarded outlet will supply one VNode",
    '<script setup>\nimport Inner from "./Inner.vue";\n</script>\n<template><section><Inner><slot /></Inner></section></template>',
    [],
    '<span /><input v-bind="$attrs" />',
    "<template><div><Transition><slot /></Transition></div></template>",
  ],
  [
    "only renders the first VNode returned by a slot under Transition",
    "<template><section><Transition><slot /></Transition></section></template>",
    [],
    '<span /><input v-bind="$attrs" />',
  ],
  [
    "cannot assume a forwarded outlet supplies one VNode under Transition",
    '<script setup>\nimport Inner from "./Inner.vue";\n</script>\n<template><section><Inner><span /><slot /></Inner></section></template>',
    [],
    '<input v-bind="$attrs" />',
    "<template><div><Transition><slot /></Transition></div></template>",
  ],
  [
    "does not treat a replaced Transition as an outlet host",
    '<template><section><Transition is="vue:Drop"><slot /></Transition></section></template>',
    [],
  ],
  [
    "does not treat a replaced Transition as a binding host",
    "<template><section><slot /></section></template>",
    [],
    '<Transition is="vue:Drop"><input v-bind="$attrs" /></Transition>',
  ],
  [
    "does not prove a guarded binding under Transition",
    "<template><section><slot /></section></template>",
    [],
    '<Transition><input v-if="false" v-bind="$attrs" /></Transition>',
  ],
  [
    "does not prove a binding after another Transition child",
    "<template><section><slot /></section></template>",
    [],
    '<Transition><span /><input v-bind="$attrs" /></Transition>',
  ],
  [
    "does not prove an outlet after another Transition child",
    "<template><section><Transition><span /><slot /></Transition></section></template>",
    [],
  ],
  [
    "does not render an outlet in Transition's named slot",
    "<template><section><Transition><template #other><slot /></template></Transition></section></template>",
    [],
  ],
  [
    "cannot establish that another built-in renders the binding",
    "<template><section><slot /></section></template>",
    [],
    '<Suspense><input v-bind="$attrs" /></Suspense>',
  ],
  [
    "renders a component that renders an element",
    '<script setup>\nimport Inner from "./Inner.vue";\n</script>\n<template><Inner><slot /></Inner></template>',
    [6],
  ],
  [
    "reuses the same component in mutually exclusive root branches",
    `<script setup>
import Inner from "./Inner.vue";
const ready = Math.random() > 0.5;
</script>
<template>
  <Inner v-if="ready"><slot /></Inner>
  <Inner v-else><slot /></Inner>
</template>`,
    [6],
  ],
  ["only renders a named slot", '<template><section><slot name="body" /></section></template>', []],
  [
    "renders the named slot containing the binding",
    '<template><section><slot name="body" /></section></template>',
    [6],
    '<template #body><input v-bind="$attrs" /></template>',
  ],
  [
    "forwards the default slot to a slot the next component does not render",
    '<script setup>\nimport Inner from "./Inner.vue";\n</script>\n<template><Inner><template #body><slot /></template></Inner></template>',
    [],
  ],
  [
    "renders its default slot only conditionally",
    '<template><section><slot v-if="false" /></section></template>',
    [],
  ],
  [
    "has a root branch that drops the binding's slot",
    '<template><section v-if="ready"><slot /></section><section v-else /></template>',
    [],
  ],
  [
    "has a cycle in its root delegation",
    '<script setup>\nimport App from "./app.vue";\n</script>\n<template><App><slot /></App></template>',
    [],
  ],
  [
    "delegates inheritAttrs to a mixin",
    "<script>\nexport default { mixins: [{ inheritAttrs: false }] };\n</script>\n<template><section><slot /></section></template>",
    [],
  ],
  [
    "overrides inheritAttrs from a mixin",
    "<script>\nexport default { mixins: [{ inheritAttrs: false }], inheritAttrs: true };\n</script>\n<template><section><slot /></section></template>",
    [6],
  ],
  ["renders only its slot", "<template><slot /></template>", []],
  [
    "renders a component Doctor can't read",
    '<script setup>\nimport { TooltipProvider } from "reka-ui";\n</script>\n<template><TooltipProvider><slot /></TooltipProvider></template>',
    [],
  ],
  [
    "turns inheritAttrs off",
    "<script setup>\ndefineOptions({ inheritAttrs: false });\n</script>\n<template><section><slot /></section></template>",
    [],
  ],
  ["has two roots", "<template><header /><section><slot /></section></template>", []],
] as const)(
  "VUE0030 reads a component root that %s",
  async (_name, wrapper, expected, binding?: string, inner?: string) => {
    const { diagnostics } = await runRuleFixture({
      rule: noDuplicateAttrInheritance,
      framework: "vue",
      files: {
        "app.vue": `<script setup>
import Wrapper from "./Wrapper.vue";
</script>
<template>
  <Wrapper>
    ${binding ?? '<input v-bind="$attrs" />'}
  </Wrapper>
</template>`,
        "Wrapper.vue": wrapper,
        "Inner.vue": inner ?? "<template><div><slot /></div></template>",
      },
    });
    expect(
      diagnostics.map(({ file, range, confidence }) => [
        file.split("/").at(-1),
        range?.line,
        confidence,
      ]),
    ).toEqual(expected.map((line) => ["app.vue", line, "proven"]));
  },
);

test("VUE0031 reports required props that also declare a default", async () => {
  expect(
    await lines(
      noRequiredPropWithDefault,
      `<script setup lang="ts">
const props = withDefaults(defineProps<{
  size: string
  tone?: string
}>(), {
  size: 'md',
  tone: 'neutral',
})
</script>`,
    ),
  ).toEqual([3]);
  expect(
    await codes(
      noRequiredPropWithDefault,
      `<script setup lang="ts">
defineProps({
  size: { type: String, required: true, default: 'md' },
})
</script>`,
    ),
  ).toEqual(["VUE0031"]);
});

test("VUE0031 stays silent for optional props with defaults and required props without one", async () => {
  expect(
    await lines(
      noRequiredPropWithDefault,
      `<script setup lang="ts">
const { size = 'md', label } = defineProps<{ size?: string; label: string }>()
</script>`,
    ),
  ).toEqual([]);
});

test("VUE0031 only reports required when later options cannot override it", async () => {
  expect(
    await lines(
      noRequiredPropWithDefault,
      `<script setup>
import { options, key } from './options'
defineProps({
  size: { required: true, default: 'md', ...options },
  tone: { default: 'light', required: true, [key]: false },
  title: { required: true, default: 'Home', ...{ required: false } },
  label: { default: 'label', ...options, required: true },
})
</script>`,
    ),
  ).toEqual([7]);
  expect(
    await lines(
      noRequiredPropWithDefault,
      `<script>
export default {
  props: {
    size: { required: true, default: 'md', ['required']: false },
    tone: { required: false, default: 'light', ['required']: true },
  },
}
</script>`,
    ),
  ).toEqual([5]);
});
