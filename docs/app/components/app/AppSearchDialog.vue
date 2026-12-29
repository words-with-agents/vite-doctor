<script setup lang="ts">
import { diagnostics, rules } from "#build/rules-navigation-entries.mjs";
import { guides, matchDiagnostics } from "../../utils/guides";

const emit = defineEmits<{ close: [] }>();
const list = useDiagnosticList();
const dialog = useTemplateRef<HTMLDialogElement>("dialog");
const input = useTemplateRef<HTMLInputElement>("input");
const query = ref("");
const active = ref(0);

const { data: sections } = useFetch("/api/guide-sections.json", { server: false });

const results = computed(() => {
  const q = query.value.toLowerCase().trim();
  const match = guides.find(
    (g) => q === g.name.toLowerCase() || q === g.name.toLowerCase() + " diagnostics",
  );
  const pages = [
    { label: "Diagnostics", path: "/diagnostics", icon: "i-lucide-activity" },
    ...guides,
  ];
  const links = pages.filter((g) => g.label.toLowerCase().includes(q));
  if (match)
    links.push({
      label: match.name + " diagnostics",
      path: match.directory,
      icon: "i-lucide-activity",
    });
  const found = links.map((g) => ({ path: g.path, label: g.label, icon: g.icon, code: "" }));
  if (!q) return found;
  for (const d of matchDiagnostics(diagnostics, match ? "" : q, match?.pack).slice(0, 12)) {
    found.push({ path: "/diagnostics/" + d.code, label: d.title, icon: "", code: d.code });
  }
  for (const rule of rules
    .filter((r) => (r.ruleId + " " + r.title).toLowerCase().includes(q))
    .slice(0, 5)) {
    found.push({ path: rule.path, label: rule.title, icon: "i-lucide-list-checks", code: "" });
  }
  for (const section of sections.value ?? []) {
    if (found.length >= 24) break;
    if (found.some((item) => item.path === section.id)) continue;
    if ((section.title + " " + section.content).toLowerCase().includes(q)) {
      found.push({
        path: section.id,
        label: [...section.titles, section.title].join(" / "),
        icon: "i-lucide-book-open",
        code: "",
      });
    }
  }
  return found;
});

function move(step: number) {
  const length = results.value.length;
  if (!length) return;
  active.value = (active.value + step + length) % length;
  document.getElementById("match-" + active.value)?.scrollIntoView({ block: "nearest" });
}

function choose() {
  const item = results.value[active.value];
  if (!item) return;
  leaveSearch(item.path);
  return navigateTo(item.path);
}

watch(query, () => {
  active.value = 0;
  dialog.value?.querySelector("#results")?.scrollTo(0, 0);
});
function leaveSearch(path: string) {
  if (path === location.pathname) {
    history.replaceState({ ...history.state, diagnosticFilter: "" }, "");
    list.value = { pack: list.value.pack, filter: "" };
  } else list.value = { filter: "" };
  emit("close");
}

onMounted(() => {
  dialog.value?.showModal();
  input.value?.focus();
});
onBeforeUnmount(() => dialog.value?.close());
</script>

<template>
  <dialog
    id="finder"
    ref="dialog"
    aria-label="Search documentation"
    @close="emit('close')"
    @click.self="emit('close')"
  >
    <div class="finder-top">
      <UIcon mode="svg" name="i-lucide-search" />
      <input
        ref="input"
        v-model="query"
        type="search"
        placeholder="Docs, codes or report links"
        aria-label="Search docs, codes or report links"
        role="combobox"
        aria-controls="results"
        :aria-expanded="results.length > 0"
        :aria-activedescendant="results.length ? 'match-' + active : undefined"
        autocomplete="off"
        @keydown.down.prevent="move(1)"
        @keydown.up.prevent="move(-1)"
        @keydown.enter.prevent="choose"
        @keydown.esc.prevent="dialog?.close()"
      />
      <button type="button" aria-label="Close search" @click="emit('close')">
        <UIcon mode="svg" name="i-lucide-x" />
      </button>
    </div>
    <div v-show="results.length" id="results" role="listbox" aria-label="Results">
      <NuxtLink
        v-for="(item, index) in results"
        :id="'match-' + index"
        :key="item.path"
        :to="item.path"
        role="option"
        :aria-selected="index === active"
        tabindex="-1"
        no-prefetch
        @pointermove="active = index"
        @click="leaveSearch(item.path)"
      >
        <code v-if="item.code" class="finder-code">{{ item.code }}</code>
        <UIcon v-else mode="svg" :name="item.icon" />
        <span class="finder-title">{{ item.label }}</span>
        <UIcon v-if="index === active" mode="svg" name="i-lucide-corner-down-left" />
      </NuxtLink>
    </div>
    <p role="status">
      <template v-if="!results.length"
        >No matches. Try a code like NUXT0026 or fewer words.</template
      >
    </p>
    <footer>
      <template v-if="results.length">
        <span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Open</span>
      </template>
      <span><kbd>Esc</kbd> Close</span>
    </footer>
  </dialog>
</template>
