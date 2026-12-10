<script setup lang="ts">
import type { Component } from "vue";

defineProps<{ steps: Array<{ name: string; main: Component }>; state: object }>();
</script>

<template>
  <ul>
    <li v-for="{ name, main } in steps" :key="name">
      <component
        :is="main"
        v-bind="{ errorMsg: undefined, canSkip: false, state, stepName: name }"
      />
    </li>
  </ul>
</template>
