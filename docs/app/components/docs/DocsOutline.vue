<script setup lang="ts">
import { useWindowScroll } from "@vueuse/core";
defineProps<{ links: { id: string; text: string }[]; inline?: boolean }>();
const { y } = useWindowScroll();
const headings = shallowRef<HTMLElement[]>([]);
const current = computed(
  () => headings.value.findLast((el) => el.offsetTop < y.value + 118)?.id ?? headings.value[0]?.id,
);
onMounted(() => {
  headings.value = Array.from(document.querySelectorAll(".guide-main h2[id]"));
});
</script>

<template>
  <component
    :is="inline ? 'details' : 'aside'"
    class="guide-outline"
    :class="{ 'outline-inline': inline }"
  >
    <summary v-if="inline">On this page</summary>
    <strong v-else>On this page</strong>
    <nav aria-label="On this page">
      <a
        v-for="link in links"
        :key="link.id"
        :href="'#' + link.id"
        :aria-current="current === link.id ? 'location' : undefined"
        >{{ link.text }}</a
      >
    </nav>
  </component>
</template>
