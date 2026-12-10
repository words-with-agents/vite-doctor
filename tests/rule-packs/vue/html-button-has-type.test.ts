import { expect, test } from "vite-plus/test";
import { htmlButtonHasType } from "../../../src/rule-packs/vue/rules/vue/html-button-has-type.ts";
import { runVueSfcRuleFixture } from "../../rule-fixtures.ts";

test("wolfstar-project/wolfstar.rocks app/components/discord/chat-message-composer.vue:80,88", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<script setup>
import { computed } from 'vue'
const DECORATION = { "type": "button" }
const appsButton = computed(() => ({ "type": "button" }))
</script>
<template>
  <form>
    <button v-bind="DECORATION" />
    <button v-bind="appsButton" :class="inFieldButton" />
    <button :class="inFieldButton" />
  </form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["VUE0022", 10]]);
});

test("reports when an inline object binding cannot supply type", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <form>
    <button v-bind="{ class: 'secondary' }">Cancel</button>
    <button v-bind="{ ['class']: buttonClass }" />
    <button v-bind="{}" />
    <button v-bind="{ type: 'button' }" />
    <button v-bind="{ '^TYPE': 'button' }" />
    <button v-bind="{ [\`type\`]: 'button' }" />
    <button v-bind="{ [key]: value }" />
    <button v-bind="{ ...attrs, class: 'secondary' }" />
    <button v-bind="{ class: 'secondary' }" :type="buttonType" />
    <button v-bind="{ __proto__: attrs }" />
  </form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
    ["VUE0022", 3],
    ["VUE0022", 4],
    ["VUE0022", 5],
  ]);
});

test("names number, string and template keys of an inline object binding", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <form>
    <button v-bind="{ 1: value }" />
    <button v-bind="{ [1]: value }" />
    <button v-bind="{ ['type']: value }" />
    <button v-bind="{ [\`\${key}\`]: value }" />
    <button v-bind="{ type }" />
    <button v-bind="{ [type]: value }" />
  </form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
    ["VUE0022", 3],
    ["VUE0022", 4],
  ]);
});

test("ignores buttons outside a form and reports nested ones", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <button>Outside</button>
  <form>
    <div><button>Inside</button></div>
  </form>
  <button>After</button>
  <form v-if="open"><template v-if="x"><button>Nested</button></template></form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
    ["VUE0022", 4],
    ["VUE0022", 7],
  ]);
});

test("uses a literal form reference instead of template ancestry", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <button form="profile">Apply</button>
  <form id="profile" />
  <button form="profile" type="button">Cancel</button>
  <form>
    <button form="missing">No owner</button>
    <button form="">Empty owner</button>
    <button :form="target">Unknown owner</button>
    <button form="profile">Apply to profile</button>
  </form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
    ["VUE0022", 2],
    ["VUE0022", 9],
  ]);
});

test("does not inherit a form across an enabled or dynamic Teleport", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <form id="profile">
    <Teleport to="body">
      <button>Out</button>
      <button form="profile">Apply</button>
      <form><button>Inner</button></form>
      <button>Still out</button>
    </Teleport>
    <teleport to="body" :disabled="stay"><button>Maybe out</button></teleport>
    <Teleport to="body" disabled><button>In place</button></Teleport>
    <button>Back inside</button>
  </form>
  <button>Outside</button>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
    ["VUE0022", 5],
    ["VUE0022", 6],
    ["VUE0022", 10],
    ["VUE0022", 11],
  ]);
});

test("elk app/components/publish/PublishWidget.vue:562 leaves buttons with an unconditional click.prevent", async () => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <form>
    <button @click.prevent="remove(1)" />
    <button v-on:click.stop.prevent="remove(2)" />
    <button @click.stop="remove(3)" />
    <button @mousedown.prevent="remove(4)" />
    <button @click="remove(5)" />
    <button @click.prevent.self="remove(6)" />
    <button @click="track" @click.prevent.capture="remove(7)" />
  </form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([
    ["VUE0022", 5],
    ["VUE0022", 6],
    ["VUE0022", 7],
  ]);
});

test.each([
  "click.self.prevent",
  "click.ctrl.prevent",
  "click.prevent.once",
  "click.passive.prevent",
  "click.prevent.right",
  "click.prevent.middle",
  "[event].prevent",
])("reports when @%s does not always cancel click", async (listener) => {
  const { diagnostics } = await runVueSfcRuleFixture(
    htmlButtonHasType,
    `<template>
  <form>
    <button @${listener}="remove"><span>Remove</span></button>
  </form>
</template>`,
  );
  expect(diagnostics.map(({ code, range }) => [code, range?.line])).toEqual([["VUE0022", 3]]);
});
