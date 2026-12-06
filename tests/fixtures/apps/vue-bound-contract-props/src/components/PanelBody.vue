<script setup lang="ts">
defineProps<{ canSkip?: boolean; title?: string }>();
</script>

<template>
  <p>{{ title }}</p>
  <p>panel</p>
</template>
