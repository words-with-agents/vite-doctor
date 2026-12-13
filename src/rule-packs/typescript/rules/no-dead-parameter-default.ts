import { createRule } from "../../../core/index.js";
import type { Node } from "../../../core/ast.js";
import {
  eachClosedFunction,
  isOptionalParameter,
  parameterIdentifier,
  type CallerSetCheck,
} from "./caller-sets.js";
import { isTypeScriptSource, report } from "./shared.js";

const defaultRuleId = "typescript/evidence/no-dead-parameter-default";
const unpassedRuleId = "typescript/evidence/no-unpassed-parameter";

function hasDefaultOrIsOptional(parameter: Node | undefined): boolean {
  return parameter?.type === "AssignmentPattern" || isOptionalParameter(parameter);
}

function excerpt(text: string, node: Node): string {
  const source = text.slice(node.start, node.end).replace(/\s+/g, " ");
  return source.length > 50 ? `${source.slice(0, 47)}...` : source;
}

function callsTo(
  set: { name: string; calls: readonly unknown[] },
  single: string,
  plural: string,
): string {
  return set.calls.length === 1
    ? `the one call to \`${set.name}\` ${single}`
    : `all ${set.calls.length} calls to \`${set.name}\` ${plural}`;
}

export const deadParameterDefaultCheck: CallerSetCheck = {
  ruleId: defaultRuleId,
  wanted: (fn) => fn.params.some((parameter) => parameter.type === "AssignmentPattern"),
  visit(fn, set, sets, _evidence, text, emit) {
    fn.params.forEach((parameter, index) => {
      if (parameter.type !== "AssignmentPattern") return;
      if (!set.calls.every((call) => sets.passed(call, index)?.notUndefined)) return;
      const name = parameterIdentifier(parameter)?.name ?? excerpt(text, parameter.left);
      emit(
        parameter.right,
        `The default of \`${name}\` (\`${excerpt(text, parameter.right)}\`) never runs: ${callsTo(set, "passes", "pass")} a value that is not undefined.`,
        `Delete the default and make \`${name}\` a required parameter.`,
      );
    });
  },
};

export const unpassedParameterCheck: CallerSetCheck = {
  ruleId: unpassedRuleId,
  wanted: (fn) => fn.params.some(hasDefaultOrIsOptional),
  visit(fn, set, _sets, _evidence, text, emit) {
    fn.params.forEach((parameter, index) => {
      if (!hasDefaultOrIsOptional(parameter)) return;
      if (!set.calls.every((call) => call.arguments.length <= index)) return;
      const name = parameterIdentifier(parameter)?.name ?? excerpt(text, parameter);
      emit(
        parameter,
        `\`${name}\` receives no argument: ${callsTo(set, "stops", "stop")} before it.`,
        `Remove \`${name}\` only if you can evaluate its initializer once per call in the same order and scope, and keep any later writes.`,
      );
    });
  },
};

export const noDeadParameterDefault = createRule({
  meta: {
    id: defaultRuleId,
    title: "Remove a parameter default that every call overrides",
    description:
      "Report a default value on a parameter of a function whose callers Doctor can list, when every call passes a value that is not undefined.",
    why: "A default only runs when a call passes `undefined` or nothing. If every caller passes a value, the default is dead code that reads as a supported way to call the function, and a reader or an agent keeps it alive. The function must never be read as a value, have no spread call, and have a call that can run. An export counts only when Doctor lists every importer. An explicit `undefined`, a name that may be `undefined`, or a call that passes nothing at that position keeps the default. Doctor uses local syntax as evidence; a declared type alone does not prove a value is defined.",
    recommendedReplacement:
      "Delete the default and make the parameter required, so TypeScript checks the next caller.",
    examples: [
      {
        title: "Every call passes the memo",
        language: "ts",
        invalid:
          "export {}\nfunction copy(value: object, memo = new WeakMap<object, unknown>()) { return memo.get(value) }\ncopy({}, new WeakMap())",
        valid:
          "export {}\nfunction copy(value: object, memo: WeakMap<object, unknown>) { return memo.get(value) }\ncopy({}, new WeakMap())",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#remove-parameters-no-call-uses",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    return {
      Program(program) {
        eachClosedFunction(ctx, program, deadParameterDefaultCheck, (node, why, fix) =>
          report(ctx, node, defaultRuleId, why, fix),
        );
      },
    };
  },
});

export const noUnpassedParameter = createRule({
  meta: {
    id: unpassedRuleId,
    title: "Remove an option that no call passes",
    description:
      "Report an optional parameter, or one with a default, that no call of a function whose callers Doctor can list passes.",
    why: "Every call omits this argument, so the parameter is initialized from its default or starts as `undefined`. It reads as a supported option even though no caller uses it. The function must never be read as a value, have no spread call, and have a call that can run. An export counts only when Doctor lists every importer.",
    recommendedReplacement:
      "Remove the parameter only if you can preserve its binding semantics: evaluate its initializer once per call in the same order and scope, and keep any later writes.",
    examples: [
      {
        title: "No call passes the second argument",
        language: "ts",
        invalid:
          'export {}\nfunction format(value: string, upper = false) { return upper ? value.toUpperCase() : value }\nformat("a")',
        valid: 'export {}\nfunction format(value: string) { return value }\nformat("a")',
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#remove-parameters-no-call-uses",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    return {
      Program(program) {
        eachClosedFunction(ctx, program, unpassedParameterCheck, (node, why, fix) =>
          report(ctx, node, unpassedRuleId, why, fix),
        );
      },
    };
  },
});
