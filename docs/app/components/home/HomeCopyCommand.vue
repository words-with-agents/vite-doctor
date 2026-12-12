<script setup lang="ts">
import { useClipboard } from "@vueuse/core";
import { trackEvent } from "../../utils/analytics";
import { agentPrompt } from "../../utils/home-copy";

const { command } = defineProps<{ command?: string }>();
const { copy, copied } = useClipboard({ legacy: true, copiedDuring: 1500 });

async function copyCommand() {
  await copy(command ?? agentPrompt);
  trackEvent("copy_command", command ?? "agent prompt");
}
</script>

<template>
  <button
    type="button"
    :class="command ? 'copy-command' : 'btn'"
    :title="command ? 'Copy command' : undefined"
    aria-live="polite"
    @click="copyCommand"
  >
    <UIcon v-if="copied" mode="svg" name="i-lucide-check" />
    <UIcon v-else mode="svg" name="i-lucide-copy" />
    <span :class="{ 'sr-only': command }">{{
      copied ? "Copied" : command ? "Copy command" : "Copy prompt"
    }}</span>
  </button>
</template>
