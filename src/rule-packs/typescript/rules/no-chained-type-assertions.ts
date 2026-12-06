import { createRule, type RuleContext } from "../../../core/index.js";
import { isTransformedAppScript } from "../../../core/internal/auto-import-edges.js";
import { hasSafetyComment } from "./safety-comment.js";
import { isConstAssertion, isOutermostTypeAssertion, isTypeAssertion, report } from "./shared.js";
import {
  importedName,
  isFunctionNode,
  PARENS,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import type { TSType } from "oxc-parser";
import type { SFCDescriptor } from "@vue/compiler-sfc";
import {
  createLocalEvidence,
  expression,
  type Binding,
  type LocalEvidence,
} from "./local-evidence.js";
import { createTypeAliasResolver } from "./type-aliases.js";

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
    let aliases: ReturnType<typeof createTypeAliasResolver> | undefined;
    const localEvidence = () => (evidence ??= createLocalEvidence(program));
    const declared = (): Declared => ({
      ctx,
      evidence: localEvidence(),
      aliases: (aliases ??= createTypeAliasResolver(program, ctx)),
    });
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
        claimsNothing(node.typeAnnotation, current, localEvidence) ||
        alreadyFits(declared(), node, current)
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

type Declared = {
  ctx: RuleContext;
  evidence: LocalEvidence;
  aliases: ReturnType<typeof createTypeAliasResolver>;
};

function writesMayReachAssertion(evidence: LocalEvidence, binding: Binding, chain: Node): boolean {
  const writes = evidence.bindingWrites(binding);
  if (!writes.length) return false;
  const { owner } = binding;
  if (!isFunctionNode(owner) || owner.body?.type !== "BlockStatement") return true;
  const body = owner.body;

  function bodyStatement(node: Node): Node | undefined {
    for (let current: Node | undefined = node; current && current !== body;) {
      if (
        isFunctionNode(current) ||
        current.type === "ClassDeclaration" ||
        current.type === "ClassExpression"
      )
        return;
      const parent = evidence.parent(current);
      if (parent === body) return current;
      current = parent;
    }
  }

  const statement = bodyStatement(chain);
  if (!statement) return true;
  return writes.some((write) => {
    const writeStatement = bodyStatement(write);
    return !writeStatement || writeStatement.start <= statement.start;
  });
}

function alreadyFits(declared: Declared, chain: TypeAssertion, operand: Node): boolean {
  const value = expression(operand);
  const target = chain.typeAnnotation;
  const binding = declared.evidence.binding(value);
  if (
    binding?.annotation &&
    (binding.kind === "parameter" ||
      ((binding.kind === "const" || binding.kind === "let") && binding.init != null)) &&
    !(binding.node as { optional?: boolean }).optional &&
    !writesMayReachAssertion(declared.evidence, binding, chain)
  )
    return fits(declared, binding.annotation, target);
  const ref = valueBinding(declared.evidence, value);
  if (ref?.kind !== "const" || ref.annotation || declared.evidence.memberWritten(ref.node))
    return false;
  const init = expression(ref.init);
  if (
    init?.type !== "CallExpression" ||
    init.optional ||
    init.arguments.length !== 1 ||
    init.arguments[0].type === "SpreadElement" ||
    !isVueTemplateRef(declared, init.callee) ||
    init.typeArguments?.params.length !== 1
  )
    return false;
  return (
    fits(declared, init.typeArguments.params[0], target) &&
    truthyWhere(declared.evidence, chain, ref)
  );
}

function isVueTemplateRef({ ctx, evidence }: Declared, callee: Node): boolean {
  if (callee.type !== "Identifier") return false;
  const binding = evidence.binding(callee);
  if (!binding) {
    const nuxt = ctx.project.nuxt;
    const descriptor = (ctx.sfc ?? ctx.file.sfc)?.descriptor as SFCDescriptor | undefined;
    const setup = descriptor?.scriptSetup;
    if (
      !nuxt?.autoImportsAuthoritative ||
      !nuxt.autoImportEnabled ||
      !setup ||
      callee.start < setup.loc.start.offset ||
      callee.end > setup.loc.end.offset ||
      isTransformedAppScript(
        ctx.file.path,
        descriptor,
        nuxt.manifest?.autoImportTransform,
        ctx.file.text,
        nuxt.manifest?.autoImportCommentsDisable,
      ) !== true
    )
      return false;
    const entries = nuxt.runtimeAutoImportEntries;
    const resolved = entries
      ? entries.filter((entry) => (entry.as ?? entry.name) === callee.name)
      : [nuxt.autoImports.get(callee.name)];
    const entry = resolved.length === 1 ? resolved[0] : undefined;
    return entry?.name === "useTemplateRef" && entry.from === "vue" && !entry.type;
  }
  if (binding.kind !== "other") return false;
  const specifier = evidence.parent(binding.node);
  if (specifier?.type !== "ImportSpecifier" || specifier.importKind === "type") return false;
  const declaration = evidence.parent(specifier);
  return (
    declaration?.type === "ImportDeclaration" &&
    declaration.importKind !== "type" &&
    declaration.source.value === "vue" &&
    importedName(specifier) === "useTemplateRef"
  );
}

function fits(declared: Declared, type: TSType, target: TSType): boolean {
  let remaining = 256;
  function compare(source: TSType, destination: TSType): boolean {
    if (--remaining < 0) return false;
    if (source.type === "TSParenthesizedType") return compare(source.typeAnnotation, destination);
    if (destination.type === "TSParenthesizedType")
      return compare(source, destination.typeAnnotation);
    if (declared.aliases.sameSimpleReference(source, destination)) return true;
    if (source.type === "TSUnionType")
      return source.types.every((part) => compare(part, destination));
    const expanded = declared.aliases.aliasTarget(source);
    if (expanded) return compare(expanded, destination);
    return leafFits(source, destination);
  }
  return compare(type, target);
}

function leafFits(leaf: TSType, target: TSType): boolean {
  const literal = leaf.type === "TSLiteralType" ? leaf.literal : undefined;
  switch (target.type) {
    case "TSBigIntKeyword":
    case "TSSymbolKeyword":
    case "TSNullKeyword":
    case "TSUndefinedKeyword":
    case "TSVoidKeyword":
    case "TSNeverKeyword":
      return leaf.type === target.type;
    case "TSLiteralType":
      return (
        literal?.type === "Literal" &&
        target.literal.type === "Literal" &&
        literal.value === target.literal.value
      );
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

function valueBinding(evidence: LocalEvidence, input: Node): Binding | null {
  const value = expression(input);
  return value.type === "MemberExpression" &&
    !value.computed &&
    !value.optional &&
    value.property.name === "value"
    ? evidence.binding(value.object)
    : null;
}

function truthyWhere(evidence: LocalEvidence, chain: Node, subject: Binding): boolean {
  const tested = (test: Node): boolean => {
    let node = expression(test);
    while (node.type === "LogicalExpression" && node.operator === "&&")
      node = expression(node.right);
    return valueBinding(evidence, node) === subject;
  };
  for (let child = chain, parent = evidence.parent(chain); parent;) {
    switch (parent.type) {
      case "IfStatement":
      case "ConditionalExpression":
        return parent.consequent === child && tested(parent.test);
      case "LogicalExpression":
        if (parent.left === child) break;
        return parent.operator === "&&" && parent.right === child && tested(parent.left);
      case "BlockStatement":
        if (parent.body[0] !== child) return false;
        break;
      case "VariableDeclaration":
        if (parent.declarations[0] !== child) return false;
        break;
      case "VariableDeclarator":
        if (parent.init !== child) return false;
        break;
      case "CallExpression": {
        if (parent.arguments[0] !== child) return false;
        const callee = unwrapExpression(parent.callee, PARENS);
        if (
          callee.type !== "Identifier" &&
          !(
            callee.type === "MemberExpression" &&
            !callee.computed &&
            !callee.optional &&
            callee.object.type === "Identifier"
          )
        )
          return false;
        break;
      }
      case "AwaitExpression":
      case "ExpressionStatement":
      case "ParenthesizedExpression":
      case "ReturnStatement":
        break;
      default:
        return false;
    }
    child = parent;
    parent = evidence.parent(parent);
  }
  return false;
}
