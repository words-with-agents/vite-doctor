import {
  TYPE_PARENS_CHAIN,
  isFunctionNode,
  memberName,
  unwrapExpression,
  walk,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../core/ast.js";
import type { RuleContext } from "../../core/index.js";
import { namedImportSource } from "../../core/internal/doctor-helpers/framework-calls.js";

export interface TestCase {
  call: NodeOf<"CallExpression">;
  /** The test function, or the identifier that names it when it is declared elsewhere. */
  body: Node | undefined;
}

const VITEST_SOURCE = /^(?:vitest|vite-plus\/test)$/;
// `skip`, `todo` and `fails` are absent on purpose: those tests do not have to assert.
const RUNNING_MODIFIERS = new Set([
  "concurrent",
  "sequential",
  "only",
  "each",
  "for",
  "skipIf",
  "runIf",
]);

/**
 * Every `test` and `it` that runs: `test(...)`, `it.concurrent(...)`, `test.each(table)(...)`,
 * `test.for\`...\`(...)`.
 */
export function findTestCases(ctx: RuleContext, program: NodeOf<"Program">): TestCase[] {
  const cases: TestCase[] = [];
  walk(program, (node) => {
    if (node.type !== "CallExpression" || !isRunningTestCallee(ctx, node.callee)) return;
    const body = node.arguments.find(
      (argument) => isFunctionNode(argument) || argument.type === "Identifier",
    );
    cases.push({ call: node, body });
  });
  return cases;
}

function isRunningTestCallee(ctx: RuleContext, callee: Node): boolean {
  let current = unwrapExpression(callee, TYPE_PARENS_CHAIN);
  for (;;) {
    // `test.each(table)` and test.each`...` are a call or a tagged template around the member.
    if (current.type === "CallExpression")
      current = unwrapExpression(current.callee, TYPE_PARENS_CHAIN);
    else if (current.type === "TaggedTemplateExpression")
      current = unwrapExpression(current.tag, TYPE_PARENS_CHAIN);
    else if (current.type === "MemberExpression") {
      const modifier = memberName(current);
      if (modifier === undefined || !RUNNING_MODIFIERS.has(modifier)) return false;
      current = unwrapExpression(current.object, TYPE_PARENS_CHAIN);
    } else break;
  }
  if (current.type !== "Identifier") return false;
  if (!ctx.helpers.hasLocalBinding(current))
    return current.name === "test" || current.name === "it";
  const source = namedImportSource(current, "test") ?? namedImportSource(current, "it");
  return source !== undefined && VITEST_SOURCE.test(source);
}

export interface ProgramIndex {
  /** Functions the file declares by name, to follow one level from a test. */
  functions: Map<string, FunctionNode>;
  /** Names bound by imports, mapped to the module they come from. */
  imports: Map<string, string>;
}

export function indexProgram(program: NodeOf<"Program">): ProgramIndex {
  const functions = new Map<string, FunctionNode>();
  const imports = new Map<string, string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    for (const specifier of statement.specifiers)
      imports.set(specifier.local.name, statement.source.value);
  }
  walk(program, (node) => {
    if (node.type === "FunctionDeclaration" && node.id) functions.set(node.id.name, node);
    else if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      isFunctionNode(node.init)
    )
      functions.set(node.id.name, node.init);
  });
  return { functions, imports };
}
