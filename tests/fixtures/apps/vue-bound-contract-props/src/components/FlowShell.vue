<script setup lang="ts">
import { ref, type Ref } from "vue";
import type { Flow, Step } from "../flows/types";

const props = defineProps<{ flow: Flow }>();
const { steps } = props.flow;
const history: Ref<Step[]> = ref(steps.slice(0, 1));
</script>

<template>
  <component
    :is="main"
    v-for="{ name, main } in history"
    :key="name"
    v-bind="{ canSkip: false, state: {} }"
  />
</template>
