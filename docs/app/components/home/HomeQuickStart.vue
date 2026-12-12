<script setup lang="ts">
defineProps<{ expanded?: boolean }>();

const commands = {
  pnpm: "pnpm dlx vite-doctor .",
  npm: "npx vite-doctor .",
  yarn: "yarn dlx vite-doctor .",
  bun: "bunx vite-doctor .",
};
const terminal = ref(false);
const manager = ref<keyof typeof commands>("pnpm");
const command = computed(() => (terminal.value ? commands[manager.value] : undefined));
</script>

<template>
  <div class="widget" :class="{ 'how-it-works-prompt': expanded }">
    <div class="tabs">
      <span :class="{ on: !terminal }">
        <button type="button" :aria-pressed="!terminal" @click="terminal = false">
          Copy prompt
        </button>
      </span>
      <span :class="{ on: terminal }">
        <button type="button" :aria-pressed="terminal" @click="terminal = true">Terminal</button>
      </span>
      <select v-if="terminal" v-model="manager" aria-label="Package manager">
        <option v-for="(_, name) in commands" :key="name">{{ name }}</option>
      </select>
    </div>
    <p v-if="expanded" class="how-it-works-ptext">
      <template v-if="command">{{ command }}</template>
      <template v-else
        >Run <code>npx vite-doctor . --format agent</code>. Follow any <code>more</code> or
        <code>full</code> instructions if details are hidden, fix the applicable findings using the
        remediation and docs, then rerun to verify.</template
      >
    </p>
    <div :class="expanded ? 'how-it-works-prow' : 'widget-row'">
      <code v-if="!expanded">{{ command ?? commands.npm }}</code>
      <HomeCopyCommand :key="command ?? 'prompt'" :command="command" />
    </div>
  </div>
</template>
