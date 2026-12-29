import { autoImportsH3, createRule, isFunctionNode, isH3HandlerFile, report } from "./shared.js";
import {
  parentOf,
  unwrapExpression,
  TYPE_AND_PARENS,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { catchOutcomes } from "./no-http-error-masking/control-flow.js";
import { enclosingPaths } from "./no-http-error-masking/enclosing.js";
import { outcomes } from "./no-http-error-masking/evaluate.js";
import {
  h3RuntimeMajor,
  isH3Reference,
  moduleBindings,
} from "./no-http-error-masking/http-errors.js";
import { type Path, analysisLimit, errorStatus } from "./no-http-error-masking/paths.js";
import {
  lexicalBindings,
  reachableFunctions,
  stableConditions,
} from "./no-http-error-masking/scope.js";

const ruleId = "h3/errors/no-http-error-masking";
export const noHttpErrorMasking = createRule({
  meta: {
    id: "h3/errors/no-http-error-masking",
    description:
      "Flags a catch block that answers with HTTP 500 when the try block itself throws a 4xx H3 error, so the 4xx never reaches the client.",
    why: "The try block throws a 4xx on purpose (not found, unauthorized), but the catch replaces every error with a 500. The client cannot tell a missing record from a crash, and monitoring counts a normal 404 as a server fault.",
    recommendedReplacement:
      "In the catch, rethrow H3 errors first: if (isError(error)) throw error on H3 v1, or if (HTTPError.isError(error)) throw error on H3 v2. Convert only the rest to 500.",
    examples: [
      {
        title: "Preserve intentional H3 v1 errors",
        language: "ts",
        filename: "server/api/account.ts",
        invalid:
          'import { createError, defineEventHandler, getRouterParam } from "h3"\n\nexport default defineEventHandler(async (event) => {\n  try {\n    const user = await findUser(getRouterParam(event, "id"))\n    if (!user) throw createError({ statusCode: 404, statusMessage: "User not found" })\n    return user\n  } catch {\n    throw createError({ statusCode: 500, statusMessage: "Lookup failed" })\n  }\n})',
        valid:
          'import { createError, defineEventHandler, getRouterParam, isError } from "h3"\n\nexport default defineEventHandler(async (event) => {\n  try {\n    const user = await findUser(getRouterParam(event, "id"))\n    if (!user) throw createError({ statusCode: 404, statusMessage: "User not found" })\n    return user\n  } catch (error) {\n    if (isError(error)) throw error\n    throw createError({ statusCode: 500, statusMessage: "Lookup failed" })\n  }\n})',
      },
      {
        title: "Preserve intentional H3 v2 errors",
        language: "ts",
        dependencies: { h3: "2.0.8" },
        filename: "server/api/account.ts",
        invalid:
          'import { defineHandler, getRouterParam, HTTPError } from "h3"\n\nexport default defineHandler(async (event) => {\n  try {\n    const user = await findUser(getRouterParam(event, "id"))\n    if (!user) throw new HTTPError({ status: 404, message: "User not found" })\n    return user\n  } catch {\n    throw new HTTPError({ status: 500, message: "Lookup failed" })\n  }\n})',
        valid:
          'import { defineHandler, getRouterParam, HTTPError } from "h3"\n\nexport default defineHandler(async (event) => {\n  try {\n    const user = await findUser(getRouterParam(event, "id"))\n    if (!user) throw new HTTPError({ status: 404, message: "User not found" })\n    return user\n  } catch (error) {\n    if (HTTPError.isError(error)) throw error\n    throw new HTTPError({ status: 500, message: "Lookup failed" })\n  }\n})',
      },
    ],
    title: "Preserve intentional HTTP errors in h3 handlers",
    category: "errors",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://h3.dev/guide/api/error",
    requires: { script: true },
  },
  create(ctx) {
    if (!isH3HandlerFile(ctx)) return;
    return {
      TryStatement(node: NodeOf<"TryStatement">) {
        const handler = node.handler;
        if (!handler) return;
        let enclosing: Node = node;
        let enclosingFunction = parentOf(enclosing);
        while (enclosingFunction && !isFunctionNode(enclosingFunction)) {
          enclosing = enclosingFunction;
          enclosingFunction = parentOf(enclosing);
        }
        const handlerCall = parentOf(enclosingFunction);
        const conditions = stableConditions(enclosing);
        let root: Node = node;
        for (let parent = parentOf(root); parent; parent = parentOf(root)) root = parent;
        const lexical = lexicalBindings(root);
        const h3Major = h3RuntimeMajor(ctx);
        const autoImports = autoImportsH3(ctx);
        const values = moduleBindings(root, enclosingFunction, lexical.resolve);
        const initial: Path = {
          outcome: "normal",
          h3Major,
          autoImports,
          budget: { remaining: 4096 },
          conditions: new Map(),
          resolveBinding: lexical.resolve,
          functions: reachableFunctions(lexical, [enclosing, ...(values.objects?.values() ?? [])]),
          ...values,
          asyncBody: Boolean(
            enclosingFunction?.async ||
            (handlerCall?.type === "CallExpression" &&
              handlerCall.arguments.some((argument) => argument === enclosingFunction) &&
              ["defineEventHandler", "eventHandler"].some((name) =>
                isH3Reference(
                  unwrapExpression(handlerCall.callee, TYPE_AND_PARENS),
                  name,
                  lexical.resolve,
                  autoImports,
                ),
              )),
          ),
        };
        let candidate: Path | undefined;
        try {
          candidate = enclosingPaths(node, initial, conditions)
            .flatMap((path) => outcomes(node.block, path, new Map(), conditions))
            .find((path) => {
              if (typeof path.outcome !== "number" || path.outcome < 400 || path.outcome >= 500)
                return false;
              const caught = catchOutcomes(handler, path, new Map(), conditions);
              return caught.some((result) => {
                if (result.outcome !== 500 && result.outcome !== "server-error") return false;
                if (!node.finalizer) return true;
                return outcomes(node.finalizer, result, new Map(), conditions).some((final) => {
                  if (final.outcome !== "normal") return false;
                  if (!result.value || !("error" in result.value)) return true;
                  const status = errorStatus(result.value.error, final);
                  return status === 500 || status === "server-error";
                });
              });
            });
        } catch (error) {
          // Incomplete path exploration cannot prove that an HTTP error is masked.
          if (error === analysisLimit) return;
          throw error;
        }
        if (!candidate) return;
        const status = candidate.outcome;
        report(
          ctx,
          handler,
          ruleId,
          `This catch turns an intentional HTTP ${status} error into a generic server failure.`,
          h3Major === undefined
            ? "Preserve H3 errors before converting unexpected failures to HTTP 500."
            : `Rethrow errors that pass ${h3Major >= 2 ? "HTTPError.isError(error)" : "isError(error)"} before converting unexpected failures to HTTP 500.`,
        );
      },
    };
  },
});
