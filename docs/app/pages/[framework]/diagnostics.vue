<script setup lang="ts">
import { guideForDirectory } from "../../utils/guides";
definePageMeta({
  layout: "docs",
  header: false,
  footer: false,
  validate: (route) => !!guideForDirectory(route.path),
});
</script>
<template><DocsDirectory /></template>
