<script setup lang="ts">
defineProps<{ errorMsg?: string; canSkip?: boolean; amount?: number; staleLabel?: string }>();
</script>

<template>
  <p>{{ errorMsg }}</p>
  <p>{{ amount }}</p>
</template>
