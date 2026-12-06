import { createRule, isAfterAwaitInWatcherCallback, report } from "./shared.js";

export const noOnWatcherCleanupAfterAwait = createRule({
  meta: {
    id: "vue/watch/no-onwatchercleanup-after-await",
    title: "Call onWatcherCleanup synchronously",
    examples: [
      {
        title: "Register the cleanup before awaiting",
        language: "vue",
        filename: "app/components/Feed.vue",
        invalid:
          '<script setup lang="ts">\nconst id = ref(1)\n\nwatch(id, async (value) => {\n  const response = await fetch(`/api/items/${value}`)\n  onWatcherCleanup(() => response.body?.cancel())\n})\n</script>',
        valid:
          '<script setup lang="ts">\nconst id = ref(1)\n\nwatch(id, async (value) => {\n  const controller = new AbortController()\n  onWatcherCleanup(() => controller.abort())\n  await fetch(`/api/items/${value}`, { signal: controller.signal })\n})\n</script>',
      },
    ],
    category: "watchers",
    severity: "error",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vuejs.org/guide/essentials/watchers.html#side-effect-cleanup",
    requires: { script: true, vue: true },
    prefilter: { calls: ["onWatcherCleanup"] },
  },
  create(ctx) {
    return {
      CallExpression(node) {
        if (ctx.helpers.isCall(node, "onWatcherCleanup") && isAfterAwaitInWatcherCallback(node)) {
          report(
            ctx,
            node,
            "vue/watch/no-onwatchercleanup-after-await",
            "error",
            "watchers",
            "onWatcherCleanup() must be called synchronously before the first await in the watcher callback.",
            "Move onWatcherCleanup() before the first await in the watcher callback.",
          );
        }
      },
    };
  },
});
