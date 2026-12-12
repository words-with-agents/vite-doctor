<script setup lang="ts">
import { DocsCode } from "#components";
import { diagnostics } from "#build/rules-navigation-entries.mjs";
import { guides } from "../../utils/guides";

definePageMeta({ layout: "docs", header: false, footer: false });
const route = useRoute();
const { data: page } = await useAsyncData("guide:" + route.path, () =>
  queryCollection("docs").path(route.path).first(),
);
if (!page.value)
  throw createError({ statusCode: 404, statusMessage: "Page not found", fatal: true });

const index = guides.findIndex((g) => g.path === route.path);
const guide = guides[index];
const title = page.value.seo?.title || page.value.title;
const description = page.value.seo?.description || page.value.description;
useSeo({ title, description, type: "article" });
defineOgImage("Docs", {
  title: formatOgTitle(title),
  description: formatOgDescription(title, description),
});
const codes = diagnostics.filter((d) => d.pack === guide?.pack);
const highlights =
  guide?.pack === "nuxt"
    ? ["NUXT0026", "NUXT0050", "NUXT0085"]
    : guide?.pack === "vue"
      ? ["VUE0005", "VUE0006", "VUE0011"]
      : [];
const sample = highlights.length
  ? codes.filter((d) => highlights.includes(d.code))
  : codes.slice(0, 3);
const links = [...(page.value.body.toc?.links ?? [])];
if (guide) links.push({ id: "guide-diagnostics", text: "Diagnostics", depth: 2 });
const github = useAppConfig().github;
</script>

<template>
  <div v-if="page" class="docs-article">
    <main class="guide-main">
      <nav class="crumbs" aria-label="Breadcrumb">
        <NuxtLink to="/cli">Guides</NuxtLink><UIcon mode="svg" name="i-lucide-chevron-right" /><span
          >{{ guide?.label ?? page.title }}</span
        >
      </nav>
      <article>
        <h1>
          <UIcon v-if="guide" mode="svg" :name="guide.icon" />{{ guide?.label ?? page.title }}
        </h1>
        <p>{{ page.description }}</p>
        <DocsOutline v-if="links.length" :links="links" inline />
        <ContentRenderer class="guide-body" :components="{ pre: DocsCode }" :value="page" />
        <div class="guide-more">
          <NuxtLink v-for="link in page.links" :key="link.to" :to="link.to" :target="link.target">{{
            link.label
          }}</NuxtLink>
          <a
            v-if="github"
            :href="`${github.url}/edit/${github.branch}/${github.rootDir}/content/${page.stem}.${page.extension}`"
            target="_blank"
            rel="noopener"
            >Edit this page ↗</a
          >
        </div>
      </article>
      <section v-if="guide" id="related">
        <h2 id="guide-diagnostics">Diagnostics</h2>
        <div class="code-list">
          <NuxtLink v-for="entry in sample" :key="entry.code" :to="'/diagnostics/' + entry.code">
            <code>{{ entry.code }}</code><span>{{ entry.title }}</span
            ><UIcon mode="svg" name="i-lucide-chevron-right" />
          </NuxtLink>
        </div>
        <NuxtLink class="all-codes" :to="guide.directory"
          >Browse all {{ codes.length }} {{ guide.name }} diagnostics
          <UIcon mode="svg" name="i-lucide-arrow-right"
        /></NuxtLink>
      </section>
      <DocsPager
        v-if="guide"
        :previous="guides[index - 1]"
        :next="guides[index + 1] ?? { label: 'Diagnostics', path: '/diagnostics' }"
      />
    </main>
    <DocsOutline v-if="links.length" :links="links" />
  </div>
</template>
