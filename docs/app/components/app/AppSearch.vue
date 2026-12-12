<script setup lang="ts">
import { onKeyStroke } from "@vueuse/core";

const open = useState("search-open", () => false);
const route = useRoute();
watch(
  () => route.fullPath,
  () => {
    open.value = false;
  },
);

onKeyStroke((event) => {
  if (event.isComposing || event.altKey || event.repeat) return;
  const shortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
  if (
    !shortcut &&
    (event.key !== "/" ||
      (event.target instanceof HTMLElement &&
        event.target.closest("input,textarea,select,[contenteditable]")))
  )
    return;
  event.preventDefault();
  open.value = !open.value;
});
</script>

<template>
  <LazyAppSearchDialog v-if="open" @close="open = false" />
</template>
