import { createRule } from "../../../core/index.js";
import { hasCatchReason } from "./catch-outcomes.js";
import { report } from "./shared.js";

const ruleId = "typescript/strict/require-catch-reason";

export const requireCatchReason = createRule({
  meta: {
    id: ruleId,
    title: "Say why an empty catch is safe",
    description:
      "Report a catch with an empty block and no comment inside it or after it on its last line. Opt-in: no Preset turns it on.",
    why: "An empty catch discards the error. Without a reason, a reader cannot tell a failure that is safe to ignore, such as removing a file that is already gone, from one that was forgotten. A comment in the block or after its closing brace says which one it is.",
    recommendedReplacement:
      "Write one line that says why ignoring the error is safe, or handle the error.",
    examples: [
      {
        title: "Name why the error is ignored",
        language: "ts",
        invalid: "try {\n  removeSync(lockFile)\n} catch {}",
        valid:
          "try {\n  removeSync(lockFile)\n} catch {\n  // The lock is already gone when another process released it first.\n}",
      },
    ],
    category: "strict",
    severity: "warn",
    confidence: "proven",
    fixable: "structural-review",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#catches-that-hide-a-failure",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    return {
      CatchClause(node) {
        if (node.body.body.length || hasCatchReason(ctx, node)) return;
        report(
          ctx,
          node,
          ruleId,
          "This catch discards the error and says nothing about why that is safe.",
          "Add a comment that says why ignoring the error is safe, or handle the error.",
        );
      },
    };
  },
});
