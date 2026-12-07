<script setup lang="ts">
import { ref, type Ref } from "vue";
import { pinStep } from "../flows/registry";
import type { Step } from "../flows/types";

const history: Ref<Step[]> = ref([]);
void pinStep().then((step) => history.value.push(step));
</script>

<template>
  <component
    :is="main"
    v-for="{ name, main } in history"
    :key="name"
    v-bind="{ errorMsg: undefined, canSkip: false, stepName: name }"
  />
</template>
