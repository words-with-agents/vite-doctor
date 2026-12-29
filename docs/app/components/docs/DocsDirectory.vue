<script setup lang="ts">
import { diagnostics } from "#build/rules-navigation-entries.mjs";
import { guides, guideForDirectory, matchDiagnostics } from "../../utils/guides";
import { severityBadgeColor } from "../../utils/rule-metadata";

const route = useRoute();
const guide = guideForDirectory(route.path);
const pack = guide?.pack;
const title = guide ? guide.name + " diagnostics" : "Diagnostics";
const list = useDiagnosticList();
const input = useTemplateRef<HTMLInputElement>("input");
if (list.value.pack !== pack) list.value = { pack, filter: "" };
const entries = computed(() => matchDiagnostics(diagnostics, list.value.filter, pack));
const counts = Object.groupBy(diagnostics, (d) => d.pack);
const showPacks = computed(() => !guide && !list.value.filter.trim());

function rememberFilter() {
  list.value.selected = undefined;
  history.replaceState({ ...history.state, diagnosticFilter: list.value.filter }, "");
}

function searchAll() {
  return navigateTo({ path: "/diagnostics", state: { diagnosticFilter: list.value.filter } });
}

onMounted(() => {
  if (!list.value.filter && history.state?.diagnosticFilter)
    list.value.filter = history.state.diagnosticFilter;
  if (list.value.selected)
    document.getElementById(list.value.selected)?.focus({ preventScroll: true });
  else if (list.value.filter) input.value?.focus();
});

useSeoMeta({
  title,
  description: "Find a Diagnostic Code, see what triggered it and learn how to fix it.",
});
</script>

<template>
  <main class="guide-main">
    <nav v-if="guide" class="crumbs" aria-label="Breadcrumb">
      <NuxtLink to="/diagnostics">All diagnostics</NuxtLink
      ><UIcon mode="svg" name="i-lucide-chevron-right" /><span>{{ guide.name }}</span>
    </nav>
    <article id="directory">
      <h1><UIcon mode="svg" :name="guide?.icon ?? 'i-lucide-activity'" />{{ title }}</h1>
      <div class="filters">
        <label
          ><UIcon mode="svg" name="i-lucide-search" /><input
            ref="input"
            v-model="list.filter"
            type="search"
            :aria-label="guide ? 'Filter ' + title : 'Filter diagnostics'"
            placeholder="Code, link, rule or symptom"
            @input="rememberFilter"
        /></label>
      </div>
      <div class="found">
        <span role="status">
          <template v-if="entries.length">
            {{ entries.length }} {{ entries.length === 1 ? "diagnostic" : "diagnostics"
            }}{{ showPacks ? " across " + guides.length + " packs" : "" }}
          </template>
          <template v-else>
            No matching {{ guide ? guide.name + " " : "" }}diagnostics.
            <template v-if="!guide">Try a code like NUXT0026 or fewer words.</template>
          </template>
        </span>
        <button v-if="guide && !entries.length" type="button" @click="searchAll">
          Search all packs
        </button>
      </div>
      <div v-if="showPacks" class="code-list">
        <NuxtLink v-for="item in guides" :key="item.pack" :to="item.directory" class="pack-row">
          <UIcon mode="svg" :name="item.icon" /><span>{{ item.name }}</span
          ><small>{{ counts[item.pack]?.length }}</small
          ><UIcon mode="svg" name="i-lucide-chevron-right" />
        </NuxtLink>
      </div>
      <div v-else class="code-list">
        <NuxtLink
          v-for="entry in entries"
          :id="entry.code"
          :key="entry.code"
          :to="'/diagnostics/' + entry.code"
          no-prefetch
          @click="list.selected = entry.code"
        >
          <code>{{ entry.code }}</code><span>{{ entry.title }}</span
          ><small :class="entry.severity">{{ severityBadgeColor(entry.severity) }}</small
          ><UIcon mode="svg" name="i-lucide-chevron-right" />
        </NuxtLink>
      </div>
    </article>
  </main>
</template>
