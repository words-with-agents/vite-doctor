import { createRule, type RuleContext } from "../../../core/index.js";
import { isTransformedAppScript } from "../../../core/internal/auto-import-edges.js";
import { hasSafetyComment } from "./safety-comment.js";
import { isConstAssertion, isOutermostTypeAssertion, isTypeAssertion, report } from "./shared.js";
import {
  importedName,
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
  ctx: RuleContext;
  evidence: LocalEvidence;
  aliases: ReturnType<typeof createTypeAliasResolver>;
};

function alreadyFits(
  declared: Declared,
  chain: NodeOf<"TSAsExpression" | "TSTypeAssertion">,
  operand: Node,
): boolean {
  const value = expression(operand);
  const target = chain.typeAnnotation;
  const binding = declared.evidence.binding(value);
  if (
    binding?.annotation &&
    binding.kind !== "ambiguous" &&
    !(binding.node as { optional?: boolean }).optional
  )
    return fits(declared, binding.annotation, target);
  const ref = valueBinding(declared.evidence, value);
  if (ref?.kind !== "const" || ref.annotation) return false;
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
      case "CallExpression":
        if (parent.callee.type !== "Identifier" || parent.arguments[0] !== child) return false;
        break;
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
