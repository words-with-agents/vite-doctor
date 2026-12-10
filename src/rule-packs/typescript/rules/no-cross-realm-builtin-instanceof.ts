import { createRule } from "../../../core/index.js";
import { isTypeScriptSource } from "./shared.js";
import { crossRealmInstanceofVisitor } from "./cross-realm.js";
import { BUILTIN_CLASSES } from "./cross-realm-classes.js";

const ruleId = "typescript/boundaries/no-cross-realm-builtin-instanceof";

export const noCrossRealmBuiltinInstanceof = createRule({
  meta: {
    id: ruleId,
    title: "Do not use instanceof for JavaScript built-ins from another realm",
    description:
      "Report instanceof checks against JavaScript built-ins, such as Error, Date, Map, RegExp, Promise, Array and Object, on values that may come from another JavaScript realm.",
    why: "Error, Date, Map, Set, RegExp, Promise, Array, Function and Object have one constructor per realm. A value created in a node:vm context, an iframe, or a Vitest vmThreads or vmForks pool fails instanceof against this realm's class, so the check takes the wrong branch. Values from the Vite module runner, a duplicated package, a worker or structuredClone() are built with this realm's built-ins. A foreign value only reaches the shipped source of a published library, which consumers may call from another realm, or a file that opens another realm itself through node:vm, another window or a ShadowRealm; app code runs in one realm and is not reported. In those files the rule reports values that crossed a boundary: parameters typed unknown or any, results of calling a parameter, and module namespaces from import() or ssrLoadModule(). A parameter of a function that the file neither exports nor passes around is skipped when every call passes a value proven local, such as a literal or an object constructed with an unshadowed built-in. Catching an error does not establish its origin.",
    recommendedReplacement:
      "Use the realm-safe check: Array.isArray(value) for arrays, typeof value === 'function' for functions, and Error.isError(value) for errors. For Date, Map, Set, WeakMap, WeakSet and RegExp, import a shared guard such as isDate(value) that calls a method needing the internal slot, such as Date.prototype.getTime.call(value), and returns false when it throws. Where Error.isError is missing, Object.prototype.toString.call(value) === '[object Error]' is a fallback; it also accepts any object that sets Symbol.toStringTag to 'Error'.",
    examples: [
      {
        title: "Check errors that may come from another realm",
        language: "ts",
        filename: "src/index.ts",
        files: {
          "tsconfig.json": "{}",
          "package.json": '{ "name": "library", "type": "module", "exports": "./dist/index.mjs" }',
          "src/guards.ts":
            "export function isError(value: unknown): value is Error {\n  return typeof Error.isError === 'function'\n    ? Error.isError(value)\n    : Object.prototype.toString.call(value) === '[object Error]'\n}",
        },
        invalid:
          "// src/index.ts of a published library\nexport function toSandboxError(error: unknown): Error {\n  if (error instanceof Error) return error\n  return new Error(String(error))\n}",
        valid:
          "import { isError } from './guards.js'\n\nexport function toSandboxError(error: unknown): Error {\n  if (isError(error)) return error\n  return new Error(String(error))\n}",
      },
    ],
    category: "boundaries",
    severity: "warn",
    confidence: "heuristic-low",
    fixable: "structural-review",
    docsUrl:
      "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/instanceof#instanceof_and_multiple_realms",
    requires: { script: true },
    prefilter: { names: ["instanceof"] },
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    return crossRealmInstanceofVisitor(
      ctx,
      ruleId,
      BUILTIN_CLASSES,
      "in another realm (node:vm, an iframe, or a Vitest vm pool)",
    );
  },
});
