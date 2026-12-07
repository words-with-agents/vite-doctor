<script setup lang="ts">
function slugOf(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function anonymousCopy(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, "_");
}

function renamedCopy(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "_");
}
</script>

<template>
  <span>{{ slugOf("A b") }} {{ anonymousCopy("A b") }} {{ renamedCopy("A b") }}</span>
</template>
