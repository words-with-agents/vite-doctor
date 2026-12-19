import {
  calleeName,
  isFunctionNode,
  parentOf,
  unwrapExpression,
  TYPE_PARENS_CHAIN,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { createRule } from "../../../core/index.js";
import { isTypeScriptSource, report } from "./shared.js";

const ruleId = "typescript/concurrency/no-swallowed-cleanup";

const CLEANUP = /^(?:release|unlock|dispose)(?:[A-Z]\w*)?$/;

function isConstant(node: Node | null | undefined): boolean {
  if (!node) return true;
  const expression = unwrapExpression(node, TYPE_PARENS_CHAIN);
  switch (expression.type) {
    case "Literal":
      return true;
    case "Identifier":
      return expression.name === "undefined";
    case "UnaryExpression":
      return expression.operator === "void";
    case "ObjectExpression":
      return expression.properties.length === 0;
    case "ArrayExpression":
      return expression.elements.length === 0;
    default:
      return false;
  }
}

function swallowsFailure(handler: Node): boolean {
  if (handler.type !== "ArrowFunctionExpression" && handler.type !== "FunctionExpression")
    return false;
  const body = handler.body;
  if (!body) return false;
  if (body.type !== "BlockStatement") return isConstant(body);
  if (body.body.length === 0) return true;
  const only = body.body.length === 1 ? body.body[0] : undefined;
  return only?.type === "ReturnStatement" && isConstant(only.argument);
}

function insideCatchClause(node: Node): boolean {
  for (
    let current = parentOf(node);
    current && !isFunctionNode(current);
    current = parentOf(current)
  )
    if (current.type === "CatchClause") return true;
  return false;
}

function cleanupCall(node: Node): NodeOf<"CallExpression"> | undefined {
  const expression = unwrapExpression(node, TYPE_PARENS_CHAIN);
  const call =
    expression.type === "AwaitExpression"
      ? unwrapExpression(expression.argument, TYPE_PARENS_CHAIN)
      : expression;
  if (call.type !== "CallExpression") return undefined;
  const name = calleeName(call);
  return name && CLEANUP.test(name) ? call : undefined;
}

export const noSwallowedCleanup = createRule({
  meta: {
    id: ruleId,
    title: "Do not swallow a failed release, unlock or dispose",
    description:
      "Report `release(...)`, `unlock(...)` and `dispose(...)` calls, including names such as `releaseLock`, whose rejection is replaced by a constant in `.catch(() => undefined)` or an empty catch, outside a catch clause.",
    why: "When the cleanup call fails, the lock, lease or handle stays held and nothing says so. The next caller waits for it until it times out, or the resource leaks for the life of the process. Doctor reports the call only when the failure handler ignores the error and returns nothing or a constant, and skips calls inside a `catch` clause, where the cleanup must not hide the first error. It leaves `close` alone, because closing a stream, socket or controller often fails when it is already closed.",
    recommendedReplacement:
      "Let the failure reach the caller, or handle it where the resource is owned: log it with the lock name and owner, retry the release, or record that the lease must expire. If a failed close is truly harmless, say why in the handler and suppress the Diagnostic.",
    examples: [
      {
        title: "Keep a failed release visible",
        language: "ts",
        invalid: `async function refresh(name: string, owner: string) {
  try {
    await work()
  } finally {
    await leases.release(name, owner).catch(() => undefined)
  }
}`,
        valid: `async function refresh(name: string, owner: string) {
  try {
    await work()
  } finally {
    await leases.release(name, owner).catch((error) => {
      logger.error("lease release failed", { name, owner, error })
    })
  }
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
    const message = (name: string) =>
      `The failure of \`${name}\` is discarded, so a lock, lease or handle can stay held with no trace.`;
    const fix =
      "Let the error propagate, or log or record it where the resource is owned. Only keep the swallow with a comment that says why a failed cleanup is harmless.";
    return {
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression" || node.optional) return;
        if (node.callee.computed || node.callee.property.type !== "Identifier") return;
        if (node.callee.property.name !== "catch" || node.arguments.length !== 1) return;
        const inner = unwrapExpression(node.callee.object, TYPE_PARENS_CHAIN);
        const call = cleanupCall(inner);
        if (!call || !swallowsFailure(node.arguments[0]) || insideCatchClause(node)) return;
        report(ctx, node, ruleId, message(calleeName(call) ?? "cleanup"), fix);
      },
      TryStatement(node) {
        const handler = node.handler;
        if (!handler || node.block.body.length !== 1) return;
        if (!handler.body.body.every((statement) => statement.type === "EmptyStatement")) return;
        const only = node.block.body[0];
        if (only.type !== "ExpressionStatement") return;
        const call = cleanupCall(only.expression);
        if (!call || insideCatchClause(node)) return;
        report(ctx, handler, ruleId, message(calleeName(call) ?? "cleanup"), fix);
      },
    };
  },
});
