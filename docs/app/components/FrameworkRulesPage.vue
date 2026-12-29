<script setup lang="ts">
import type { DocsPage } from "docus/app/types";
import { FRAMEWORK_META, frameworkGuidePath, type Framework } from "../utils/rule-metadata";

const props = defineProps<{
  framework: Framework;
}>();

const meta = computed(() => FRAMEWORK_META[props.framework]);
const installPath = computed(() => frameworkGuidePath(props.framework));

const descriptions: Record<Framework, string> = {
  h3: "Check how handlers validate requests and return responses.",
  typescript: "Review type boundaries, assertions and strict TypeScript checks.",
  package: "Check package metadata, exports and dependency boundaries.",
  "design-system": "Find inline styles and utility classes that bypass design tokens.",
  mcp: "Check tool definitions and annotations in MCP servers.",
  vitest: "Review mocks, assertions and tests that cannot fail.",
  pinia: "Check store definitions, reactivity and state access.",
  nuxt: "Browse the Nuxt-owned rule packs. Vue, Nitro, and Vite diagnostics have their own pages so each runtime stays easy to understand.",
  vue: "Browse Vue rules for reactivity, lifecycle, template, watcher, SSR, and security diagnostics.",
  vite: "Browse Vite rules for env exposure, define replacement, server-only imports, SSR, assets, workers, and plugin behavior.",
  nitro:
    "Browse Nitro rules for request validation, runtime config, internal fetches, redirects, and server-only execution.",
};

const runCommands: Record<Framework, string> = {
  h3: "pnpm vite-doctor . --extends auto,h3/strict",
  typescript: "pnpm vite-doctor . --extends auto,typescript/strict",
  package: "pnpm vite-doctor . --extends auto,package/recommended",
  "design-system": "pnpm vite-doctor . --extends auto,design-system/strict",
  mcp: "pnpm vite-doctor . --rules mcp",
  vitest: "pnpm vite-doctor . --extends auto,vitest/strict",
  pinia: "pnpm vite-doctor . --extends auto,pinia/strict",
  nuxt: "pnpm nuxt doctor --rules nuxt",
  vue: "pnpm vite-doctor . --framework vue --rules vue",
  vite: "pnpm vite-doctor . --framework vite --rules vite",
  nitro: "pnpm vite-doctor . --framework nitro --rules nitro",
};

const { data: rules } = await useAsyncData(
  () => `${props.framework}-rules-index`,
  // RuleExpandedContent loads a rule's body when it opens, so the list payload leaves bodies out.
  () =>
    queryCollection("rules")
      .where("framework", "=", props.framework)
      .select(
        "id",
        "path",
        "ruleId",
        "title",
        "description",
        "pack",
        "severity",
        "category",
        "fix",
        "framework",
        "diagnosticCodes",
      )
      .all(),
  { watch: [() => props.framework] },
);

// DocsAsideRight reads only the page's table of contents. The rest of a docs page does not apply here.
const tocPage = {
  body: {
    toc: {
      links: [
        { id: "run-this-pack", depth: 2, text: "Run this pack" },
        { id: "browse-rules", depth: 2, text: "Browse rules" },
      ],
    },
  },
} as DocsPage;

useSeoMeta({
  title: () => `${meta.value.label} rules`,
  description: () => `Browse ${meta.value.label} Doctor rules and installation guidance.`,
});
</script>

<template>
  <UPage class="rules-page">
    <UPageHeader
      :title="`${meta.label} rules`"
      :description="descriptions[framework]"
      :headline="`${meta.pack} rule pack`"
      :ui="{ wrapper: 'flex-row items-center flex-wrap justify-between' }"
    >
      <template #links>
        <UButton :to="installPath" color="neutral" variant="outline" icon="i-lucide-book-open">
          Installation
        </UButton>
      </template>
    </UPageHeader>

    <UPageBody>
      <section id="run-this-pack" class="mb-8">
        <h2 class="text-xl font-semibold tracking-tight text-highlighted">Run this pack</h2>
        <p class="mt-2 text-muted">
          Start with Installation, then use a focused rule-pack command while you fix diagnostics.
        </p>
        <pre
          class="mt-4 overflow-x-auto rounded-md border border-default bg-muted px-4 py-3 text-sm"
        ><code>{{ runCommands[framework] }}</code></pre>
      </section>

      <section id="browse-rules">
        <h2 class="mb-4 text-xl font-semibold tracking-tight text-highlighted">Browse rules</h2>
        <RuleExplorer
          :rules="rules ?? []"
          :title="`${meta.label} rules`"
          :description="descriptions[framework]"
          :current-framework="framework"
          :pack-label="meta.pack"
          framework-tabs-mode="none"
          :show-header="false"
        />
      </section>
    </UPageBody>

    <template #right>
      <DocsAsideRight :page="tocPage" />
    </template>
  </UPage>
</template>
