<script setup lang="ts">
import { onKeyStroke } from "@vueuse/core";
import { diagnostics } from "#build/rules-navigation-entries.mjs";
import { guideForPath, guides, groups } from "../utils/guides";

const route = useRoute();
const list = useDiagnosticList();
const open = ref(false);
const sidebar = useTemplateRef<HTMLElement>("sidebar");
const trigger = useTemplateRef<HTMLButtonElement>("trigger");
const entry = computed(() => diagnostics.find((d) => d.code === route.params.code));
const current = computed(() =>
  entry.value ? guides.find((g) => g.pack === entry.value?.pack) : guideForPath(route.path),
);
const isDirectory = computed(() => route.path.endsWith("/diagnostics"));
const reference = computed(() => isDirectory.value || !!entry.value);
const counts = Object.groupBy(diagnostics, (d) => d.pack);
const topics = [
  ["/cli/reports", "Reports"],
  ["/cli/configuration", "Configuration"],
  ["/cli/ci", "CI"],
  ["/cli/workspaces", "Workspaces"],
  ["/cli/cache", "Cache"],
  ["/design-system/classes", "Utility classes"],
  ["/extending", "Extending Doctor"],
  ["/extending/visitors", "Visitors"],
  ["/extending/shipping", "Shipping"],
  ["/extending/testing", "Testing"],
  ["/extending/rule-inputs", "Rule inputs"],
] as const;
const selected = computed(() => {
  if (reference.value) return current.value?.directory ?? "/diagnostics";
  if (topics.some(([path]) => path === route.path)) return route.path;
  return current.value?.path;
});

watch(
  () => route.path,
  () => {
    open.value = false;
    if (!reference.value) list.value = { filter: "" };
  },
);
function reveal() {
  const panel = sidebar.value;
  const active = panel?.querySelector<HTMLElement>('[aria-current="page"]');
  if (!panel || !active) return;
  if (open.value) active.focus({ preventScroll: true });
  const top = active.offsetTop;
  if (top < panel.scrollTop || top + active.offsetHeight > panel.scrollTop + panel.clientHeight) {
    panel.scrollTop = top - panel.clientHeight / 2;
  }
}
watch([selected, open], reveal, { flush: "post" });
onMounted(reveal);
onKeyStroke("Escape", () => {
  if (!open.value) return;
  open.value = false;
  trigger.value?.focus();
});
</script>

<template>
  <div id="docs">
    <header class="docs-bar">
      <div class="docs-wrap">
        <button
          ref="trigger"
          class="side-trigger"
          aria-label="Toggle navigation"
          :aria-expanded="open"
          aria-controls="sidebar"
          @click="open = !open"
        >
          <UIcon mode="svg" :name="open ? 'i-lucide-x' : 'i-lucide-menu'" />
        </button>
        <NuxtLink to="/" class="wordmark" aria-label="Vite Doctor home"
          ><UIcon mode="svg" name="i-lucide-activity" />Vite <b>Doctor</b></NuxtLink
        >
        <nav aria-label="Main">
          <NuxtLink to="/cli" :aria-current="!reference ? 'page' : undefined">Guides</NuxtLink>
          <NuxtLink to="/diagnostics" :aria-current="reference ? 'page' : undefined"
            >Diagnostics</NuxtLink
          >
        </nav>
        <AppSearchButton @click="open = false" />
        <a
          class="source"
          href="https://github.com/words-with-agents/vite-doctor"
          target="_blank"
          rel="noopener"
          aria-label="GitHub"
        >
          <UIcon mode="svg" name="i-simple-icons-github" />
        </a>
      </div>
    </header>
    <div class="docs-wrap docs-layout">
      <nav
        id="sidebar"
        ref="sidebar"
        aria-label="Documentation"
        :class="{ open }"
        @click="open = false"
      >
        <div v-for="group in groups" :key="group.title" class="guide-group">
          <h3>{{ group.title }}</h3>
          <template v-for="guide in group.guides" :key="guide.pack">
            <div class="pack">
              <NuxtLink
                :to="guide.path"
                :aria-current="selected === guide.path ? 'page' : undefined"
              >
                <UIcon mode="svg" :name="guide.icon" />{{ guide.label }}
              </NuxtLink>
              <NuxtLink
                class="section-codes"
                :to="guide.directory"
                :aria-label="guide.name + ' diagnostics'"
                :aria-current="selected === guide.directory ? 'page' : undefined"
              >
                <span>{{ guide.pack === "core" ? "Workspace" : "Diagnostics" }}</span
                ><small>{{ counts[guide.pack]?.length }}</small>
              </NuxtLink>
            </div>
            <NuxtLink v-if="guide.pack === 'core'" to="/diagnostics"
              ><UIcon mode="svg" name="i-lucide-activity" />All diagnostics</NuxtLink
            >
          </template>
        </div>
        <div class="guide-group">
          <h3>Reference</h3>
          <NuxtLink v-for="[path, label] in topics" :key="path" :to="path">{{ label }}</NuxtLink>
        </div>
      </nav>
      <div class="side-shade" :hidden="!open" @click="open = false" />
      <slot />
    </div>
  </div>
</template>
