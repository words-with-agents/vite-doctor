import { createRule } from "../../../core/index.js";
import { cannotThrow } from "./catch-outcomes.js";
import { createLocalEvidence, type LocalEvidence } from "./local-evidence.js";
import { report } from "./shared.js";

const ruleId = "typescript/evidence/no-try-that-cannot-throw";

export const noTryThatCannotThrow = createRule({
  meta: {
    id: ruleId,
    title: "Do not catch a failure that cannot happen",
    description:
      "Report a `try` with a catch whose block holds no call, property read, coercion or other operation that can throw.",
    why: "A catch on a block that cannot throw never runs. It tells the next reader that something in the block can fail, and it hides the real failure if someone later adds a call there. Doctor reports it only when the syntax proves operations safe and bindings initialized. A property read, a call, `==`, a template with a hole or an async generator return that might await a thenable can all throw.",
    recommendedReplacement:
      "If there is a finally block, remove only the catch. Otherwise, remove the try keyword and the catch, but keep the original block and its scope.",
    examples: [
      {
        title: "Drop the catch that never runs",
        language: "ts",
        invalid: `function enabled(flag: boolean) {
  try {
    return !flag
  } catch {
    return false
  }
}`,
        valid: `function enabled(flag: boolean) {
  return !flag
}`,
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "proven",
    fixable: "structural-review",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#catches-that-hide-a-failure",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    let evidence: LocalEvidence;
    return {
      Program(node) {
        evidence = createLocalEvidence(node);
      },
      TryStatement(node) {
        if (!node.handler || !cannotThrow(ctx, evidence, node.block)) return;
        report(
          ctx,
          node.handler,
          ruleId,
          "The try block has no operation that can throw, so this catch never runs.",
          node.finalizer
            ? "Remove only the catch; keep the try and finally blocks."
            : "Remove the try keyword and the catch, but keep the original block and its scope.",
        );
      },
    };
  },
});
