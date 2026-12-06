import { createRule } from "../../../core/index.js";
import { createLocalEvidence, type Binding, type LocalEvidence } from "./local-evidence.js";
import { hasSafetyComment } from "./safety-comment.js";
import { isConstAssertion, isOutermostTypeAssertion, isTypeAssertion, report } from "./shared.js";
import { PARENS, unwrapExpression, type Node, type NodeOf } from "../../../core/ast.js";

const ruleId = "typescript/evidence/no-chained-type-assertions";
type TypeAssertion = NodeOf<"TSAsExpression" | "TSTypeAssertion">;
type TypeAnnotation = TypeAssertion["typeAnnotation"];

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
    let program: NodeOf<"Program">;
    let evidence: LocalEvidence | undefined;
    const localEvidence = () => (evidence ??= createLocalEvidence(program));
    const visit = (node: TypeAssertion) => {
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
        hasSafetyComment(ctx, node) ||
        claimsNothing(node.typeAnnotation, current, localEvidence)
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
      },
      TSAsExpression: visit,
      TSTypeAssertion: visit,
    };
  },
});

function unwrapTypeParens(type: TypeAnnotation): TypeAnnotation {
  while (type.type === "TSParenthesizedType") type = type.typeAnnotation;
  return type;
}

type EvidenceKind = "object" | "non-nullish";

function claimsNothing(
  annotation: TypeAnnotation,
  operand: Node | null | undefined,
  localEvidence: () => LocalEvidence,
): boolean {
  const type = unwrapTypeParens(annotation);
  switch (type.type) {
    case "TSUnknownKeyword":
      return true;
    case "TSObjectKeyword":
      return provesOperand(operand, "object", localEvidence);
    case "TSTypeLiteral": {
      const members = type.members;
      if (!members.length) return provesOperand(operand, "non-nullish", localEvidence);
      const [member] = members;
      if (members.length !== 1 || member.type !== "TSIndexSignature") return false;
      const key = member.parameters.at(0)?.typeAnnotation.typeAnnotation;
      return (
        key != null &&
        unwrapTypeParens(key).type === "TSStringKeyword" &&
        unwrapTypeParens(member.typeAnnotation.typeAnnotation).type === "TSUnknownKeyword" &&
        provesOperand(operand, "object", localEvidence)
      );
    }
    case "TSTypeReference": {
      const params = type.typeArguments?.params ?? [];
      if (params.length !== 2) return false;
      const key = unwrapTypeParens(params[0]);
      return (
        type.typeName.type === "Identifier" &&
        type.typeName.name === "Record" &&
        unwrapTypeParens(params[1]).type === "TSUnknownKeyword" &&
        (key.type === "TSStringKeyword" ||
          (key.type === "TSTypeReference" &&
            key.typeName.type === "Identifier" &&
            key.typeName.name === "PropertyKey" &&
            key.typeArguments == null &&
            localEvidence().globalType(key, "PropertyKey"))) &&
        localEvidence().globalType(type, "Record") &&
        provesOperand(operand, "object", localEvidence)
      );
    }
    default:
      return false;
  }
}

function provesOperand(
  input: Node | null | undefined,
  kind: EvidenceKind,
  localEvidence: () => LocalEvidence,
  seen = new Set<Binding>(),
): boolean {
  const node = unwrapExpression(input, PARENS);
  switch (node?.type) {
    case "ObjectExpression":
    case "ArrayExpression":
    case "ArrowFunctionExpression":
    case "FunctionExpression":
    case "ClassExpression":
      return true;
    case "Literal":
      return "regex" in node || (kind === "non-nullish" && node.value !== null);
    case "TemplateLiteral":
      return kind === "non-nullish";
    case "TSSatisfiesExpression":
      return provesOperand(node.expression, kind, localEvidence, seen);
    case "Identifier": {
      const evidence = localEvidence();
      const binding = evidence.binding(node);
      if (
        !binding ||
        (binding.node as { optional?: boolean }).optional ||
        binding.written ||
        seen.has(binding) ||
        evidence.bindingWrites(binding).length
      )
        return false;
      if (
        binding.annotation &&
        (binding.kind === "parameter" || (binding.kind !== "var" && binding.init))
      )
        return provesType(binding.annotation, kind);
      if (binding.kind !== "const") return false;
      seen.add(binding);
      return provesOperand(binding.init, kind, localEvidence, seen);
    }
    default:
      return false;
  }
}

function provesType(annotation: TypeAnnotation, kind: EvidenceKind): boolean {
  const type = unwrapTypeParens(annotation);
  switch (type.type) {
    case "TSObjectKeyword":
    case "TSArrayType":
    case "TSTupleType":
    case "TSFunctionType":
    case "TSConstructorType":
      return true;
    case "TSUnionType":
      return type.types.every((part) => provesType(part, kind));
    case "TSLiteralType":
    case "TSTypeLiteral":
    case "TSStringKeyword":
    case "TSNumberKeyword":
    case "TSBooleanKeyword":
    case "TSBigIntKeyword":
    case "TSSymbolKeyword":
      return kind === "non-nullish";
    default:
      return false;
  }
}
