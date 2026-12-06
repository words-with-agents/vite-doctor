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
        checkedAtRuntime(declared(), node, current) ||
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
    guardedBy(declared, chain, (test) => textOf(declared, test) === textOf(declared, value))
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

// Whether the chain only runs where `guard` holds: it sits in the consequent of an `if`, a conditional
// or the right side of `&&` whose test, or one of its `&&` terms, passes `guard`.
function guardedBy(declared: Declared, chain: Node, guard: (test: Node) => boolean): boolean {
  const tested = (test: Node): boolean => terms(test, ["&&"]).some(guard);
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

const membershipMethods = new Set(["includes", "has", "indexOf"]);

// The code checks the value at runtime before it trusts the claim, or never trusts it at all:
// - the chain only feeds a membership check such as `list.includes(x as unknown as Item)`;
// - an enclosing guard tests the operand's shape (`instanceof`, `in`, `Array.isArray`, `typeof`);
// - the chain initializes a `const` whose first use is such a test;
// - a validator returns the operand after testing at least two of its fields.
function checkedAtRuntime(
  declared: Declared,
  chain: NodeOf<"TSAsExpression" | "TSTypeAssertion">,
  operand: Node,
): boolean {
  const subject = textOf(declared, expression(operand));
  const { node: use, parent } = outerUse(declared, chain);
  if (
    parent?.type === "CallExpression" &&
    parent.arguments.includes(use as never) &&
    parent.callee.type === "MemberExpression" &&
    !parent.callee.computed &&
    membershipMethods.has(parent.callee.property.name)
  )
    return true;
  if (guardedBy(declared, chain, (test) => shapeTest(declared, test, subject))) return true;
  const declarator = valueOwner(declared, use, parent);
  // `typeof x === "symbol"` on a `string[] | symbol` claim tells the members apart without checking
  // the one the code goes on to use.
  if (declarator && chain.typeAnnotation.type !== "TSUnionType") {
    const references = declared.evidence.references(declarator.id);
    if (!references.length) return false;
    const first = references.reduce((left, right) => (right.start < left.start ? right : left));
    const name = declarator.id.type === "Identifier" ? declarator.id.name : "";
    const test = declared.evidence.parent(first);
    return (
      !!test &&
      (shapeTest(declared, test, name) ||
        shapeTest(declared, declared.evidence.parent(test) ?? test, name))
    );
  }
  return parent?.type === "ReturnStatement" && validatedBefore(declared, parent, subject);
}

// The node the chain's value reaches once parentheses are skipped, and that node's parent.
function outerUse(declared: Declared, chain: Node): { node: Node; parent: Node | undefined } {
  let node = chain;
  let parent = declared.evidence.parent(node);
  while (parent?.type === "ParenthesizedExpression") {
    node = parent;
    parent = declared.evidence.parent(node);
  }
  return { node, parent };
}

// The `const` declarator that holds the chain, directly or through a property read of it.
function valueOwner(declared: Declared, use: Node, parent: Node | undefined) {
  let node = use;
  while (
    (parent?.type === "MemberExpression" && parent.object === node && !parent.computed) ||
    parent?.type === "ChainExpression" ||
    parent?.type === "ParenthesizedExpression"
  ) {
    node = parent;
    parent = declared.evidence.parent(node);
  }
  if (parent?.type !== "VariableDeclarator" || parent.init !== node) return null;
  const declaration = declared.evidence.parent(parent);
  return declaration?.type === "VariableDeclaration" &&
    declaration.kind === "const" &&
    parent.id.type === "Identifier"
    ? parent
    : null;
}

function validatedBefore(declared: Declared, statement: Node, subject: string): boolean {
  const body = declared.evidence.parent(statement);
  if (body?.type !== "BlockStatement") return false;
  const checks = body.body
    .slice(0, body.body.indexOf(statement as never))
    .filter(
      (node) =>
        node.type === "IfStatement" &&
        terms(node.test, ["&&", "||"]).some((term) =>
          shapeTest(declared, term, subject, { fieldsOnly: true }),
        ),
    );
  return checks.length >= 2;
}

function terms(node: Node, operators: string[]): Node[] {
  const value = expression(node);
  if (value.type === "LogicalExpression" && operators.includes(value.operator))
    return [...terms(value.left, operators), ...terms(value.right, operators)];
  if (value.type === "UnaryExpression" && value.operator === "!" && operators.includes("||"))
    return terms(value.argument, operators);
  return [value];
}

// A runtime test of `subject`'s shape. `typeof subject === "object"` alone proves too little to count.
function shapeTest(
  declared: Declared,
  node: Node,
  subject: string,
  { fieldsOnly = false } = {},
): boolean {
  const text = (part: Node) => textOf(declared, expression(part));
  const isField = (part: Node) =>
    /^[.?]/.test(text(part).slice(subject.length)) && text(part).startsWith(subject);
  const value = expression(node);
  if (value.type === "BinaryExpression") {
    if (value.operator === "instanceof") return !fieldsOnly && text(value.left) === subject;
    if (value.operator === "in") return !fieldsOnly && text(value.right) === subject;
    const [kind, other] =
      value.left.type === "UnaryExpression" ? [value.left, value.right] : [value.right, value.left];
    if (
      !/^[!=]==?$/.test(value.operator) ||
      kind.type !== "UnaryExpression" ||
      kind.operator !== "typeof"
    )
      return false;
    if (isField(kind.argument)) return true;
    return (
      !fieldsOnly &&
      text(kind.argument) === subject &&
      other.type === "Literal" &&
      other.value !== "object" &&
      other.value !== "undefined"
    );
  }
  return (
    !fieldsOnly &&
    value.type === "CallExpression" &&
    text(value.callee) === "Array.isArray" &&
    value.arguments.length === 1 &&
    text(value.arguments[0]) === subject
  );
}

function textOf(declared: Declared, node: Node): string {
  return declared.ctx.file.text.slice(node.start, node.end).replace(/\s+/g, " ");
}
