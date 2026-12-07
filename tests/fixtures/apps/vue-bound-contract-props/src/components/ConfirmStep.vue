<script setup lang="ts">
defineProps<{ canSkip?: boolean; stepName?: string }>();
</script>

<template>
  <h2>{{ stepName }}</h2>
  <p>Confirm</p>
</template>
