import { createRule, report } from "./shared.js";
import { uncleanedWatcherResources } from "./resource-cleanup-evidence/index.js";

export const requireWatcherCleanup = createRule({
  meta: {
    id: "vue/watch/require-side-effect-cleanup",
    title: "Clean up watcher side effects",
    examples: [
      {
        title: "Clear the timer when the source changes",
        language: "vue",
        filename: "app/components/Search.vue",
        invalid:
          "<script setup lang=\"ts\">\nconst query = ref('')\nconst refresh = (value: string) => console.log(value)\n\nwatch(query, (value) => {\n  const timer = setInterval(() => refresh(value), 1000)\n})\n</script>",
        valid:
          "<script setup lang=\"ts\">\nconst query = ref('')\nconst refresh = (value: string) => console.log(value)\n\nwatch(query, (value) => {\n  const timer = setInterval(() => refresh(value), 1000)\n  onWatcherCleanup(() => clearInterval(timer))\n})\n</script>",
      },
    ],
    category: "watchers",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vuejs.org/guide/essentials/watchers.html#side-effect-cleanup",
    cacheScope: "none",
    requires: { script: true, vue: true, crossFile: true },
  },
  async create(ctx) {
    const resources = await uncleanedWatcherResources(ctx);
    if (!resources.length) return;
    return {
      Program() {
        for (const resource of resources) {
          const verb = resource.apiName.startsWith("new ") ? "creates" : "calls";
          report(
            ctx,
            resource,
            "vue/watch/require-side-effect-cleanup",
            "warn",
            "watchers",
            `This watcher ${verb} ${resource.apiName} on every run without registering cleanup.`,
            "Register cleanup for this resource with onWatcherCleanup() or the watcher onCleanup argument.",
          );
        }
      },
    };
  },
});
