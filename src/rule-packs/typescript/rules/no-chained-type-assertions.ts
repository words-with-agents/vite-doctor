import { createRule } from "../../../core/index.js";
import { hasSafetyComment } from "./safety-comment.js";
import { isConstAssertion, isOutermostTypeAssertion, isTypeAssertion, report } from "./shared.js";
import { PARENS, unwrapExpression, type Node, type NodeOf } from "../../../core/ast.js";
import type { TSType } from "oxc-parser";
import { createLocalEvidence, expression, type LocalEvidence } from "./local-evidence.js";
import { createTypeAliasResolver } from "./type-aliases.js";

const ruleId = "typescript/evidence/no-chained-type-assertions";

export const noChainedTypeAssertions = createRule({
  meta: {
    id: "typescript/evidence/no-chained-type-assertions",
    title: "Do not chain type assertions",
    description:
      "Reject nested TypeScript assertions that manufacture type evidence, unless a SAFETY comment states the invariant.",
    why: "Each assertion asks the compiler to trust the author. Chaining assertions can erase the original type before claiming an unrelated result type, so neither the compiler nor a reviewer can verify the conversion.",
    recommendedReplacement:
      "Keep the original precise type, narrow it with a type guard, or parse untrusted input into the target type. When the chain is necessary, state the invariant in a SAFETY comment immediately before the statement.",
    examples: [
      {
        title: "Parse before narrowing",
        language: "ts",
        invalid: "const user = input as object as User",
        valid: "const user = UserSchema.parse(input)",
      },
      {
        title: "Document a necessary chain",
        language: "ts",
        invalid: "const driver = db as unknown as SqlDriver",
        valid:
          "// SAFETY: every supported Drizzle SQLite database has the run and all methods of SqlDriver.\nconst driver = db as unknown as SqlDriver",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "proven",
    fixable: "suggestion",
    docsUrl: "https://github.com/dmmulroy/anti-slop#no-chained-type-assertions",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    let program: Node;
    let evidence: LocalEvidence | undefined;
    let aliases: ReturnType<typeof createTypeAliasResolver> | undefined;
    const declared = (): Declared => ({
      ctx,
      evidence: (evidence ??= createLocalEvidence(program)),
      aliases: (aliases ??= createTypeAliasResolver(program, ctx)),
    });
    const visit = (node: NodeOf<"TSAsExpression" | "TSTypeAssertion">) => {
      if (!isOutermostTypeAssertion(node)) return;
      let current: Node | null | undefined = node;
      let count = 0;
      let hasNonConst = false;
      while (isTypeAssertion(current)) {
        count += 1;
        hasNonConst ||= !isConstAssertion(current);
        current = unwrapExpression(current.expression, PARENS);
      }
      if (
        count < 2 ||
        !hasNonConst ||
        claimsNothing(node.typeAnnotation) ||
        alreadyFits(declared(), node, current) ||
        hasSafetyComment(ctx, node)
      )
        return;
      report(
        ctx,
        node,
        ruleId,
        "This assertion chain skips the compiler's compatibility check, so nothing verifies that the value matches the final type.",
        "Keep the original type, narrow it with a guard, parse the value at its boundary, or state the invariant in a SAFETY comment before the statement.",
      );
    };
    return {
      Program(node) {
        program = node;
        evidence = undefined;
        aliases = undefined;
      },
      TSAsExpression: visit,
      TSTypeAssertion: visit,
    };
  },
});

// Any value is `unknown`, and any object is `object`, `{}` or an open record of `unknown`, so a chain
// that ends there asks the compiler to trust nothing the reader still has to check.
function claimsNothing(type: TSType): boolean {
  switch (type.type) {
    case "TSUnknownKeyword":
    case "TSObjectKeyword":
      return true;
    case "TSTypeLiteral": {
      const members = type.members;
      if (!members.length) return true;
      const [member] = members;
      return (
        members.length === 1 &&
        member.type === "TSIndexSignature" &&
        member.typeAnnotation.typeAnnotation.type === "TSUnknownKeyword"
      );
    }
    case "TSTypeReference": {
      const params = type.typeArguments?.params ?? [];
      if (params.length !== 2) return false;
      const [key, value] = params;
      return (
        type.typeName.type === "Identifier" &&
        type.typeName.name === "Record" &&
        value.type === "TSUnknownKeyword" &&
        (key.type === "TSStringKeyword" ||
          (key.type === "TSTypeReference" &&
            key.typeName.type === "Identifier" &&
            key.typeName.name === "PropertyKey"))
      );
    }
    default:
      return false;
  }
}

type Declared = {
  ctx: { file: { text: string } };
  evidence: LocalEvidence;
  aliases: ReturnType<typeof createTypeAliasResolver>;
};

const refFactories = new Set(["ref", "shallowRef", "useTemplateRef"]);

// The operand's declared type already fits the final type, so the compiler would accept a single
// assertion or none: the chain skips no check. A template or Vue ref's `.value` adds `null` until a
// truthiness guard on the same expression removes it.
function alreadyFits(
  declared: Declared,
  chain: NodeOf<"TSAsExpression" | "TSTypeAssertion">,
  operand: Node,
): boolean {
  const value = expression(operand);
  const target = chain.typeAnnotation;
  const annotation = declared.evidence.binding(value)?.annotation;
  if (annotation) return fits(declared, annotation, target);
  if (value.type !== "MemberExpression" || value.computed || value.property.name !== "value")
    return false;
  const init = expression(declared.evidence.binding(value.object)?.init);
  if (
    init?.type !== "CallExpression" ||
    init.callee.type !== "Identifier" ||
    !refFactories.has(init.callee.name) ||
    init.typeArguments?.params.length !== 1
  )
    return false;
  return (
    fits(declared, init.typeArguments.params[0], target) &&
    truthyWhere(declared, chain, textOf(declared, value))
  );
}

function fits(declared: Declared, type: TSType, target: TSType): boolean {
  return leaves(declared, type).every((leaf) => leafFits(declared, leaf, target));
}

function leaves(declared: Declared, type: TSType, depth = 0): TSType[] {
  if (depth > 16) return [type];
  if (type.type === "TSParenthesizedType") return leaves(declared, type.typeAnnotation, depth + 1);
  if (type.type === "TSUnionType")
    return type.types.flatMap((part) => leaves(declared, part, depth + 1));
  const target = declared.aliases.aliasTarget(type);
  return target ? leaves(declared, target, depth + 1) : [type];
}

function leafFits(declared: Declared, leaf: TSType, target: TSType): boolean {
  if (textOf(declared, leaf) === textOf(declared, target)) return true;
  const literal = leaf.type === "TSLiteralType" ? leaf.literal : undefined;
  switch (target.type) {
    case "TSStringKeyword":
      return (
        leaf.type === "TSStringKeyword" ||
        leaf.type === "TSTemplateLiteralType" ||
        (literal?.type === "Literal" && typeof literal.value === "string")
      );
    case "TSNumberKeyword":
      return (
        leaf.type === "TSNumberKeyword" ||
        (literal?.type === "Literal" && typeof literal.value === "number")
      );
    case "TSBooleanKeyword":
      return (
        leaf.type === "TSBooleanKeyword" ||
        (literal?.type === "Literal" && typeof literal.value === "boolean")
      );
    default:
      return false;
  }
}

// Whether the chain only runs once `subject` is truthy: it sits in the consequent of an `if`, a
// conditional or the right side of `&&` whose test, or one of its `&&` terms, is `subject`.
function truthyWhere(declared: Declared, chain: Node, subject: string): boolean {
  const tested = (test: Node): boolean => {
    const node = expression(test);
    if (node.type === "LogicalExpression" && node.operator === "&&")
      return tested(node.left) || tested(node.right);
    return textOf(declared, node) === subject;
  };
  for (let child = chain, parent = declared.evidence.parent(chain); parent;) {
    if (
      (parent.type === "IfStatement" && parent.consequent === child && tested(parent.test)) ||
      (parent.type === "ConditionalExpression" &&
        parent.consequent === child &&
        tested(parent.test)) ||
      (parent.type === "LogicalExpression" &&
        parent.operator === "&&" &&
        parent.right === child &&
        tested(parent.left))
    )
      return true;
    if (/Function/.test(parent.type)) return false;
    child = parent;
    parent = declared.evidence.parent(parent);
  }
  return false;
}

function textOf(declared: Declared, node: Node): string {
  return declared.ctx.file.text.slice(node.start, node.end).replace(/\s+/g, " ");
}
