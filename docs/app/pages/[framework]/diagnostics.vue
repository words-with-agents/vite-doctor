<script setup lang="ts">
import { guides } from "../../utils/guides";
definePageMeta({
  layout: "docs",
  header: false,
  footer: false,
  validate: (route) => guides.some((guide) => guide.directory === route.path),
});
</script>
<template><DocsDirectory /></template>
