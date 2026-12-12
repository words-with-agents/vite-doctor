<script setup lang="ts">
const open = useState("search-open", () => false);
const shortcut = ref("Ctrl K");
onMounted(() => {
  if (/Mac|iPhone|iPad/.test(navigator.platform)) shortcut.value = "⌘ K";
});
</script>

<template>
  <button
    type="button"
    data-search
    aria-label="Search documentation"
    aria-haspopup="dialog"
    @click="open = true"
  >
    <UIcon mode="svg" name="i-lucide-search" /><span>Search...</span><kbd>{{ shortcut }}</kbd>
  </button>
</template>
