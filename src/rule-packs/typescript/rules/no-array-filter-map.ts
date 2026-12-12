import { createRule } from "../../../core/index.js";
import { isTypeScriptSource, report } from "./shared.js";
import {
  arrayMethod,
  createLocalEvidence,
  expression,
  type LocalEvidence,
} from "./local-evidence.js";

const ruleId = "typescript/performance/no-array-filter-map";

export const noArrayFilterMap = createRule({
  meta: {
    id: "typescript/performance/no-array-filter-map",
    title: "Review adjacent eager array transformations",
    description:
      "Report `.filter().map()` and `.map().filter()` called back to back on a value the file proves is an array.",
    why: "Adjacent eager passes allocate an intermediate array. This optional policy reports only array literals, direct array annotations, immutable aliases, and supported array-preserving calls. Imported factories, property types, and generic aliases are not inferred. Iterator helpers are not guaranteed faster.",
    recommendedReplacement:
      "Do both steps in one pass with `flatMap`, `reduce`, or a `for...of` loop that pushes into a result array. Keep the callback order, and keep index or `thisArg` use correct. On small arrays the extra allocation does not matter; leave the code as it is and suppress the Diagnostic.",
    examples: [
      {
        title: "Filter and map in one pass",
        language: "ts",
        invalid:
          "const users: User[] = loadUsers()\nconst emails = users.filter((user) => user.active).map((user) => user.email)",
        valid:
          "const users: User[] = loadUsers()\nconst emails = users.flatMap((user) => (user.active ? [user.email] : []))",
      },
    ],
    category: "performance",
    severity: "info",
    confidence: "proven",
    fixable: "structural-review",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    let evidence: LocalEvidence;
    return {
      Program(node) {
        evidence = createLocalEvidence(node, { unwrapArrayAssertions: false });
      },
      CallExpression(node) {
        if (node.optional) return;
        const outer = arrayMethod(node.callee);
        if (!outer || !["map", "filter"].includes(outer.name)) return;
        const innerCall = expression(outer.object);
        if (innerCall.type !== "CallExpression" || innerCall.optional) return;
        const inner = arrayMethod(innerCall.callee);
        if (
          !inner ||
          inner.name !== (outer.name === "map" ? "filter" : "map") ||
          !evidence.isArray(inner.object)
        )
          return;
        report(
          ctx,
          node,
          ruleId,
          "These adjacent eager array passes allocate an intermediate array.",
          "Review a single transformation or supported iterator helpers. Preserve callback order, indexes, thisArg, and sparse-array behavior; measure performance before changing the pipeline.",
        );
      },
    };
  },
});
