<script setup lang="ts">
import { diagnostics } from "#build/rules-navigation-entries.mjs";
import { guides, matchDiagnostics } from "../../utils/guides";
import { severityBadgeColor } from "../../utils/rule-metadata";

const route = useRoute();
const guide = guides.find((item) => item.directory === route.path);
const pack = guide?.pack;
const title = guide ? guide.name + " diagnostics" : "Diagnostics";
const list = useDiagnosticList();
if (list.value.pack !== pack) list.value = { pack, filter: "" };
const entries = computed(() => matchDiagnostics(diagnostics, list.value.filter, pack));
const counts = Object.groupBy(diagnostics, (d) => d.pack);
const showPacks = computed(() => !guide && !list.value.filter.trim());

onMounted(() => {
  if (!list.value.selected) return;
  document.getElementById(list.value.selected)?.focus({ preventScroll: true });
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
            v-model="list.filter"
            type="search"
            aria-label="Filter diagnostics"
            :placeholder="guide ? 'Filter ' + title + '...' : 'Filter by code, rule or symptom...'"
        /></label>
      </div>
      <div class="found" role="status">
        {{ entries.length }} {{ entries.length === 1 ? "diagnostic" : "diagnostics"
        }}{{ showPacks ? " across " + guides.length + " packs" : "" }}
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
      <p v-if="!entries.length">No matches. Try a different code or symptom.</p>
    </article>
  </main>
</template>
