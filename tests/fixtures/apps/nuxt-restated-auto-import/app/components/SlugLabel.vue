<script setup lang="ts">
function slugOf(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
</script>

<template>
  <span>{{ slugOf("A b") }}</span>
</template>
