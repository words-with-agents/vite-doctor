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
  <button type="button" class="btn" aria-live="polite" @click="copyCommand">
    {{ copied ? "Copied" : command ? "Copy command" : "Copy prompt" }}
  </button>
</template>
