import { createRule } from "../../../core/index.js";
import {
  constantCatchResult,
  operationLabel,
  throwingOperations,
} from "../../../core/internal/catch-outcomes.js";
import { report } from "./shared.js";

const ruleId = "typescript/strict/no-wide-constant-catch";

/** A try with more operations than this has too many ways to fail for one constant to describe. */
const maxOperations = 9;

export const noWideConstantCatch = createRule({
  meta: {
    id: ruleId,
    title: "Do not answer every failure of a wide try with one constant",
    description:
      "Report a `try` that runs more than nine calls, whose catch only returns a constant. Opt-in: no Preset turns it on.",
    why: "A catch that returns `false`, `null` or `[]` tells the caller the operation ended normally. When the `try` runs several calls, a missing file, a bug in a helper and a programming error all produce that same answer, and nobody can tell them apart afterwards. Reading and parsing one file in a single `try` stays under the limit of nine operations. Deferred operations and operations in an inner try with its own catch are not counted.",
    recommendedReplacement:
      "Narrow the try to the one call whose failure is expected, and let the rest throw. If a constant is the right answer for several calls, say why in a comment and keep the try as small as the failure you expect.",
    examples: [
      {
        title: "Catch only the failure you expect",
        language: "ts",
        invalid: `function load(path: string) {
  try {
    const file = readConfigFile(path)
    const config = parseConfig(file)
    applyDefaults(config)
    registerWatchers(config)
    const merged = mergeLayers(config, readLayers(path))
    emitChange(merged)
    checkVersion(merged)
    saveSnapshot(merged)
    return validate(merged)
  } catch {
    return undefined
  }
}`,
        valid: `function load(path: string) {
  let file: string
  try {
    file = readConfigFile(path)
  } catch {
    return undefined
  }
  const config = parseConfig(file)
  applyDefaults(config)
  registerWatchers(config)
  const merged = mergeLayers(config, readLayers(path))
  emitChange(merged)
  checkVersion(merged)
  saveSnapshot(merged)
  return validate(merged)
}`,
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
      TryStatement(node) {
        const { handler } = node;
        if (!handler) return;
        const result = constantCatchResult(ctx, handler);
        if (result === undefined) return;
        const operations = throwingOperations(node.block);
        if (operations.length <= maxOperations) return;
        const names = operations.slice(0, 3).map((operation) => operationLabel(ctx, operation));
        report(
          ctx,
          handler,
          ruleId,
          `This catch returns \`${result}\` for a failure of any of the ${operations.length} operations in its try, such as ${names.map((name) => `\`${name}\``).join(", ")}, so the caller cannot tell them apart.`,
          "Narrow the try to the call whose failure you expect, and let the others throw.",
        );
      },
    };
  },
});
