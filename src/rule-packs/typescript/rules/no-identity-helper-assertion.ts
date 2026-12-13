import { relative } from "pathe";
import type { SFCDescriptor } from "@vue/compiler-sfc";
import { createRule } from "../../../core/index.js";
import { walk, type NodeOf } from "../../../core/ast.js";
import {
  analyzeVueScriptBlocks,
  fileScriptScope,
  type ScopeVariable,
} from "../../../core/internal/script-scope.js";
import { identityHelperResolver, widenedTo, type ResolvedFunction } from "./identity-helpers.js";
import { createLocalEvidence, expression } from "./local-evidence.js";
import { isConstAssertion, isTypeScriptSource, report } from "./shared.js";

const ruleId = "typescript/evidence/no-identity-helper-assertion";

export const noIdentityHelperAssertion = createRule({
  meta: {
    id: ruleId,
    title: "Do not launder an assertion through an identity helper",
    description:
      "Report a type assertion on the result of a helper that returns its argument unchanged as `unknown` or `any`. Helpers declared in the same file are always checked. Helpers imported from another file are checked only when Doctor runs through the Vite plugin, which resolves the import; the standalone CLI skips them.",
    why: "A helper that returns its argument as `unknown` erases the argument's type, so any `as` on the result compiles. The call looks like a boundary check, but it validates nothing: the assertion is as unsupported as `value as unknown as T`, written so that no reviewer or rule sees the double cast.",
    recommendedReplacement:
      "Parse or narrow the value with a guard or schema, or give the value its real type so no assertion is needed.",
    examples: [
      {
        title: "Validate instead of widening",
        language: "ts",
        invalid:
          "const boundary = (value: unknown): unknown => value\nconst user = boundary(input) as User",
        valid: "const user = UserSchema.parse(input)",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "proven",
    fixable: "structural-review",
    docsUrl:
      "https://vite-doctor.wordswithagents.com/typescript#assertions-through-identity-helpers",
    requires: { script: true, crossFile: true },
    cacheScope: "none",
    aiGeneratedCodeRisk: "high",
  },
  async create(ctx) {
    const program = ctx.file.scriptAst;
    if (!program || !isTypeScriptSource(ctx)) return;
    const candidates: {
      assertion: NodeOf<"TSAsExpression" | "TSTypeAssertion">;
      callee: NodeOf<"Identifier">;
    }[] = [];
    walk(program, (node) => {
      if (node.type !== "TSAsExpression" && node.type !== "TSTypeAssertion") return;
      if (isConstAssertion(node)) return;
      const call = expression(node.expression);
      if (
        call.type !== "CallExpression" ||
        call.optional ||
        call.callee.type !== "Identifier" ||
        call.arguments.length !== 1 ||
        call.arguments[0].type === "SpreadElement"
      )
        return;
      candidates.push({ assertion: node, callee: call.callee });
    });
    if (!candidates.length) return;

    const descriptor = ctx.file.sfc?.descriptor as SFCDescriptor | undefined;
    const scope = descriptor
      ? analyzeVueScriptBlocks(descriptor, ctx.file.text)
      : fileScriptScope(ctx);
    const bindings = new Map(
      [...(scope?.references.values() ?? [])]
        .filter((reference) => reference.isValueReference)
        .map((reference) => [reference.identifier.range[0], reference.resolved]),
    );
    const evidence = createLocalEvidence(program);
    const resolveHelper = identityHelperResolver(ctx);
    const helpers = new Map<ScopeVariable, ResolvedFunction | undefined>();
    for (const { assertion, callee } of candidates) {
      if (evidence.broadType(assertion.typeAnnotation)) continue;
      const binding = bindings.get(callee.start);
      if (!binding) continue;
      if (!helpers.has(binding)) helpers.set(binding, await resolveHelper(binding));
      const helper = helpers.get(binding);
      const widened = helper && widenedTo(helper.node);
      if (!helper || !widened) continue;
      const where =
        helper.file === ctx.file.path
          ? "in this file"
          : `in ${relative(ctx.project.root, helper.file)}`;
      report(
        ctx,
        assertion,
        ruleId,
        `\`${callee.name}\` (declared ${where}) returns its argument unchanged as \`${widened}\`, so this assertion is not backed by any check.`,
        "Parse or narrow the value before asserting, or give it its real type. Do not widen it through a helper first.",
      );
    }
  },
});
