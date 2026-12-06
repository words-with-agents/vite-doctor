<script setup lang="ts">
defineProps<{ canSkip?: boolean; length?: number }>();
</script>

<template>
  <p>{{ length }}</p>
  <p>pin</p>
</template>
