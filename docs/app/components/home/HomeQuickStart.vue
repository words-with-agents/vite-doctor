<script setup lang="ts">
import { agentPrompt } from "../../utils/home-copy";

defineProps<{ expanded?: boolean }>();

const commands = {
  npm: "npx vite-doctor .",
  pnpm: "pnpm dlx vite-doctor .",
  yarn: "yarn dlx vite-doctor .",
  bun: "bunx vite-doctor .",
};
const manager = ref<keyof typeof commands>("npm");
</script>

<template>
  <div class="quick-start">
    <p v-if="expanded" class="prompt-text">{{ agentPrompt }}</p>
    <div class="start-actions">
      <HomeCopyCommand />
      <NuxtLink v-if="!expanded" to="/cli"
        >Get started <UIcon mode="svg" name="i-lucide-arrow-right"
      /></NuxtLink>
    </div>
    <div class="terminal-command">
      <UIcon mode="svg" name="i-lucide-terminal" />
      <select v-model="manager" aria-label="Package manager" title="Choose a terminal command">
        <option v-for="(command, name) in commands" :key="name" :value="name">{{ command }}</option>
      </select>
      <HomeCopyCommand :key="manager" :command="commands[manager]" />
    </div>
  </div>
</template>
