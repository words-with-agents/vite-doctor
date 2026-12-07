import type { NodeOf } from "../../../../core/ast.js";
import { createRule, report } from "./shared.js";
import { vueServerRenderEvidence } from "./ssr-evidence.js";

export const preferUseIdForStableIds = createRule({
  meta: {
    id: "vue/ssr/use-id-for-stable-ids",
    title: "Use useId for SSR-stable ids",
    examples: [
      {
        title: "Take the id from useId",
        language: "vue",
        framework: "vue",
        dependencies: { "@vue/server-renderer": "^3.5.0" },
        filename: "app/components/TextField.vue",
        invalid:
          '<script setup lang="ts">\nconst id = `field-${Math.random()}`\n</script>\n\n<template>\n  <label :for="id">Name</label>\n  <input :id="id">\n</template>',
        valid:
          '<script setup lang="ts">\nimport { useId } from "vue"\n\nconst id = useId()\n</script>\n\n<template>\n  <label :for="id">Name</label>\n  <input :id="id">\n</template>',
      },
    ],
    category: "ssr",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://vuejs.org/api/composition-api-helpers.html#useid",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    const evidence = vueServerRenderEvidence(ctx);
    if (!evidence) return;
    const visit = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      const name = ctx.helpers.getCalleeName(node);
      if (name !== "Math.random" && name !== "Date.now") return;
      const nearby = ctx.file.text.slice(Math.max(0, node.start - 80), node.end + 80);
      if (!/\bid\b|for=|aria-|htmlFor/i.test(nearby)) return;
      report(
        ctx,
        node,
        "vue/ssr/use-id-for-stable-ids",
        "warn",
        "ssr",
        `${name}() is used near an id, for, or aria- attribute. If this value becomes an element id, the server and client can generate different ids and cause a hydration mismatch. Doctor treats this file as server-rendered because ${evidence}.`,
        "Use useId() (Vue 3.5+) for ids that are rendered.",
      );
    };
    return { CallExpression: visit, NewExpression: visit };
  },
});
