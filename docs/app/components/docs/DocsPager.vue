<script setup lang="ts">
type Link = { path: string; label: string };
defineProps<{ previous?: Link; next?: Link }>();
</script>
<template>
  <nav class="pager" aria-label="Previous and next">
    <NuxtLink v-if="previous" :to="previous.path" rel="prev"
      ><UIcon mode="svg" name="i-lucide-arrow-left" />{{ previous.label }}</NuxtLink
    >
    <NuxtLink v-if="next" :to="next.path" rel="next"
      >{{ next.label }}<UIcon mode="svg" name="i-lucide-arrow-right"
    /></NuxtLink>
  </nav>
</template>
