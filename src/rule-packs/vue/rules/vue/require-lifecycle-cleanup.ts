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
            resource.lateAcquisition
              ? "This resource can start after the component unmounts: it is created after an await, so the cleanup in onUnmounted() or onScopeDispose() may already have run."
              : "This Vue scope creates a long-lived browser resource without lifecycle cleanup.",
            resource.lateAcquisition
              ? "Create the resource before the await, or skip it when the component has already unmounted, for example with a flag set in onUnmounted()."
              : "Register cleanup for this resource with onUnmounted() or onScopeDispose().",
          );
        }
      },
    };
  },
});
