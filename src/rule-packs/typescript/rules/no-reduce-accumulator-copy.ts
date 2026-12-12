import { createRule } from "../../../core/index.js";
import { isTypeScriptSource, report } from "./shared.js";
import {
  arrayMethod,
  createLocalEvidence,
  expression,
  type LocalEvidence,
} from "./local-evidence.js";
import { parentOf, type Node } from "../../../core/ast.js";

const ruleId = "typescript/performance/no-reduce-accumulator-copy";

export const noReduceAccumulatorCopy = createRule({
  meta: {
    id: "typescript/performance/no-reduce-accumulator-copy",
    title: "Avoid copying growing reducer accumulators",
    description: "Detect repeated accumulator copies in inline reduce and reduceRight callbacks.",
    why: "A reducer that returns `acc.concat(x)`, `acc.slice()`, `Array.from(acc)`, or `Object.assign({}, acc, x)` copies everything collected so far on each item, so n items cost about n^2/2 copies. Spread copies (`[...acc, x]`, `{ ...acc, k: v }`) and named callbacks are not reported. The rule relies on local array evidence and does not prove accumulator growth; bounded copies may be intentional.",
    recommendedReplacement:
      "Use a fresh, locally owned accumulator and update it in place after reviewing ownership. Do not mutate shared initial state.",
    examples: [
      {
        title: "Push into the accumulator",
        language: "ts",
        invalid:
          "const ids = orders.reduce((all, order) => all.concat(order.itemIds), [] as string[])",
        valid:
          "const ids = orders.reduce((all, order) => {\n  all.push(...order.itemIds)\n  return all\n}, [] as string[])",
      },
    ],
    category: "performance",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "structural-review",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    let evidence: LocalEvidence;
    function references(
      node: Node | null | undefined,
      accumulator: unknown,
      owner: Node,
      seen = new Set<unknown>(),
    ): boolean {
      const target = evidence.binding(expression(node));
      if (!node || !target || target.written || seen.has(target)) return false;
      if (target === accumulator) return true;
      if (target.kind !== "const" || target.owner !== owner || target.node.start >= node.start)
        return false;
      seen.add(target);
      return references(target.init, accumulator, owner, seen);
    }
    return {
      Program(node) {
        evidence = createLocalEvidence(node);
      },
      CallExpression(node) {
        if (node.optional) return;
        const method = arrayMethod(node.callee);
        if (!method) return;
        const callback = evidence.owner(node);
        if (callback?.type !== "ArrowFunctionExpression" && callback?.type !== "FunctionExpression")
          return;
        const reducer = parentOf(callback);
        if (
          reducer?.type !== "CallExpression" ||
          reducer.optional ||
          reducer.arguments.length !== 2 ||
          reducer.arguments[0] !== callback
        )
          return;
        const reducerMethod = arrayMethod(reducer.callee);
        if (!reducerMethod || !["reduce", "reduceRight"].includes(reducerMethod.name)) return;
        const firstParameter = callback.params.at(0);
        const parameter =
          firstParameter?.type === "AssignmentPattern" ? firstParameter.left : firstParameter;
        if (parameter?.type !== "Identifier") return;
        const accumulator = evidence.binding(parameter);
        const isAccumulator = (value: Node | null | undefined) =>
          references(value, accumulator, callback);
        const globalOwner = (name: string) =>
          method.object.type === "Identifier" &&
          method.object.name === name &&
          !evidence.binding(method.object);
        let copies = false;
        if (method.name === "assign" && globalOwner("Object"))
          copies =
            expression(node.arguments.at(0))?.type === "ObjectExpression" &&
            node.arguments.slice(1).some(isAccumulator);
        else if (method.name === "from" && globalOwner("Array"))
          copies = isAccumulator(node.arguments[0]);
        else if (
          ["concat", "slice", "toSpliced", "toSorted", "toReversed", "with"].includes(method.name)
        )
          copies = evidence.isArray(reducer.arguments[1]) && isAccumulator(method.object);
        if (copies)
          report(
            ctx,
            node,
            ruleId,
            "This reducer copies accumulated state on every iteration; growing copies can cause quadratic work.",
            "Update a fresh, locally owned accumulator in place after reviewing ownership. Preserve shared or externally owned initial state.",
          );
      },
    };
  },
});
