import type { RuleContext } from "../../../../core/index.js";
import { createRule, isNuxtVueRuntimePath, report } from "./shared.js";
import { isNuxtAppRoot } from "./resource-cleanup-evidence/app-lifetime.js";
import { uncleanedLifecycleResources } from "./resource-cleanup-evidence/index.js";

const MESSAGES = {
  none: {
    why: "This Vue scope creates a long-lived browser resource without lifecycle cleanup.",
    fix: "Register cleanup for this resource with onUnmounted() or onScopeDispose().",
  },
  timing: {
    why: "Lifecycle cleanup is registered, but Doctor could not verify that this resource is acquired before teardown. If acquisition is delayed, cleanup could run first.",
    fix: "Verify that lifecycle cleanup covers this resource even if acquisition is delayed.",
  },
  unverified: {
    why: "Lifecycle cleanup may release this handle, but Doctor could not verify that it releases every acquisition or that it runs on every path.",
    fix: "Verify that teardown releases this resource on every path, and release the previous handle before acquiring a new one.",
  },
};

type Cleanup = keyof typeof MESSAGES;

function reportUncleaned(ctx: RuleContext, id: string, owns: (cleanup: Cleanup) => boolean) {
  const path = ctx.file.relativePath;
  if (ctx.project.framework === "nuxt" && !isNuxtAppRoot(path) && !isNuxtVueRuntimePath(path))
    return;
  return {
    Program() {
      for (const resource of uncleanedLifecycleResources(ctx)) {
        if (!owns(resource.cleanup)) continue;
        report(
          ctx,
          resource,
          id,
          "warn",
          "lifecycle",
          MESSAGES[resource.cleanup].why,
          MESSAGES[resource.cleanup].fix,
        );
      }
    },
  };
}

export const requireLifecycleCleanup = createRule({
  meta: {
    id: "vue/lifecycle/require-cleanup",
    title: "Clean up lifecycle resources",
    category: "lifecycle",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    return reportUncleaned(ctx, "vue/lifecycle/require-cleanup", (cleanup) => cleanup === "none");
  },
});

export const verifyLifecycleCleanup = createRule({
  meta: {
    id: "vue/lifecycle/verify-cleanup",
    title: "Verify lifecycle cleanup covers every acquisition",
    examples: [
      {
        title: "Release the handle on every teardown",
        language: "vue",
        filename: "app/components/Clock.vue",
        invalid:
          '<script setup lang="ts">\nconst timer = setInterval(tick, 1000)\nonScopeDispose(() => {\n  if (isActive()) clearInterval(timer)\n})\n</script>',
        valid:
          '<script setup lang="ts">\nconst timer = setInterval(tick, 1000)\nonScopeDispose(() => clearInterval(timer))\n</script>',
      },
    ],
    category: "lifecycle",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    return reportUncleaned(ctx, "vue/lifecycle/verify-cleanup", (cleanup) => cleanup !== "none");
  },
});
