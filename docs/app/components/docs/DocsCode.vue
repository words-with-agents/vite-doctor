<script setup lang="ts">
const { language, filename } = defineProps<{ language?: string; filename?: string }>();
const terminal = computed(() => language === "bash" || language === "sh");
</script>

<template>
  <ProsePre
    :language="language"
    :filename="filename || (terminal ? 'Terminal' : language)"
    :icon="terminal ? 'i-lucide-terminal' : undefined"
    :ui="{
      root: 'term',
      header: 'file-label border-0 rounded-none',
      filename: 'text-inherit text-xs',
      base: 'bg-transparent border-0 whitespace-pre rounded-none',
      copy: 'copy-code lg:opacity-100 ring-0 bg-transparent',
    }"
    ><slot
  /></ProsePre>
</template>
