import { createRule, isNuxtVueRuntimePath, report } from "./shared.js";
import { uncleanedLifecycleResources } from "./resource-cleanup-evidence/index.js";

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
    if (ctx.project.framework === "nuxt" && !isNuxtVueRuntimePath(ctx.file.relativePath)) return;
    return {
      Program() {
        for (const resource of uncleanedLifecycleResources(ctx)) {
          report(
            ctx,
            resource,
            "vue/lifecycle/require-cleanup",
            "warn",
            "lifecycle",
            resource.cleanupDependsOnAcquisitionTiming
              ? "Lifecycle cleanup is registered, but Doctor could not verify that this resource is acquired before teardown. If acquisition is delayed, cleanup could run first."
              : "This Vue scope creates a long-lived browser resource without lifecycle cleanup.",
            resource.cleanupDependsOnAcquisitionTiming
              ? "Verify that lifecycle cleanup covers this resource even if acquisition is delayed."
              : "Register cleanup for this resource with onUnmounted() or onScopeDispose().",
          );
        }
      },
    };
  },
});
