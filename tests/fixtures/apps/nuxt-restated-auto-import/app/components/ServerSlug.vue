<script setup lang="ts">
const toSlug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
</script>

<template>
  <span>{{ toSlug("A title") }}</span>
</template>
