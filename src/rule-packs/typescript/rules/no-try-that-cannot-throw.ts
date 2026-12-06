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
    why: "A catch on a block that cannot throw never runs. It tells the next reader that something in the block can fail, and it hides the real failure if someone later adds a call there. Doctor reports it only when the syntax proves the block safe: literals, function values, `!`, `typeof`, `void`, `===`, logical operators and conditionals over them, and names that an earlier declaration in the same function initialized. A property read, a call, `==` or a template with a hole all count as able to throw.",
    recommendedReplacement:
      "Remove the try and the catch. If you expected a call in the block to fail, move that call into the try.",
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
    docsUrl: "https://vite-doctor.onmax.me/typescript#catches-that-hide-a-failure",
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
          "The try block holds no call, property read or coercion, so nothing in it can throw and this catch never runs.",
          "Remove the try and the catch, or move the call you expected to fail into the try.",
        );
      },
    };
  },
});
