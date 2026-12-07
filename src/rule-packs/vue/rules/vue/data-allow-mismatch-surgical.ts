import { createRule, report } from "./shared.js";

export const dataAllowMismatchSurgical = createRule({
  meta: {
    id: "vue/ssr/data-allow-mismatch-surgical",
    title: "Use data-allow-mismatch only surgically",
    examples: [
      {
        title: "Name the mismatch you allow",
        language: "vue",
        filename: "app/components/Clock.vue",
        invalid:
          "<template>\n  <section data-allow-mismatch>\n    <h2>Now</h2>\n    <time>{{ new Date().toLocaleTimeString() }}</time>\n  </section>\n</template>",
        valid:
          '<template>\n  <section>\n    <h2>Now</h2>\n    <!-- hydration mismatch reason: the server and the browser format the time differently -->\n    <time data-allow-mismatch="text">{{ new Date().toLocaleTimeString() }}</time>\n  </section>\n</template>',
      },
    ],
    category: "ssr",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://vuejs.org/guide/scaling-up/ssr.html#suppressing-hydration-mismatches",
    requires: { template: true, vue: true },
  },
  create(ctx) {
    return {
      template: {
        element(node) {
          if (!ctx.helpers.hasVueAttribute(node, "data-allow-mismatch")) return;
          const start = node.loc.start.offset;
          const end = node.loc.end.offset;
          const snippet = ctx.file.text.slice(Math.max(0, start - 120), end + 80);
          if (
            /doctor-allow-mismatch|allow-mismatch-reason|hydration mismatch reason/i.test(snippet)
          )
            return;
          report(
            ctx,
            node,
            "vue/ssr/data-allow-mismatch-surgical",
            "warn",
            "ssr",
            "data-allow-mismatch silences Vue's hydration mismatch warning for this element, and Doctor found no reason comment (`allow-mismatch-reason: ...`) next to it.",
            "Add a comment with `allow-mismatch-reason:` directly before the element, and keep the attribute on the smallest element whose content differs.",
          );
        },
      },
    };
  },
});
