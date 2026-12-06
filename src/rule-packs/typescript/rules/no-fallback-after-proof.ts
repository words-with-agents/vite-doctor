import { createRule } from "../../../core/index.js";
import { isTypeScriptSource, report } from "./shared.js";
import { createLocalEvidence, expression, type LocalEvidence } from "./local-evidence.js";
import { parentOf, type Node, type NodeOf } from "../../../core/ast.js";

const ruleId = "typescript/evidence/no-fallback-after-proof";

// Fields every ESTree parser fills in with an array, whatever the node holds: oxc, Babel, acorn and
// typescript-estree all emit `arguments: []` for `f()`. The rule's test parses each entry.
const alwaysArrayFields: Readonly<Record<string, readonly string[]>> = {
  ArrayExpression: ["elements"],
  ArrayPattern: ["elements"],
  ArrowFunctionExpression: ["params"],
  BlockStatement: ["body"],
  CallExpression: ["arguments"],
  ClassBody: ["body"],
  ExportNamedDeclaration: ["specifiers"],
  FunctionDeclaration: ["params"],
  FunctionExpression: ["params"],
  ImportDeclaration: ["specifiers"],
  NewExpression: ["arguments"],
  ObjectExpression: ["properties"],
  ObjectPattern: ["properties"],
  Program: ["body"],
  SequenceExpression: ["expressions"],
  SwitchStatement: ["cases"],
  SwitchCase: ["consequent"],
  TemplateLiteral: ["quasis", "expressions"],
  VariableDeclaration: ["declarations"],
};

type Subject = NonNullable<ReturnType<LocalEvidence["binding"]>>;
type Constraint = { types: ReadonlySet<string>; test: Node };

function intersect(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  return new Set([...left].filter((type) => right.has(type)));
}

function memberKey(node: NodeOf<"MemberExpression">): string | undefined {
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.computed && node.property.type === "Literal" && typeof node.property.value === "string")
    return node.property.value;
  return undefined;
}

function exits(statement: Node | null | undefined): boolean {
  if (!statement) return false;
  if (statement.type === "BlockStatement") return exits(statement.body.at(-1));
  return (
    statement.type === "ReturnStatement" ||
    statement.type === "ThrowStatement" ||
    statement.type === "ContinueStatement" ||
    statement.type === "BreakStatement"
  );
}

/** The node types `subject` has when `test` evaluates to `truth`, read from `subject.type` checks. */
function typesWhen(
  evidence: LocalEvidence,
  test: Node,
  subject: Subject,
  truth: boolean,
): ReadonlySet<string> | undefined {
  const node = expression(test);
  if (node.type === "UnaryExpression" && node.operator === "!")
    return typesWhen(evidence, node.argument, subject, !truth);
  if (node.type === "BinaryExpression") {
    const positive = node.operator === "===" || node.operator === "==";
    if (!positive && node.operator !== "!==" && node.operator !== "!=") return undefined;
    if (positive !== truth) return undefined;
    for (const [side, other] of [
      [node.left, node.right],
      [node.right, node.left],
    ] as const) {
      const member = expression(side);
      const value = expression(other);
      if (
        member.type === "MemberExpression" &&
        memberKey(member) === "type" &&
        evidence.binding(member.object) === subject &&
        value.type === "Literal" &&
        typeof value.value === "string"
      )
        return new Set([value.value]);
    }
    return undefined;
  }
  if (node.type !== "LogicalExpression" || node.operator === "??") return undefined;
  const left = typesWhen(evidence, node.left, subject, truth);
  const right = typesWhen(evidence, node.right, subject, truth);
  const both = node.operator === "&&" ? truth : !truth;
  if (both) return left && right ? intersect(left, right) : (left ?? right);
  return left && right ? new Set([...left, ...right]) : undefined;
}

function caseTypes(
  evidence: LocalEvidence,
  node: NodeOf<"SwitchStatement">,
  index: number,
  subject: Subject,
) {
  const discriminant = expression(node.discriminant);
  if (
    discriminant.type !== "MemberExpression" ||
    memberKey(discriminant) !== "type" ||
    evidence.binding(discriminant.object) !== subject
  )
    return undefined;
  const types = new Set<string>();
  for (let cursor = index; cursor >= 0; cursor--) {
    const entry = node.cases[cursor];
    const test = entry.test && expression(entry.test);
    if (test?.type !== "Literal" || typeof test.value !== "string") return undefined;
    types.add(test.value);
    if (cursor === 0) break;
    const previous = node.cases[cursor - 1];
    if (exits(previous.consequent.at(-1))) break;
    if (previous.consequent.length) return undefined;
  }
  return types;
}

function statementList(node: Node): readonly Node[] {
  if (node.type === "BlockStatement" || node.type === "Program" || node.type === "StaticBlock")
    return node.body;
  return node.type === "SwitchCase" ? node.consequent : [];
}

/** Every `subject.type` check that must hold wherever `use` runs, nearest first. */
function constraintsAt(evidence: LocalEvidence, use: Node, subject: Subject): Constraint[] {
  const found: Constraint[] = [];
  const add = (test: Node, truth: boolean) => {
    const types = typesWhen(evidence, test, subject, truth);
    if (types) found.push({ types, test });
  };
  let child = use;
  for (let parent = parentOf(child); parent; child = parent, parent = parentOf(parent)) {
    if (parent.type === "IfStatement" || parent.type === "ConditionalExpression") {
      if (child === parent.consequent) add(parent.test, true);
      else if (child === parent.alternate) add(parent.test, false);
    } else if (parent.type === "LogicalExpression" && child === parent.right) {
      if (parent.operator === "&&") add(parent.left, true);
      else if (parent.operator === "||") add(parent.left, false);
    }
    const statements = statementList(parent);
    const position = statements.indexOf(child);
    const statement = parentOf(parent);
    if (parent.type === "SwitchCase" && position >= 0 && statement?.type === "SwitchStatement") {
      const types = caseTypes(evidence, statement, statement.cases.indexOf(parent), subject);
      if (types) found.push({ types, test: statement.discriminant });
    }
    for (let index = position - 1; index >= 0; index--) {
      const earlier = statements[index];
      if (earlier.type === "IfStatement" && exits(earlier.consequent)) add(earlier.test, false);
    }
  }
  return found;
}

export const noFallbackAfterProof = createRule({
  meta: {
    id: ruleId,
    title: "Do not add a fallback after a check that proves the value exists",
    description:
      "Report `node.arguments ?? []`, `node.params || []` and `node.body?.length` on an ESTree node whose `type` an earlier check already pinned, because the parser always fills those fields in.",
    why: 'A `node.type === "CallExpression"` check tells the reader and the parser that `node.arguments` is an array: oxc, Babel, acorn and typescript-estree all emit `[]` for `f()`. A `?? []`, `|| []` or `?.` on that field after the check can never take its fallback, so it only suggests that the field can be missing and hides a wrong node type behind an empty array. The rule reads the proof from the syntax: an `if`, `&&`, `||`, conditional, early return, `continue` or `switch (node.type)` on an unwritten binding, and a short list of fields that every ESTree parser fills in with an array. A declared TypeScript type is not proof, so a guard on a hand-written node type, or on a binding that is reassigned or whose members are written, is not reported.',
    recommendedReplacement:
      "Read the field directly, as in `node.arguments`. When the node may come from a source that omits the field, validate it where it enters and say so there.",
    examples: [
      {
        title: "Trust the field after the node type check",
        language: "ts",
        invalid:
          'function firstArgument(node: Node) {\n  if (node.type !== "CallExpression") return undefined\n  return (node.arguments ?? [])[0]\n}',
        valid:
          'function firstArgument(node: Node) {\n  if (node.type !== "CallExpression") return undefined\n  return node.arguments[0]\n}',
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://github.com/estree/estree/blob/master/es5.md#callexpression",
    requires: { script: true },
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    let evidence: LocalEvidence;

    function proven(subjectNode: Node, field: string, use: Node): Constraint | undefined {
      const subject = evidence.binding(subjectNode);
      if (
        !subject ||
        subject.written ||
        subject.kind === "ambiguous" ||
        evidence.memberWritten(subjectNode)
      )
        return undefined;
      return constraintsAt(evidence, use, subject).find(
        ({ types }) =>
          types.size > 0 && [...types].every((type) => alwaysArrayFields[type]?.includes(field)),
      );
    }

    function check(use: Node, fallback: Node, kind: string) {
      const member = expression(fallback);
      if (member.type !== "MemberExpression") return;
      const field = memberKey(member);
      const constraint = field && proven(member.object, field, use);
      if (!field || !constraint) return;
      const subject = ctx.file.text.slice(member.object.start, member.object.end);
      const test = ctx.file.text
        .slice(constraint.test.start, constraint.test.end)
        .replace(/\s+/g, " ");
      report(
        ctx,
        use,
        ruleId,
        `\`${subject}.${field}\` is always an array after \`${test}\`, so the ${kind} never runs.`,
        `Read \`${subject}.${field}\` directly and delete the ${kind}.`,
      );
    }

    return {
      Program(node) {
        evidence = createLocalEvidence(node);
      },
      LogicalExpression(node) {
        if (node.operator === "??" || node.operator === "||")
          check(node, node.left, `\`${node.operator}\` fallback`);
      },
      MemberExpression(node) {
        if (node.optional) check(node, node.object, "optional chain");
      },
    };
  },
});
