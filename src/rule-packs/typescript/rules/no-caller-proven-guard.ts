import { createRule } from "../../../core/index.js";
import { walk, type Node, type NodeOf } from "../../../core/ast.js";
import {
  eachClosedFunction,
  parameterIdentifier,
  type CallerSetCheck,
  type CallerSets,
  type ClosedCallerSet,
} from "./caller-sets.js";
import { expression, type LocalEvidence } from "./local-evidence.js";
import { isTypeScriptSource, report, type FunctionNode } from "./shared.js";

const ruleId = "typescript/evidence/no-caller-proven-guard";

type Identifier = NodeOf<"Identifier">;
type Needs = readonly (keyof ReturnType<CallerSets["valueOnEntry"]>)[];

const NOT_NULLISH: Needs = ["notUndefined", "notNull"];

function isUndefined(node: Node, evidence: LocalEvidence): boolean {
  const value = expression(node, true);
  if (value.type === "Identifier") return value.name === "undefined" && !evidence.binding(value);
  return (
    value.type === "UnaryExpression" &&
    value.operator === "void" &&
    value.argument.type === "Literal"
  );
}

function isNull(node: Node): boolean {
  const value = expression(node, true);
  return value.type === "Literal" && value.value === null && value.raw === "null";
}

function identifier(node: Node): Identifier | undefined {
  const value = expression(node, true);
  return value.type === "Identifier" ? value : undefined;
}

/** The parameter a test reads and what a caller must pass for the test to be false every time. */
function check(
  node: Node,
  evidence: LocalEvidence,
): { reference: Identifier; needs: Needs } | undefined {
  const test = expression(node, true);
  if (test.type === "UnaryExpression" && test.operator === "!") {
    const reference = identifier(test.argument);
    return reference && { reference, needs: ["truthy"] };
  }
  if (test.type !== "BinaryExpression" || (test.operator !== "===" && test.operator !== "=="))
    return;
  const loose = test.operator === "==";
  for (const [subject, other] of [
    [test.left, test.right],
    [test.right, test.left],
  ] as const) {
    const unary = expression(subject, true);
    if (
      unary.type === "UnaryExpression" &&
      unary.operator === "typeof" &&
      other.type === "Literal" &&
      other.value === "undefined"
    ) {
      const reference = identifier(unary.argument);
      return reference && { reference, needs: ["notUndefined"] };
    }
    const reference = identifier(subject);
    if (!reference) continue;
    if (isUndefined(other, evidence)) {
      return { reference, needs: loose ? NOT_NULLISH : ["notUndefined"] };
    }
    if (isNull(other)) return { reference, needs: loose ? NOT_NULLISH : ["notNull"] };
  }
}

function exits(statement: Node): boolean {
  if (statement.type === "ReturnStatement" || statement.type === "ThrowStatement") return true;
  const last = statement.type === "BlockStatement" ? statement.body.at(-1) : undefined;
  return last?.type === "ReturnStatement" || last?.type === "ThrowStatement";
}

function atoms(test: Node): Node[] {
  const node = expression(test, true);
  return node.type === "LogicalExpression" && node.operator === "||"
    ? [...atoms(node.left), ...atoms(node.right)]
    : [node];
}

function inspect(
  fn: FunctionNode,
  set: ClosedCallerSet,
  sets: CallerSets,
  evidence: LocalEvidence,
  found: (node: Node, parameters: string[], kind: "guard" | "fallback") => void,
) {
  // A parameter that is ever written holds a different value after the write, so no caller proves it.
  const indexes = new Map<Node, number>();
  fn.params.forEach((parameter, index) => {
    const id = parameterIdentifier(parameter);
    if (!id || id.name === "this") return;
    if (evidence.references(id).some((use) => evidence.written(use))) return;
    indexes.set(id, index);
  });
  if (indexes.size === 0 || !fn.body) return;

  const proven = (reference: Identifier, needs: Needs): string | undefined => {
    const target = evidence.binding(reference);
    const index = target?.kind === "parameter" ? indexes.get(target.node) : undefined;
    if (index === undefined) return;
    const holds = set.calls.every((call) => {
      const facts = sets.valueOnEntry(fn, call, index);
      return needs.every((need) => facts[need]);
    });
    return holds ? reference.name : undefined;
  };

  walk(fn.body, (node) => {
    if (node.type === "LogicalExpression" && node.operator === "??") {
      const reference = identifier(node.left);
      const name = reference && proven(reference, NOT_NULLISH);
      if (name) found(node.right, [name], "fallback");
    } else if (node.type === "IfStatement" && !node.alternate && exits(node.consequent)) {
      const names: string[] = [];
      for (const atom of atoms(node.test)) {
        const guard = check(atom, evidence);
        const name = guard && proven(guard.reference, guard.needs);
        if (!name) return;
        names.push(name);
      }
      found(node.test, [...new Set(names)], "guard");
    }
  });
}

function callsTo(set: ClosedCallerSet): string {
  return set.calls.length === 1
    ? `the one call to \`${set.name}\``
    : `all ${set.calls.length} calls to \`${set.name}\``;
}

export const callerProvenGuardCheck: CallerSetCheck = {
  ruleId,
  wanted: (fn) => fn.params.some((parameter) => parameterIdentifier(parameter)),
  visit(fn, set, sets, evidence, _text, emit) {
    inspect(fn, set, sets, evidence, (node, parameters, kind) => {
      const names = parameters.map((name) => `\`${name}\``).join(" and ");
      emit(
        node,
        kind === "guard"
          ? `This check on ${names} never fires: the values on entry from ${callsTo(set)} do not match.`
          : `This fallback for ${names} never runs: its value on entry from ${callsTo(set)} is neither undefined nor null.`,
        kind === "guard"
          ? "Delete the check. Narrow the parameter types if needed, without breaking existing calls. Keep defaults that supply omitted arguments."
          : `Delete the \`??\` fallback and use ${names} directly. Narrow its type if needed to keep the body type-safe, without breaking existing calls. Keep defaults that supply omitted arguments.`,
      );
    });
  },
};

export const noCallerProvenGuard = createRule({
  meta: {
    id: ruleId,
    title: "Remove a guard that every caller makes unnecessary",
    description:
      "Report a `??` fallback or an early-return check when the parameter values on entry make it unreachable for every call Doctor can list.",
    why: "A check on a parameter reads as a real input case. If the check never matches, a reader or an agent may keep it alive or write a test for a case that cannot happen. The function must not be read as a value, must have no spread call, and must have a call that can run. An export counts only when Doctor lists every importer. Doctor skips reassigned or ambiguous parameters. It uses local syntax, not declared types, to prove arguments and defaults. An omitted argument can count if its default proves the check cannot match; an explicit `undefined` is not used as proof.",
    recommendedReplacement:
      "Remove the guard or fallback. Narrow the declared parameter type if needed to keep the body type-safe, without breaking existing calls. Keep defaults that supply omitted arguments.",
    examples: [
      {
        title: "Every call passes a configured value",
        language: "ts",
        invalid:
          "export {}\nfunction run(options: object | undefined) {\n  if (options === undefined) return\n  return options\n}\nrun({})\nrun({ a: 1 })",
        valid:
          "export {}\nfunction run(options: object) {\n  return options\n}\nrun({})\nrun({ a: 1 })",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.onmax.me/typescript#remove-guards-every-caller-proves",
    requires: { script: true },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    return {
      Program(program) {
        eachClosedFunction(ctx, program, callerProvenGuardCheck, (node, why, fix) =>
          report(ctx, node, ruleId, why, fix),
        );
      },
    };
  },
});
