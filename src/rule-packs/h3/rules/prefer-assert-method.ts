import { parentOf, type Node, type NodeOf } from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import { nearestFunction } from "./_errors-helpers.js";
import { singleMethodCheck } from "./request-helpers.js";
import {
  createRule,
  h3ExportName,
  isFunctionNode,
  isH3HandlerFile,
  isHandlerFunction,
  isNitroRouteFile,
  isNitroServerFile,
  report,
  walkScriptLocal,
} from "./shared.js";

export const preferAssertMethod = createRule({
  meta: {
    id: "h3/request/prefer-assert-method",
    title: "Use assertMethod for single-method handlers",
    description:
      "Flags an if at the top of an H3 handler that compares the request method to one HTTP method and throws when it differs. Nitro route files are skipped: there the method belongs in the file name, such as items.post.ts.",
    why: 'assertMethod(event, "POST") throws H3\'s 405 error for any other method. A hand-written check has to choose the status and message itself, and handlers in the same app end up answering a wrong method with 400, 404, or 405.',
    recommendedReplacement:
      'Replace the check with assertMethod(event, "POST") as the first statement. Pass true as the third argument to also accept HEAD.',
    category: "request",
    severity: "info",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://h3.dev/utils/request#assertmethodevent-expected-allowhead",
    requires: { script: true },
  },
  create(ctx) {
    if (!isH3HandlerFile(ctx)) return;
    // Nitro route files express the accepted method in their filename instead.
    if (isNitroRouteFile(ctx)) return;
    const autoImports = isNitroServerFile(ctx);
    return {
      IfStatement(node) {
        if (!isUnconditionalGuard(node)) return;
        if (!autoImports && !isHandlerFunction(ctx, nearestFunction(node))) return;
        const check = singleMethodCheck(node.test, ctx.file.text, node);
        if (
          !check?.isNegative ||
          usesNonH3GetMethod(ctx, node.test) ||
          !rejectsRequest(node.consequent)
        )
          return;
        const method = check.method;
        report(
          ctx,
          node,
          "h3/request/prefer-assert-method",
          "info",
          "request",
          `This handler checks for ${method} manually.`,
          `Use assertMethod(event, "${method}") for single-method handlers.`,
        );
      },
    };
  },
});

function isUnconditionalGuard(node: NodeOf<"IfStatement">): boolean {
  let current: Node = node;
  for (let parent = parentOf(current); parent; parent = parentOf(current)) {
    if (parent.type === "BlockStatement" || parent.type === "Program") {
      for (const statement of parent.body) {
        if (statement === current) break;
        if (
          ![
            "ExpressionStatement",
            "VariableDeclaration",
            "FunctionDeclaration",
            "ImportDeclaration",
            "EmptyStatement",
          ].includes(statement.type)
        )
          return false;
      }
      if (parent.type === "Program") return true;
      current = parent;
      continue;
    }
    return isFunctionNode(parent) && parent.body === current;
  }
  return false;
}

function usesNonH3GetMethod(ctx: RuleContext, node: Node): boolean {
  let found = false;
  // `walkScriptLocal` is untyped; it only visits objects with a string `type`.
  walkScriptLocal(node, (child: Node) => {
    if (child.type !== "CallExpression") return;
    const { callee } = child;
    const name =
      callee.type === "Identifier"
        ? callee.name
        : callee.type === "MemberExpression" &&
            (callee.property.type === "Identifier" || callee.property.type === "PrivateIdentifier")
          ? callee.property.name
          : undefined;
    if (name === "getMethod") found ||= h3ExportName(ctx, callee) !== "getMethod";
  });
  return found;
}

function rejectsRequest(node: Node): boolean {
  if (node.type === "ThrowStatement") return true;
  if (node.type !== "BlockStatement") return false;
  for (const statement of node.body) {
    if (rejectsRequest(statement)) return true;
    if (
      ![
        "ExpressionStatement",
        "VariableDeclaration",
        "FunctionDeclaration",
        "EmptyStatement",
      ].includes(statement.type)
    )
      return false;
  }
  return false;
}
