import {
  isFunctionNode,
  hasNode,
  parentOf,
  patternNames,
  unwrapExpression,
  walk,
  TYPE_PARENS_CHAIN,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { createRule } from "../../../core/index.js";
import { isTypeScriptSource, report } from "./shared.js";

const ruleId = "typescript/concurrency/no-awaited-guard-without-loop";

function guardedName(test: Node): string | undefined {
  const expression = unwrapExpression(test, TYPE_PARENS_CHAIN);
  if (expression.type === "Identifier") return expression.name;
  if (
    expression.type === "BinaryExpression" &&
    (expression.operator === "!==" || expression.operator === "!=") &&
    expression.left.type === "Identifier" &&
    ((expression.right.type === "Identifier" && expression.right.name === "undefined") ||
      (expression.right.type === "Literal" && expression.right.value === null))
  )
    return expression.left.name;
  return undefined;
}

function awaitedOnly(statement: Node, name: string): boolean {
  const single =
    statement.type === "BlockStatement" && statement.body.length === 1
      ? statement.body[0]
      : statement;
  if (single.type !== "ExpressionStatement") return false;
  const expression = unwrapExpression(single.expression, TYPE_PARENS_CHAIN);
  if (expression.type !== "AwaitExpression") return false;
  const argument = unwrapExpression(expression.argument, TYPE_PARENS_CHAIN);
  return argument.type === "Identifier" && argument.name === name;
}

function declaresLocally(root: Node, name: string): boolean {
  return hasNode(root, (node) => {
    if (isFunctionNode(node))
      return node.params.some((param) => patternNames(param).includes(name));
    return node.type === "VariableDeclarator" && patternNames(node.id).includes(name);
  });
}

function shadowed(node: Node, name: string): boolean {
  for (let scope = parentOf(node); scope; scope = parentOf(scope)) {
    if (scope.type === "Program") return false;
    if (isFunctionNode(scope) && declaresLocally(scope, name)) return true;
  }
  return false;
}

export const noAwaitedGuardWithoutLoop = createRule({
  meta: {
    id: ruleId,
    title: "Wait for a shared promise in a loop, not an if",
    description:
      "Report `if (pending) await pending` on a module-level `let` that other code reassigns, when more code follows the check.",
    why: "While one caller waits, another caller can set the module variable again, for example to start the next teardown. After a single `if (x) await x` the code continues as if nothing is pending, and it opens or reuses a resource while the newer work is still running. Doctor reports it only when the variable is a module-level `let` that the file assigns, the `if` has no else branch, and a later statement in the same block relies on the wait.",
    recommendedReplacement:
      "Change `if (x) await x` to `while (x) await x` so the variable is read again after every wait. Make sure the code that finishes the work clears `x` only when `x` still holds that same promise.",
    examples: [
      {
        title: "Re-check the pending promise after every wait",
        language: "ts",
        invalid: `let disposal: Promise<void> | undefined
export function dispose() {
  disposal = teardown().finally(() => { disposal = undefined })
  return disposal
}
export async function open() {
  if (disposal) await disposal
  return create()
}`,
        valid: `let disposal: Promise<void> | undefined
export function dispose() {
  disposal = teardown().finally(() => { disposal = undefined })
  return disposal
}
export async function open() {
  while (disposal) await disposal
  return create()
}`,
      },
    ],
    category: "concurrency",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "structural-review",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#concurrency-shapes",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    let candidates = new Map<string, NodeOf<"VariableDeclarator">>();
    let assigned = new Set<string>();
    return {
      Program(program) {
        candidates = new Map();
        assigned = new Set();
        for (const statement of program.body) {
          const declaration =
            statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
          if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "let") continue;
          for (const declarator of declaration.declarations)
            if (declarator.id.type === "Identifier") candidates.set(declarator.id.name, declarator);
        }
        if (!candidates.size) return;
        walk(program, (node) => {
          if (node.type === "AssignmentExpression" && node.left.type === "Identifier")
            assigned.add(node.left.name);
        });
      },
      IfStatement(node) {
        if (node.alternate || !candidates.size) return;
        const name = guardedName(node.test);
        if (!name || !assigned.has(name) || !awaitedOnly(node.consequent, name)) return;
        const block = parentOf(node);
        if (block?.type !== "BlockStatement" && block?.type !== "Program") return;
        if (!block.body.some((statement) => statement.start > node.end)) return;
        let owner = parentOf(node);
        while (owner && !isFunctionNode(owner)) owner = parentOf(owner);
        if (!owner || !owner.async || shadowed(node, name)) return;
        report(
          ctx,
          node,
          ruleId,
          `\`if (${name}) await ${name}\` waits once, but another caller can set \`${name}\` again during the wait, so the code below runs while newer work is still pending.`,
          `Use \`while (${name}) await ${name}\` so \`${name}\` is read again after every wait.`,
        );
      },
    };
  },
});
