<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";
import { diagnostics } from "#build/rules-navigation-entries.mjs";
import { guideForPath, guides, groups } from "../utils/guides";

const route = useRoute();
const list = useDiagnosticList();
const { open: searchOpen } = useContentSearch();
const mobile = useMediaQuery("(max-width: 900px)");
const open = ref(false);
const drawer = useTemplateRef<HTMLDialogElement>("drawer");
const sidebar = useTemplateRef<HTMLElement>("sidebar");
const trigger = useTemplateRef<HTMLButtonElement>("trigger");
const entry = computed(() => diagnostics.find((d) => d.code === route.params.code));
const current = computed(() =>
  entry.value ? guides.find((g) => g.pack === entry.value?.pack) : guideForPath(route.path),
);
const isDirectory = computed(() => /\/diagnostics\/?$/.test(route.path));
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
    closeDrawer();
    if (!reference.value) list.value = { filter: "" };
  },
);
function reveal() {
  const panel = sidebar.value;
  const active = panel?.querySelector<HTMLElement>('[aria-current="page"]');
  if (!panel || !active) return;
  const top = active.offsetTop;
  if (top < panel.scrollTop || top + active.offsetHeight > panel.scrollTop + panel.clientHeight) {
    panel.scrollTop = top - panel.clientHeight / 2;
  }
}
watch(selected, reveal, { flush: "post" });
onMounted(reveal);
async function openDrawer() {
  if (!mobile.value || open.value) return;
  open.value = true;
  await nextTick();
  if (!open.value) return;
  trigger.value?.focus();
  drawer.value?.showModal();
  reveal();
}
function closeDrawer() {
  drawer.value?.close();
  open.value = false;
}
function followLink(event: MouseEvent) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (event.target instanceof Element && event.target.closest("a")) closeDrawer();
}
watch(mobile, (matches) => {
  if (!matches) closeDrawer();
});
watch(
  searchOpen,
  (searching) => {
    if (searching) closeDrawer();
  },
  { flush: "sync" },
);
</script>

<template>
  <div id="docs">
    <header class="docs-bar">
      <div class="docs-wrap">
        <button
          ref="trigger"
          class="side-trigger"
          type="button"
          aria-label="Open documentation navigation"
          aria-haspopup="dialog"
          :aria-expanded="open"
          aria-controls="docs-drawer"
          @click="openDrawer"
        >
          <UIcon mode="svg" name="i-lucide-menu" />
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
        <AppSearchButton />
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
    <dialog
      id="docs-drawer"
      ref="drawer"
      aria-label="Documentation navigation"
      @cancel.prevent="closeDrawer"
      @click.self="closeDrawer"
    >
      <button type="button" class="side-close" autofocus @click="closeDrawer">
        <UIcon mode="svg" name="i-lucide-x" />Close navigation
      </button>
    </dialog>
    <div class="docs-wrap docs-layout">
      <Teleport to="#docs-drawer" :disabled="!open">
        <nav id="sidebar" ref="sidebar" aria-label="Documentation" @click="followLink">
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
      </Teleport>
      <slot />
    </div>
  </div>
</template>
