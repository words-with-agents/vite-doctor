import { createRule, isNuxtVueRuntimePath, report } from "./shared.js";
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
    why: "Lifecycle cleanup releases this handle, but Doctor could not verify that it releases every acquisition: one made after teardown, or one a restart replaces before releasing it, would leak.",
    fix: "Verify that teardown releases this resource on every path, and release the previous handle before acquiring a new one.",
  },
};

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
            MESSAGES[resource.cleanup].why,
            MESSAGES[resource.cleanup].fix,
          );
        }
      },
    };
  },
});
