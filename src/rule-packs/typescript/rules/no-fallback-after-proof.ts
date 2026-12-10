import { createRule } from "../../../core/index.js";
import { isTypeScriptSource, report } from "./shared.js";
import { createLocalEvidence, expression, type LocalEvidence } from "./local-evidence.js";
import { parentOf, walk, type Node, type NodeOf } from "../../../core/ast.js";

const ruleId = "typescript/evidence/no-fallback-after-proof";

const alwaysArrayFields: ReadonlyMap<string, readonly string[]> = new Map([
  ["ArrayExpression", ["elements"]],
  ["ArrayPattern", ["elements"]],
  ["ArrowFunctionExpression", ["params"]],
  ["BlockStatement", ["body"]],
  ["CallExpression", ["arguments"]],
  ["ClassBody", ["body"]],
  ["ExportNamedDeclaration", ["specifiers"]],
  ["FunctionDeclaration", ["params"]],
  ["FunctionExpression", ["params"]],
  ["ImportDeclaration", ["specifiers"]],
  ["NewExpression", ["arguments"]],
  ["ObjectExpression", ["properties"]],
  ["ObjectPattern", ["properties"]],
  ["Program", ["body"]],
  ["SequenceExpression", ["expressions"]],
  ["SwitchStatement", ["cases"]],
  ["SwitchCase", ["consequent"]],
  ["TemplateLiteral", ["quasis", "expressions"]],
  ["VariableDeclaration", ["declarations"]],
]);

const childLists = new Set([...alwaysArrayFields.values()].flat());
const childNodes = new Set(["body", "expression", "id", "init"]);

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

function fromEagerParser(evidence: LocalEvidence, input: Node): boolean {
  const member = expression(input);
  if (member.type !== "MemberExpression") return false;
  const object = expression(member.object);
  const key = memberKey(member);
  if (key === "program" && object.type === "CallExpression" && object.arguments.length === 2) {
    if (object.arguments.some((arg) => arg.type === "SpreadElement")) return false;
    const callee = evidence.binding(object.callee);
    const specifier = callee && evidence.parent(callee.node);
    const declaration = specifier && evidence.parent(specifier);
    return (
      specifier?.type === "ImportSpecifier" &&
      specifier.imported.type === "Identifier" &&
      specifier.imported.name === "parseSync" &&
      declaration?.type === "ImportDeclaration" &&
      declaration.source.value === "oxc-parser"
    );
  }
  if (key && childNodes.has(key)) return fromEagerParser(evidence, object);
  if (
    member.computed &&
    member.property.type === "Literal" &&
    typeof member.property.value === "number" &&
    Number.isSafeInteger(member.property.value) &&
    member.property.value >= 0 &&
    object.type === "MemberExpression"
  ) {
    const list = memberKey(object);
    return list !== undefined && childLists.has(list) && fromEagerParser(evidence, object.object);
  }
  return false;
}

function isTagRead(evidence: LocalEvidence, reference: Node): boolean {
  let member = evidence.parent(reference);
  while (member && expression(member) === reference) member = evidence.parent(member);
  if (member?.type !== "MemberExpression" || memberKey(member) !== "type") return false;
  if (expression(member.object) !== reference) return false;
  let parent = evidence.parent(member);
  while (parent && expression(parent) === member) parent = evidence.parent(parent);
  if (parent?.type === "SwitchStatement") return expression(parent.discriminant) === member;
  if (parent?.type !== "BinaryExpression" || !["===", "!==", "==", "!="].includes(parent.operator))
    return false;
  const other = expression(expression(parent.left) === member ? parent.right : parent.left);
  return other.type === "Literal" && typeof other.value === "string";
}

function hasDirectEval(program: Node): boolean {
  let found = false;
  walk(program, (node) => {
    if (found) return false;
    if (node.type !== "CallExpression" || node.optional) return;
    const callee = expression(node.callee);
    if (callee.type === "Identifier" && callee.name === "eval") found = true;
  });
  return found;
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
    if (
      parent.type === "FunctionDeclaration" ||
      parent.type === "FunctionExpression" ||
      parent.type === "ArrowFunctionExpression" ||
      parent.type === "ClassBody"
    )
      break;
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
    title: "Do not add a fallback to an oxc AST field that is always an array",
    description:
      "Report `node.arguments ?? []`, `node.params || []` and `node.body?.length` when a tag check proves the field is populated on a fresh oxc AST node.",
    why: "The eager oxc parser gives `CallExpression.arguments` an array even for `f()`. The rule traces a local `const` directly to a two-argument `parseSync` call imported from `oxc-parser`, through `program` and known AST child paths. It requires a dominating tag check in the same execution context, such as an `if`, early exit, short-circuit expression, conditional or `switch`. A TypeScript annotation or a matching tag alone is not parser evidence. The rule skips nodes with unknown parser options or other uses that could expose or change the node.",
    recommendedReplacement:
      "Read the field directly, as in `node.arguments`. When the node may come from a source that omits the field, validate it where it enters and say so there.",
    examples: [
      {
        title: "Trust the field after the node type check",
        language: "ts",
        invalid:
          'import { parseSync } from "oxc-parser"\n\nconst first = parseSync("input.js", source).program.body[0]\nif (first.type === "FunctionDeclaration") report((first.params ?? []).length)',
        valid:
          'import { parseSync } from "oxc-parser"\n\nconst first = parseSync("input.js", source).program.body[0]\nif (first.type === "FunctionDeclaration") report(first.params.length)',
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
    let evidence: LocalEvidence | undefined;

    function proven(evidence: LocalEvidence, subjectNode: Node, field: string, use: Node) {
      const reference = expression(subjectNode);
      const subject = evidence.binding(subjectNode);
      if (
        subject?.kind !== "const" ||
        subject.written ||
        !subject.init ||
        evidence.parent(subject.node)?.type !== "VariableDeclarator" ||
        !fromEagerParser(evidence, subject.init)
      )
        return undefined;
      const declaration = evidence.parent(subject.node);
      const statement = declaration && evidence.parent(declaration);
      if (
        !statement ||
        evidence.parent(statement)?.type === "ExportNamedDeclaration" ||
        evidence.memberWritten(subjectNode) ||
        evidence
          .references(subject.node)
          .some((ref) => ref !== reference && !isTagRead(evidence, ref))
      )
        return undefined;
      return constraintsAt(evidence, use, subject).find(
        ({ types }) =>
          types.size > 0 &&
          [...types].every((type) => alwaysArrayFields.get(type)?.includes(field)),
      );
    }

    function check(use: Node, fallback: Node, kind: string) {
      const member = expression(fallback);
      if (!evidence || member.type !== "MemberExpression") return;
      const field = memberKey(member);
      const constraint = field && proven(evidence, member.object, field, use);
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
        if (
          !node.body.some(
            (statement) =>
              statement.type === "ImportDeclaration" && statement.source.value === "oxc-parser",
          )
        )
          return;
        evidence = hasDirectEval(node) ? undefined : createLocalEvidence(node);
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
