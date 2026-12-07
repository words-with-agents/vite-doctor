<script setup lang="ts">
import { slugify } from "#layers/base/app/utils/slugify";
</script>

<template>
  <Banner :id="slugify('home')" />
</template>
