import type { RuleContext } from "../../../../core/index.js";
import { createRule, report } from "./shared.js";
import { uncleanedWatcherResources } from "./resource-cleanup-evidence/index.js";

type Cleanup = "none" | "unverified";

const MESSAGES = {
  none: (apiName: string) => ({
    why: `This watcher ${apiName.startsWith("new ") ? "creates" : "calls"} ${apiName} on every run without registering cleanup.`,
    fix: "Register cleanup for this resource with onWatcherCleanup() or the watcher onCleanup argument.",
  }),
  unverified: (apiName: string) => ({
    why: `Teardown releases what ${apiName} acquires in this watcher, but Doctor could not verify that it releases every acquisition: one a rerun replaces before releasing it, or one made after teardown, would leak.`,
    fix: "Release the previous resource at the start of each run, or register cleanup with onWatcherCleanup() or the watcher onCleanup argument.",
  }),
};

async function reportUncleaned(ctx: RuleContext, id: string, owns: (cleanup: Cleanup) => boolean) {
  const resources = (await uncleanedWatcherResources(ctx)).filter(({ cleanup }) => owns(cleanup));
  if (!resources.length) return;
  return {
    Program() {
      for (const resource of resources) {
        const { why, fix } = MESSAGES[resource.cleanup](resource.apiName);
        report(ctx, resource, id, "warn", "watchers", why, fix);
      }
    },
  };
}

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
  create(ctx) {
    return reportUncleaned(
      ctx,
      "vue/watch/require-side-effect-cleanup",
      (cleanup) => cleanup === "none",
    );
  },
});

export const verifyWatcherCleanup = createRule({
  meta: {
    id: "vue/watch/verify-side-effect-cleanup",
    title: "Verify watcher cleanup covers every acquisition",
    examples: [
      {
        title: "Register cleanup for the run that acquires the resource",
        language: "vue",
        filename: "app/components/Clock.vue",
        invalid:
          '<script setup lang="ts">\nlet timer: number | undefined\n\nwatch(source, async () => {\n  clearInterval(timer)\n  await ready()\n  timer = setInterval(tick, 1000)\n})\n\nonUnmounted(() => clearInterval(timer))\n</script>',
        valid:
          '<script setup lang="ts">\nwatch(source, (_value, _old, onCleanup) => {\n  const timer = setInterval(tick, 1000)\n  onCleanup(() => clearInterval(timer))\n})\n</script>',
      },
    ],
    category: "watchers",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    cacheScope: "none",
    requires: { script: true, vue: true, crossFile: true },
  },
  create(ctx) {
    return reportUncleaned(
      ctx,
      "vue/watch/verify-side-effect-cleanup",
      (cleanup) => cleanup === "unverified",
    );
  },
});
