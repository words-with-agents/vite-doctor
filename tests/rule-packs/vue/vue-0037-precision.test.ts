import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noUnusedProps } from "../../../src/rule-packs/vue/rules/vue/no-unused-props.ts";

test("srcdev/nuxt-components app/components/05.forms/input-text/InputPasswordField.vue:51", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "app/components/InputPasswordField.vue": `<script setup lang="ts">
import InputTextField from './InputTextField.vue'
defineProps<{ type?: string; obsolete?: string }>()
const inputType = computed(() => showPassword.value ? 'text' : 'password')
</script>
<template><InputTextField :type="inputType" /></template>`,
      "app/components/InputTextField.vue": `<script setup lang="ts">
defineProps<{ type?: string }>()
</script>
<template><input :type="type" /></template>`,
    },
  });
  expect(diagnostics.map(({ code, why }) => [code, why])).toEqual([
    ["VUE0037", expect.stringContaining('prop "obsolete"')],
  ]);
});

test("lissy93/dashy src/components/FormElements/TabItem.vue:11", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/components/FormElements/TabItem.vue": `<template><div class="tab-item"><slot /></div></template>
<script>
export default {
  name: 'TabItem',
  props: {
    name: { type: String, required: true },
    obsolete: String,
  },
}
</script>`,
      "src/components/FormElements/Tabs.vue": `<script>
import { h } from 'vue'
export default {
  computed: {
    navItems() {
      const defaultSlot = this.$slots.default
      if (!defaultSlot) return []
      const vnodes = defaultSlot()
      const items = []
      const push = (node) => {
        if (!node.props?.name) return
        items.push({ name: node.props.name, vnode: { render: () => h(node) } })
      }
      vnodes.forEach((vnode) => {
        if (vnode.type === Symbol.for('v-fgt') && Array.isArray(vnode.children)) {
          vnode.children.forEach(push)
          return
        }
        push(vnode)
      })
      return items
    },
  },
}
</script>
<template><div>{{ navItems.length }}</div></template>`,
      "src/components/Configuration/ConfigContainer.vue": `<script>
import Tabs from '@/components/FormElements/Tabs'
import TabItem from '@/components/FormElements/TabItem'
export default { components: { Tabs, TabItem } }
</script>
<template><Tabs><TabItem :name="$t('config.main-tab')" obsolete="unused" /></Tabs></template>`,
    },
  });
  expect(diagnostics.map(({ code, why }) => [code, why])).toEqual([
    ["VUE0037", expect.stringContaining('prop "name"')],
    ["VUE0037", expect.stringContaining('prop "obsolete"')],
  ]);
  const usedByTabs = diagnostics.find(({ why }) => why.includes('prop "name"'));
  expect(usedByTabs?.diagnostic.fix).toContain(
    "check whether a component reads it from a slot VNode",
  );
});

test.each([
  ['<Child v-model.trim="value" />', "modelValue", "modelModifiers", []],
  ['<Child v-model:checked-state.trim="value" />', "checkedState", "checkedStateModifiers", []],
  ['<Child v-model="value" />', "modelValue", "modelModifiers", ["modelModifiers"]],
  [
    '<Child v-model:[key].trim="value" />',
    "modelValue",
    "modelModifiers",
    ["modelValue", "modelModifiers"],
  ],
  [
    '<input v-model.trim="value" />',
    "modelValue",
    "modelModifiers",
    ["modelValue", "modelModifiers"],
  ],
])("accounts for generated root props in %s", async (template, model, modifiers, unused) => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Wrapper.vue": `<script setup lang="ts">
import { ref } from 'vue'
defineProps<{ ${model}?: string; ${modifiers}?: string; obsolete?: string }>()
const value = ref('')
const key = 'dynamicModel'
</script>
<template>${template}</template>`,
    },
  });
  const reported = diagnostics.map(({ why }) => why);
  const expected = ["obsolete", ...unused];
  expect(reported).toHaveLength(expected.length);
  for (const prop of expected) {
    expect(reported).toContainEqual(expect.stringContaining(`prop "${prop}"`));
  }
});

test.each(["Teleport", "teleport", "Suspense", "suspense"])(
  "reports an unread prop bound on a non-inheriting %s root",
  async (tag) => {
    const { diagnostics } = await runRuleFixture({
      rule: noUnusedProps,
      files: {
        "src/Wrapper.vue": `<script setup lang="ts">
defineProps<{ to?: string }>()
</script>
<template><${tag} to="#fixed"><p /></${tag}></template>`,
      },
    });
    expect(diagnostics.map(({ code, why }) => [code, why])).toEqual([
      ["VUE0037", expect.stringContaining('prop "to"')],
    ]);
  },
);

test("vite-hub/vitehub packages/docs/runtime/app/components/DocsCodePre.vue:8", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "packages/docs/runtime/app/components/DocsCodePre.vue": `<script setup lang="ts">
const props = defineProps<{
  code?: string
  language?: string | null
  highlights?: number[]
  class?: string | null
}>()
const code = () => props.code ?? ""
</script>

<template>
  <div>
    <pre :class="[language && \`language-\${language}\`, $props.class]"><slot /></pre>
  </div>
</template>`,
    },
  });
  expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('prop "highlights"')]);
});

test.each([
  ["an array of objects", "{ id: string }[]"],
  ["a generic array of objects", "Array<{ id: string }>"],
  ["an array of arrays", "string[][]"],
  ["a mixed shorthand array union", "number[] | { id: string }[]"],
  ["a mixed generic array union", "Array<number> | ReadonlyArray<{ id: string }>"],
  ["a record", "Record<string, number>"],
])(
  "keeps an unread prop typed as %s, which renders [object Object] off the root",
  async (_, type) => {
    const { diagnostics } = await runRuleFixture({
      rule: noUnusedProps,
      files: {
        "src/Card.vue": `<script setup lang="ts">
defineProps<{ label: string; items?: ${type} }>()
</script>
<template><div>{{ label }}</div></template>`,
      },
    });
    expect(diagnostics).toEqual([]);
  },
);

test.each([
  ["number[]", "number[]"],
  ["ReadonlyArray<string>", "ReadonlyArray<string>"],
  ["a union of literals", '("a" | "b")[]'],
  ["a nullable union of primitive arrays", "number[] | ReadonlyArray<string> | null"],
])(
  "reports an unread prop typed as %s: it leaves a readable attribute, not [object Object]",
  async (_, type) => {
    const { diagnostics } = await runRuleFixture({
      rule: noUnusedProps,
      files: {
        "src/Card.vue": `<script setup lang="ts">
defineProps<{ label: string; items?: ${type} }>()
</script>
<template><div>{{ label }}</div></template>`,
      },
    });
    expect(diagnostics.map(({ why }) => why)).toEqual([expect.stringContaining('prop "items"')]);
  },
);

test.each([
  ["<List />", "number[]"],
  ['<div v-if="visible" /><List v-else />', "ReadonlyArray<number>"],
])(
  "keeps an unread primitive-array prop when %s can forward it to a component",
  async (root, type) => {
    const { diagnostics } = await runRuleFixture({
      rule: noUnusedProps,
      files: {
        "src/Card.vue": `<script setup lang="ts">
defineProps<{ items?: ${type} }>()
const visible = true
</script>
<template>${root}</template>`,
      },
    });
    expect(diagnostics).toEqual([]);
  },
);

test("keeps an unread Array prop when a local alias makes it an object", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Card.vue": `<script setup lang="ts">
type Array<T> = { value: T }
defineProps<{ items?: Array<number> }>()
</script>
<template><div /></template>`,
    },
  });
  expect(diagnostics).toEqual([]);
});

test("accepts props a dynamic component's v-bind contract passes to every step", async () => {
  const step = (props: string, body: string) => `<script setup lang="ts">
defineProps<{ ${props} }>()
</script>
<template><p>${body}</p><p>step</p></template>`;
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/components/Wizard.vue": `<script setup lang="ts">
defineProps<{ steps: Array<{ name: string; main: object }>; state: object }>()
</script>
<template>
  <component
    v-for="{ name, main } in steps"
    :key="name"
    :is="main"
    v-bind="{ errorMsg: undefined, 'can-skip': true, state, stepName: name }"
  />
</template>`,
      "src/steps.ts": `import AmountStep from './components/AmountStep.vue'
import ConfirmStep from './components/ConfirmStep.vue'
import OptionsStep from './components/OptionsStep.vue'
import Icon from './components/Icon.vue'
import Card from './components/Card.vue'
export const icon = Icon
export const card = Card
export const steps = [{ name: 'amount', main: AmountStep }, { name: 'confirm', main: ConfirmStep }, { name: 'options', main: OptionsStep }]`,
      "src/App.vue": `<script setup lang="ts">
import Wizard from './components/Wizard.vue'
import { steps } from './steps'
</script>
<template><Wizard :steps="steps" :state="{}" /></template>`,
      "src/components/AmountStep.vue": step(
        "errorMsg?: string; canSkip?: boolean; amount?: number; staleLabel?: string",
        "{{ errorMsg }} {{ amount }}",
      ),
      "src/components/ConfirmStep.vue": step(
        "canSkip?: boolean; stepName?: string",
        "{{ stepName }}",
      ),
      "src/components/OptionsStep.vue": `<script>
export default { props: { errorMsg: String, canSkip: Boolean } }
</script>
<template><p>{{ errorMsg }}</p><p>step</p></template>`,
      "src/components/Summary.vue": `<script setup lang="ts">
import Badge from './Badge.vue'
</script>
<template><component :is="Badge" v-bind="{ tone: 'info', size: 'sm' }" /></template>`,
      "src/components/Badge.vue": step("tone?: string; size?: string", "{{ tone }}"),
      "src/components/Icon.vue": step("name?: string; size?: string", "{{ name }}"),
      "src/components/Card.vue": step(
        "canSkip?: boolean; errorMsg?: string; title?: string",
        "{{ title }} {{ errorMsg }}",
      ),
      "src/components/Page.vue": `<script setup lang="ts">
import Card from './Card.vue'
</script>
<template><Card title="x" /></template>`,
    },
  });
  expect(diagnostics.map(({ file, why }) => [file.split("/").pop(), why])).toEqual([
    ["AmountStep.vue", expect.stringContaining('prop "staleLabel"')],
    ["Card.vue", expect.stringContaining('prop "canSkip"')],
    ["Icon.vue", expect.stringContaining('prop "size"')],
  ]);
});

test.each([
  { setup: "const { steps } = defineProps(['steps'])", source: "steps", reported: false },
  { setup: "const { steps: items } = defineProps(['steps'])", source: "items", reported: false },
  {
    setup: "defineProps(['steps', 'items']); const items = []",
    source: "items",
    reported: true,
  },
])("traces caller lists only for prop bindings: $setup", async ({ setup, source, reported }) => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/App.vue": `<script setup>
import Wizard from './Wizard.vue'
import { steps } from './steps'
</script>
<template><Wizard :steps="steps"${reported ? ' :items="steps"' : ""} /></template>`,
      "src/steps.ts": `import Step from './Step.vue'
export const steps = [Step]`,
      "src/Wizard.vue": `<script setup>${setup}</script>
<template><component v-for="step in ${source}" :is="step" v-bind="{ canSkip: true }" /></template>`,
      "src/Step.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
    },
  });
  const stepDiagnostics = diagnostics.filter(({ file }) => file.endsWith("/Step.vue"));
  expect(stepDiagnostics.map(({ why }) => why)).toEqual(
    reported ? [expect.stringContaining('prop "canSkip"')] : [],
  );
});

const typedRegistry = {
  "src/flows/types.ts": `import type { Component } from 'vue'
export type Step = { name: string; main: Component }
export type Panel = { name: string; main: Component }
export type StepInit = () => Promise<Step>`,
  "src/components/Flow.vue": `<script setup lang="ts">
import type { Ref } from 'vue'
import type { Step } from '../flows/types'
import { amountStep, pinStep, summaryStep } from '../flows/steps'
const history: Ref<Step[]> = ref([])
async function load() {
  history.value = [await amountStep(), await summaryStep()]
  history.value.push(await pinStep())
}
void load()
</script>
<template>
  <component
    v-for="{ name, main } in history"
    :key="name"
    :is="main"
    v-bind="{ errorMsg: undefined, canSkip: false, stepName: name }"
  />
</template>`,
  "src/components/AmountStep.vue": `<script setup lang="ts">
defineProps<{ errorMsg?: string; canSkip?: boolean; staleLabel?: string }>()
</script>
<template><p>amount</p><p>step</p></template>`,
  "src/components/PinStep.vue": `<script setup lang="ts">
defineProps<{ canSkip?: boolean; length?: number }>()
</script>
<template><p>{{ length }}</p><p>step</p></template>`,
  "src/components/SummaryStep.vue": `<script setup lang="ts">
defineProps<{ stepName?: string }>()
</script>
<template><p>summary</p><p>step</p></template>`,
  "src/components/PanelBody.vue": `<script setup lang="ts">
defineProps<{ canSkip?: boolean }>()
</script>
<template><p>panel</p><p>step</p></template>`,
};

const typedSteps = `import { defineAsyncComponent, h, markRaw } from 'vue'
import type { Panel, Step, StepInit } from './types'
const AmountStep = defineAsyncComponent(() => import('../components/AmountStep.vue'))
const PinStep = defineAsyncComponent(() => import('../components/PinStep.vue'))
const PanelBody = defineAsyncComponent(() => import('../components/PanelBody.vue'))
export const amountStep: StepInit = async () => ({ name: 'amount', main: markRaw(AmountStep) })
export const pinStep: StepInit = async () => {
  const length = 4
  return { name: 'pin', main: markRaw(props => h(PinStep, { ...props, length })) }
}
export const summaryStep = async () => ({
  name: 'summary',
  main: markRaw(defineAsyncComponent(() => import('../components/SummaryStep.vue'))),
} satisfies Step)
export const panel: Panel = { name: 'panel', main: markRaw(PanelBody) }`;

test("follows registries typed by the type a dynamic component's loop renders", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: { ...typedRegistry, "src/flows/steps.ts": typedSteps },
  });
  expect(
    diagnostics.map(({ file, why, confidence }) => [file.split("/").pop(), why, confidence]),
  ).toEqual([
    ["AmountStep.vue", expect.stringContaining('prop "staleLabel"'), "heuristic-high"],
    ["PanelBody.vue", expect.stringContaining('prop "canSkip"'), "heuristic-high"],
  ]);
});

test.each(["main-view", "["])("follows registry entries with static key %j", async (key) => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import { active, type Step } from './steps'
const history = ref<Step[]>([])
history.value.push(active)
</script>
<template><component v-for="step in history" :is="step['${key}']" v-bind="{ canSkip: true }" /></template>`,
      "src/steps.ts": `import Main from './Main.vue'
export type Step = { '${key}': typeof Main }
export const active: Step = { ['${key}']: Main }`,
      "src/Main.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
    },
  });
  expect(diagnostics).toEqual([]);
});

test("only keeps props for registry entries that something reads and forwarded VNodes that are rendered", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import { active, type Step } from './steps'
import Preview from './Preview.vue'
import Debug from './Debug.vue'
const history = ref<Step[]>([])
const step = await active()
history.value.push(step)
</script>
<template>
  <component v-for="entry in history" :is="entry.main" v-bind="{ canSkip: true }" />
  <Preview /><Debug />
</template>`,
      "src/steps.ts": `import { h, markRaw, type Component } from 'vue'
import Main from './Main.vue'
import Debug from './Debug.vue'
import Preview from './Preview.vue'
export type Step = { main: Component }
export const preview: Step = { main: Preview }
export async function active(): Promise<Step> { return { main: markRaw(props => {
  const debug = () => h(Debug, props)
  h(Debug, props)
  return h(Main, props)
}) } }`,
      "src/Main.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
      "src/Preview.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
      "src/Debug.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
    },
  });
  expect(diagnostics.map(({ file, confidence }) => [file.split("/").pop(), confidence])).toEqual([
    ["Debug.vue", "heuristic-high"],
    ["Preview.vue", "heuristic-high"],
  ]);
});

const readerFlow = `<script setup lang="ts">
import { ref, type Ref } from 'vue'
import type { Flow, Step } from '../flows/types'
const props = defineProps<{ flow: Flow }>()
const { steps } = props.flow
const history: Ref<Step[]> = ref(steps.slice(0, 1))
</script>
<template>
  <component v-for="{ name, main } in history" :key="name" :is="main" v-bind="{ canSkip: false, state: {} }" />
</template>`;

const readerFiles = {
  "src/flows/types.ts": `import type { Component } from 'vue'
export type Step = { name: string; main: Component }
export type Panel = { name: string; main: Component }
export type Flow = { steps: Step[] }
export type StepInit = () => Promise<Step>`,
  "src/components/Flow.vue": readerFlow,
  "src/components/AmountStep.vue": `<script setup lang="ts">
defineProps<{ canSkip?: boolean; state?: object; aliasOnly?: string }>()
</script>
<template><p>amount</p></template>`,
  "src/components/PinStep.vue": `<script setup lang="ts">
defineProps<{ canSkip?: boolean }>()
</script>
<template><p>pin</p></template>`,
  "src/components/PanelBody.vue": `<script setup lang="ts">
defineProps<{ canSkip?: boolean }>()
</script>
<template><p>panel</p></template>`,
  "src/components/Unlisted.vue": `<script setup lang="ts">
defineProps<{ canSkip?: boolean }>()
</script>
<template><p>unlisted</p></template>`,
  "src/flows/steps.ts": `import { defineAsyncComponent, markRaw } from 'vue'
import type { Panel, Step, StepInit } from './types'
const AmountStep = defineAsyncComponent(() => import('../components/AmountStep.vue'))
const PinStep = defineAsyncComponent(() => import('../components/PinStep.vue'))
const PanelBody = defineAsyncComponent(() => import('../components/PanelBody.vue'))
const Unlisted = defineAsyncComponent(() => import('../components/Unlisted.vue'))
export const amountStep: StepInit = async () => ({ name: 'amount', main: markRaw(AmountStep) })
export const pinStep: Step = { name: 'pin', main: markRaw(PinStep) }
export const panel: Panel = { name: 'panel', main: markRaw(PanelBody) }
export const unlisted: Step = { name: 'unlisted', main: markRaw(Unlisted) }`,
};

test.each([
  [
    "a named import",
    "import { amountStep, pinStep, panel } from './steps'\nexport const all = [amountStep, pinStep, panel]",
  ],
  ["a dynamic import", "export const load = async () => (await import('./steps')).pinStep"],
  ["a namespace import", "import * as steps from './steps'\nexport const all = steps"],
])("links typed registry values another module reads through %s", async (_name, reader) => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: { ...readerFiles, "src/flows/index.ts": reader },
  });
  const reported = diagnostics.map(({ file, why }) => [file.split("/").pop(), why]);
  expect(reported).toContainEqual(["PanelBody.vue", expect.stringContaining('prop "canSkip"')]);
  expect(reported).toContainEqual(["AmountStep.vue", expect.stringContaining('prop "aliasOnly"')]);
  expect(reported.map(([file]) => file)).not.toContain("PinStep.vue");
  expect(reported).not.toContainEqual([
    "AmountStep.vue",
    expect.stringContaining('prop "canSkip"'),
  ]);
});

const registryChild = `<script setup>defineProps(['canSkip'])</script><template><p /></template>`;
const registryLoop = `<component v-for="entry in history" :is="entry.main" v-bind="{ canSkip: true }" />`;
const registryTypes = `import type { Component } from 'vue'
export type Step = { main: Component }`;

test.each([
  [
    "default",
    "export default function makeStep(): Step { return { main: Child } }",
    "",
    "import make from './steps'",
    "make()",
  ],
  [
    "alias",
    "const step: Step = { main: Child }; export { step as active }",
    "",
    "import { active } from './steps'",
    "active",
  ],
  [
    "barrel",
    "export const step: Step = { main: Child }",
    "export { step } from './steps'",
    "import { step } from './barrel'",
    "step",
  ],
])(
  "links a rendered registry entry imported through a %s",
  async (_name, declaration, barrel, imported, entry) => {
    const { diagnostics } = await runRuleFixture({
      rule: noUnusedProps,
      files: {
        "src/Child.vue": registryChild,
        "src/types.ts": registryTypes,
        "src/steps.ts": `import Child from './Child.vue'; import type { Step } from './types'; ${declaration}`,
        "src/barrel.ts": barrel,
        "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import type { Step } from './types'
${imported}
const history = ref<Step[]>([${entry}])
</script><template>${registryLoop}</template>`,
      },
    });
    expect(diagnostics).toEqual([]);
  },
);

test("links a registry entry passed to a typed loop from an ordinary SFC script", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Child.vue": registryChild,
      "src/types.ts": registryTypes,
      "src/steps.ts": `import Child from './Child.vue'; import type { Step } from './types'; export const step: Step = { main: Child }`,
      "src/App.vue": `<script>
import Flow from './Flow.vue'
import { step } from './steps'
export default { components: { Flow }, data: () => ({ steps: [step] }) }
</script><template><Flow :steps="steps" /></template>`,
      "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import type { Step } from './types'
const props = defineProps<{ steps: Step[] }>()
const history = ref<Step[]>(props.steps.slice())
</script><template>${registryLoop}</template>`,
    },
  });
  expect(diagnostics).toEqual([]);
});

test.each([
  ["template text", "", "<p>preview</p>", false],
  ["a shadowing loop alias", "", '<p v-for="preview in history">{{ preview }}</p>', false],
  ["a template write", "", '<button @click="preview = replacement" />', false],
  ["a script write", "preview = replacement", "", false],
  ["a template read", "", "<p>{{ preview.main }}</p>", true],
])("checks whether %s reads the setup registry binding", async (_name, script, template, read) => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Child.vue": registryChild,
      "src/types.ts": registryTypes,
      "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import Child from './Child.vue'
import type { Step } from './types'
const history = ref<Step[]>([])
declare const replacement: Step
let preview: Step = { main: Child }
${script}
</script><template>${registryLoop}${template}</template>`,
    },
  });
  expect(diagnostics.map(({ confidence }) => confidence)).toEqual(read ? [] : ["heuristic-high"]);
});

test.each([
  ["an explicit bind", '<Picker :preview-step="previewStep" @pick="history.push($event)" />', true],
  ["a same-name bind", '<Picker :preview-step @pick="history.push($event)" />', true],
  ["a literal attribute", '<Picker preview-step="previewStep" />', false],
  ["a shadowed same-name bind", '<Picker v-for="previewStep in history" :preview-step />', false],
  [
    "a same-name bind in a shadowing slot",
    '<Picker v-slot="{ previewStep }"><Picker :preview-step /></Picker>',
    false,
  ],
  ["a dotted component", '<previewStep.main v-bind="{ canSkip: true }" />', true],
  [
    "a dotted component alongside a template hoist",
    '<p v-for="n in 2" class="foo">{{ n }}</p><previewStep.main v-bind="{ canSkip: true }" />',
    true,
  ],
  [
    "a Vue is override whose setup binding shadows a template hoist",
    '<p v-for="n in 2" class="foo">{{ n }}</p><button is="vue:_hoisted_1.main" />',
    true,
    "_hoisted_1",
  ],
  [
    "a dotted component with an unrelated loop alias",
    '<previewStep.main v-for="item in [1]" />',
    true,
  ],
  [
    "a dotted component with a same-name loop alias",
    '<previewStep.main v-for="previewStep in [{ main: Picker }]" />',
    false,
  ],
  [
    "a dotted component inside a shadowing slot",
    '<Picker v-slot="{ previewStep }"><previewStep.main /></Picker>',
    false,
  ],
  ["a Vue is override", '<button is="vue:previewStep.main" v-bind="{ canSkip: true }" />', true],
  ["a native is attribute", '<button is="previewStep.main" />', false],
  ["a dotted tag in v-pre", "<p v-pre><previewStep.main :preview-step /></p>", false],
])(
  "checks whether %s reads the template registry binding",
  async (_name, template, read, binding = "previewStep") => {
    const { diagnostics } = await runRuleFixture({
      rule: noUnusedProps,
      files: {
        "src/Child.vue": registryChild,
        "src/Picker.vue": `<script setup lang="ts">
import type { Step } from './types'
defineProps<{ previewStep?: Step }>()
const emit = defineEmits<{ pick: [step: Step] }>()
</script><template><button v-if="previewStep" @click="emit('pick', previewStep)" /></template>`,
        "src/types.ts": registryTypes,
        "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import Child from './Child.vue'
import Picker from './Picker.vue'
import type { Step } from './types'
const history = ref<Step[]>([])
const ${binding}: Step = { main: Child }
</script><template>${registryLoop}${template}</template>`,
      },
    });
    expect(diagnostics.map(({ confidence }) => confidence)).toEqual(read ? [] : ["heuristic-high"]);
  },
);

test.each([
  ["an unconsumed export alias", "export { preview as step }", ""],
  ["an unconsumed default export", "export default (preview)", ""],
  ["a type-only namespace import", "export { preview }", "import type * as steps from './steps'"],
  ["a type-only re-export", "export { preview }", "export type { preview } from './steps'"],
  ["an inline type-only re-export", "export { preview }", "export { type preview } from './steps'"],
  ["a type-only star re-export", "export { preview }", "export type * from './steps'"],
  ["a star re-export of a default", "export default preview", "export * from './steps'"],
  ["a namespace import of a private binding", "", "import * as steps from './steps'"],
])("does not treat %s as a value read", async (_name, exported, consumer) => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Child.vue": registryChild,
      "src/types.ts": registryTypes,
      "src/Flow.vue": `<script setup lang="ts">
import { ref } from 'vue'
import type { Step } from './types'
const history = ref<Step[]>([])
</script><template>${registryLoop}</template>`,
      "src/steps.ts": `import Child from './Child.vue'
import type { Step } from './types'
const preview: Step = { main: Child }
${exported}`,
      "src/consumer.ts": consumer,
    },
  });
  expect(diagnostics.map(({ confidence }) => confidence)).toEqual(["heuristic-high"]);
});

test("does not link a typed registry value that nothing reads", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      ...readerFiles,
      "src/flows/index.ts": "import { pinStep } from './steps'\nexport const all = [pinStep]",
    },
  });
  expect(
    diagnostics.map(({ file, why, confidence }) => [file.split("/").pop(), why, confidence]),
  ).toEqual([
    ["AmountStep.vue", expect.stringContaining('prop "canSkip"'), "heuristic-high"],
    ["AmountStep.vue", expect.stringContaining('prop "aliasOnly"'), "heuristic-high"],
    ["PanelBody.vue", expect.stringContaining('prop "canSkip"'), "heuristic-high"],
    ["Unlisted.vue", expect.stringContaining('prop "canSkip"'), "heuristic-high"],
  ]);
});

test("combines literal registry entries with entries added by a reachable mutation", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Flow.vue": `<script setup lang="ts">
import Preview from './Preview.vue'
import { active, type Step } from './steps'
const history: Step[] = [{ main: Preview }]
history.push(active)
</script>
<template><component v-for="step in history" :is="step.main" v-bind="{ canSkip: true }" /></template>`,
      "src/steps.ts": `import Main from './Main.vue'
export type Step = { main: typeof Main }
export const active: Step = { main: Main }`,
      "src/Main.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
      "src/Preview.vue": `<script setup>defineProps(['canSkip'])</script><template><p /></template>`,
    },
  });
  expect(diagnostics).toEqual([]);
});

test("lowers confidence for a registry whose objects Doctor cannot link by type", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      ...typedRegistry,
      "src/flows/steps.ts": `import { defineAsyncComponent, markRaw } from 'vue'
const AmountStep = defineAsyncComponent(() => import('../components/AmountStep.vue'))
export const amountStep = async () => ({ name: 'amount', main: markRaw(AmountStep) })`,
    },
  });
  expect(
    diagnostics.map(({ file, why, confidence }) => [file.split("/").pop(), why, confidence]),
  ).toEqual([
    ["AmountStep.vue", expect.stringContaining('prop "errorMsg"'), "heuristic-medium"],
    ["AmountStep.vue", expect.stringContaining('prop "canSkip"'), "heuristic-medium"],
    ["AmountStep.vue", expect.stringContaining('prop "staleLabel"'), "heuristic-high"],
    ["PanelBody.vue", expect.stringContaining('prop "canSkip"'), "heuristic-high"],
    ["PinStep.vue", expect.stringContaining('prop "canSkip"'), "heuristic-high"],
    ["SummaryStep.vue", expect.stringContaining('prop "stepName"'), "heuristic-high"],
  ]);
});

test("keeps a single kebab-case prop for a local loop, but not for an unresolved loop", async () => {
  const { diagnostics } = await runRuleFixture({
    rule: noUnusedProps,
    files: {
      "src/Wizard.vue": `<script setup>
import Step from './Step.vue'
import Other from './Other.vue'
defineProps(['unknownSteps'])
const steps = [Step]
const unrelated = [Other]
</script>
<template>
  <component v-for="step in steps" :is="step" v-bind="{ canSkip: true }" />
  <component v-for="step in unknownSteps" :is="step" v-bind="{ 'can-skip': false, canSkip: true }" />
</template>`,
      "src/Step.vue": `<script setup>defineProps({ 'can-skip': Boolean })</script><template><p /></template>`,
      "src/Other.vue": `<script setup>defineProps({ canSkip: Boolean })</script><template><p /></template>`,
    },
  });
  expect(diagnostics.map(({ file, why }) => [file.split("/").pop(), why])).toEqual([
    ["Other.vue", expect.stringContaining('prop "canSkip"')],
  ]);
});

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const boundContract = fileURLToPath(
  new URL("../../fixtures/apps/vue-bound-contract-props", import.meta.url),
);

test.skipIf(!existsSync(cli))(
  "vue-bound-contract-props fixture app reports the leftover prop and the static lookalike under the Strict Preset",
  () => {
    const run = spawnSync(
      process.execPath,
      [cli, boundContract, "--format", "json", "--no-cache", "--strict"],
      { encoding: "utf8", env: { ...process.env, VITE_DOCTOR_SERVER: "0" } },
    );
    if (run.error) throw run.error;
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{ code: string; message: string; location: { path: string } }>;
    };
    expect(
      report.diagnostics
        .filter((d) => d.code === "VUE0037")
        .map((d) => [d.location.path, d.message.match(/"(\w+)"/)?.[1]]),
    ).toEqual([
      ["src/components/AmountStep.vue", "staleLabel"],
      ["src/components/PanelBody.vue", "canSkip"],
      ["src/components/ProfileCard.vue", "canSkip"],
      ["src/components/SummaryStep.vue", "note"],
    ]);
  },
  60_000,
);
