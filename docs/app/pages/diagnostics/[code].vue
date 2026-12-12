<script setup lang="ts">
import { DocsCode } from "#components";
import { diagnostics } from "#build/rules-navigation-entries.mjs";
import { guides, matchDiagnostics, type DiagnosticSummary } from "../../utils/guides";
import { severityBadgeColor } from "../../utils/rule-metadata";

definePageMeta({ layout: "docs", header: false, footer: false });
const route = useRoute();
const code = String(route.params.code);
const entry = diagnostics.find((item) => item.code === code);
const { data: diagnostic } = await useAsyncData("diagnostic-content-" + code, () =>
  queryCollection("diagnostics").where("code", "=", code).first(),
);
if (!diagnostic.value || !entry)
  throw createError({ statusCode: 404, statusMessage: "Diagnostic not found" });

const list = useDiagnosticList();
const guide = guides.find((item) => item.pack === entry.pack)!;
const fromList = !!list.value.selected && (!list.value.pack || list.value.pack === entry.pack);
const scope = fromList ? list.value.pack : entry.pack;
const entries = matchDiagnostics(diagnostics, fromList ? list.value.filter : "", scope);
const index = entries.indexOf(entry);
const origin = guides.find((item) => item.pack === scope);
const returnTo = { path: origin?.directory ?? "/diagnostics", hash: fromList ? "#" + code : "" };
if (fromList) list.value.selected = code;
function adjacent(item?: DiagnosticSummary) {
  if (item) return { path: "/diagnostics/" + item.code, label: item.code };
}
const links = [
  { id: "what-it-checks", text: "What it checks" },
  ...(diagnostic.value.body.toc?.links ?? []),
];
useSeoMeta({ title: diagnostic.value.title, description: diagnostic.value.description });
</script>

<template>
  <div v-if="diagnostic && entry" class="docs-article">
    <main class="guide-main">
      <nav class="crumbs" aria-label="Breadcrumb">
        <NuxtLink class="return-list" :to="returnTo">
          <UIcon mode="svg" name="i-lucide-arrow-left" />{{
            origin ? origin.name + " diagnostics" : "Search results"
          }}
        </NuxtLink>
        <UIcon mode="svg" name="i-lucide-chevron-right" /><span>{{ code }}</span>
      </nav>
      <article id="reference">
        <div class="ref-meta">
          <code>{{ code }}</code
          ><span :class="entry.severity">{{ severityBadgeColor(entry.severity) }}</span>
        </div>
        <h1>{{ entry.title }}</h1>
        <div class="rule-id">{{ entry.ruleId }}</div>
        <DocsOutline :links="links" inline />
        <h2 id="what-it-checks">What it checks</h2>
        <p>{{ diagnostic.description }}</p>
        <ContentRenderer class="guide-body" :components="{ pre: DocsCode }" :value="diagnostic" />
        <div class="guide-more">
          <NuxtLink :to="guide.path"
            >{{ guide.label }}{{ guide.pack === "core" ? "" : " guide" }}</NuxtLink
          >
          <NuxtLink v-if="diagnostic.rulePath" :to="diagnostic.rulePath">Rule page</NuxtLink>
          <a v-if="diagnostic.sourceUrl" :href="diagnostic.sourceUrl" target="_blank" rel="noopener"
            >Source ↗</a
          >
        </div>
      </article>
      <DocsPager :previous="adjacent(entries[index - 1])" :next="adjacent(entries[index + 1])" />
    </main>
    <DocsOutline :links="links" />
  </div>
</template>
