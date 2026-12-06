import { propertyName, TYPE_AND_PARENS, unwrapExpression, type Node } from "../../../core/ast.js";
import { createRule } from "../../../core/index.js";
import { operationLabel, swallowedCatches } from "../../../core/internal/catch-outcomes.js";
import { diagnostics } from "../../../diagnostics.js";
import {
  hookFunction,
  isPluginObject,
  pluginSource,
  scriptProgram,
} from "./plugin-hmr/plugin-objects.js";

const RULE_ID = "vite/plugin/no-swallowed-hook-error";
const HOOKS = ["load", "transform"] as const;

export const noSwallowedHookError = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not swallow a failure in a load or transform hook",
    description:
      "Report a try/catch in a Vite plugin's `load` or `transform` hook whose catch only returns a constant while the try runs a call that can fail.",
    why: "A nullish `load` result defers loading, while a nullish `transform` result leaves that hook's input unchanged. Returning a constant after a failed read or parse hides that failure from Vite, whether or not a later hook can handle the module.",
    recommendedReplacement:
      "Call `this.error(error)` in the catch so the build fails with the module id, or `this.warn(error)` when continuing is acceptable. Remove the catch to let the failure propagate.",
    examples: [
      {
        title: "Report the failure through the plugin context",
        language: "ts",
        invalid: `export function inlineSvg(): Plugin {
  return {
    name: "inline-svg",
    async load(id) {
      if (!id.endsWith(".svg")) return null
      try {
        return \`export default \${JSON.stringify(await readFile(id, "utf8"))}\`
      } catch {
        return null
      }
    },
  }
}`,
        valid: `export function inlineSvg(): Plugin {
  return {
    name: "inline-svg",
    async load(id) {
      if (!id.endsWith(".svg")) return null
      try {
        return \`export default \${JSON.stringify(await readFile(id, "utf8"))}\`
      } catch (error) {
        this.error(error as Error)
      }
    },
  }
}`,
      },
    ],
    category: "plugins",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "structural-review",
    docsUrl: "https://rollupjs.org/plugin-development/#this-error",
    requires: { script: true },
  },
  create(ctx) {
    const program = scriptProgram(ctx.file.scriptAst);
    if (!program) return;
    const origin = pluginSource(ctx.file.relativePath, program);
    if (!origin) return;
    return {
      ObjectExpression(node) {
        if (!isPluginObject(node, origin, program, true)) return;
        for (const property of node.properties) {
          if (property.type !== "Property" || property.kind !== "init") continue;
          const hook = HOOKS.find((name) => propertyName(property, TYPE_AND_PARENS) === name);
          if (!hook) continue;
          const fn = hookFunction(handlerOf(property.value), program);
          if (!fn) continue;
          for (const { handler, operations, result, nullish } of swallowedCatches(ctx, fn)) {
            const names = operations
              .slice(0, 3)
              .map((operation) => `\`${operationLabel(ctx, operation)}\``);
            const outcome = !nullish
              ? "Vite receives this value as the hook result rather than the error"
              : hook === "load"
                ? "A nullish load result defers loading"
                : "A nullish transform result leaves this hook's input unchanged";
            ctx.report(
              diagnostics.VITE0036({
                why: `This ${hook} hook catches a failure of ${names.join(", ")} and returns \`${result}\`. ${outcome}, and nothing reports the failure.`,
                fix: "Call this.error(error) in the catch so the build fails with the module id, or this.warn(error) when continuing is acceptable.",
              }),
              {
                ruleId: RULE_ID,
                severity: ctx.severity,
                category: "plugins",
                file: ctx.file.path,
                range: ctx.range(handler),
              },
            );
          }
        }
      },
    };
  },
});

/** The function of a hook written as `load() {}` or as `load: { handler() {} }`. */
function handlerOf(value: Node): Node {
  const node = unwrapExpression(value, TYPE_AND_PARENS);
  if (node.type !== "ObjectExpression") return node;
  for (const property of node.properties)
    if (
      property.type === "Property" &&
      property.kind === "init" &&
      propertyName(property, TYPE_AND_PARENS) === "handler"
    )
      return property.value;
  return node;
}
