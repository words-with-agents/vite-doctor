import { createRule } from "../../../core/index.js";
import { memberName, walk, type Node } from "../../../core/ast.js";
import {
  callsTo,
  eachClosedFunction,
  parameterIdentifier,
  type CallerSetCheck,
} from "./caller-sets.js";
import { expression, type LocalEvidence } from "./local-evidence.js";
import { isGlobalName, parameterSubject } from "./parameter-subject.js";
import { isTypeScriptSource, report } from "./shared.js";

const ruleId = "typescript/evidence/no-probe-on-owned-value";

/** The value `Reflect.get(Object(value), key)` or `Reflect.has(value, key)` reads, if `call` is one. */
function reflectedValue(
  call: Node,
  evidence: LocalEvidence,
): { value: Node; method: string } | undefined {
  if (call.type !== "CallExpression" || call.optional || call.arguments.length !== 2)
    return undefined;
  const callee = expression(call.callee, true);
  const method = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  if (
    callee.type !== "MemberExpression" ||
    (method !== "get" && method !== "has") ||
    !isGlobalName(callee.object, "Reflect", evidence)
  )
    return undefined;
  const [target, key] = call.arguments;
  if (target.type === "SpreadElement" || key.type === "SpreadElement") return undefined;
  const wrapped = expression(target, true);
  const wrapper =
    wrapped.type === "CallExpression" &&
    !wrapped.optional &&
    wrapped.arguments.length === 1 &&
    isGlobalName(wrapped.callee, "Object", evidence)
      ? wrapped.arguments[0]
      : undefined;
  return { value: wrapper && wrapper.type !== "SpreadElement" ? wrapper : target, method };
}

export const probeOnOwnedValueCheck: CallerSetCheck = {
  ruleId,
  prefilter: "Reflect",
  wanted: (fn) => fn.params.some((parameter) => parameterIdentifier(parameter)),
  visit(fn, set, sets, evidence, _text, emit) {
    if (!fn.body) return;
    walk(fn.body, (node) => {
      const probe = reflectedValue(node, evidence);
      if (!probe) return;
      const target = expression(probe.value, true);
      if (target.type !== "Identifier") return;
      const subject = parameterSubject(target, fn, evidence);
      if (!subject || subject.path.length > 0) return;
      const built = set.calls.every((call) => sets.valueOnEntry(fn, call, subject.index).owned);
      if (!built) return;
      const replacement =
        probe.method === "get"
          ? `Use \`${target.name}[key]\` only if the key's type can index the narrowed target. Keep the reflective read for a dynamic lookup unless you can establish an appropriate key type without an assertion.`
          : `Check for property presence with \`key in ${target.name}\`.`;
      emit(
        node,
        `\`Reflect.${probe.method}\` probes \`${target.name}\` as if it could be anything, but ${callsTo(set)} pass a value this project builds with an object, array or function literal or \`new\`, so it is always an object.`,
        `${replacement} Narrow the type of parameter \`${subject.name}\` to what the callers pass.`,
      );
    });
  },
};

export const noProbeOnOwnedValue = createRule({
  meta: {
    id: ruleId,
    title: "Read a value the project builds directly instead of probing it",
    description:
      "Report `Reflect.get(Object(value), key)` and `Reflect.has(value, key)` on a parameter that every call Doctor can list passes as an object this project constructs.",
    why: "`Reflect.get(Object(value), key)` is written for a value that may be null, a primitive or an object from elsewhere. When every caller passes an object, array or function literal, or a `new` expression, or the result of a function that always returns one, the value can only be an object and `value[key]` reads the same property. The probe then reads as if the input were untrusted, and an agent may keep it or copy it. Doctor takes the proof from where the value is built in the calling file, never from a declared type: a parameter typed `unknown` with a caller that passes anything else, an exported function with an importer Doctor cannot list, a function read as a value or called with a spread, and values from `JSON.parse`, `await`, request bodies, `import()`, a Proxy trap or a getter all keep the probe.",
    recommendedReplacement:
      "Narrow the parameter's type to what the callers pass. Use `value[key]` only if the key can index that type without an assertion; otherwise keep the reflective read. Use `key in value` for `Reflect.has` when the key is a valid property key. Keep the probe when a caller outside the project could pass any value.",
    examples: [
      {
        title: "Every call passes an object literal",
        language: "ts",
        invalid:
          "export {}\nfunction nameOf(plugin: unknown) {\n  return Reflect.get(Object(plugin), 'name')\n}\nnameOf({ name: 'a' })\nnameOf({ name: 'b' })",
        valid:
          "export {}\nfunction nameOf(plugin: unknown) {\n  return Reflect.get(Object(plugin), 'name')\n}\nexport const read = (input: unknown) => nameOf(input)",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl:
      "https://vite-doctor.wordswithagents.com/typescript#read-values-the-project-builds-directly",
    requires: { script: true },
    prefilter: { names: ["Reflect"] },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    return {
      Program(program) {
        eachClosedFunction(ctx, program, probeOnOwnedValueCheck, (node, why, fix) =>
          report(ctx, node, ruleId, why, fix),
        );
      },
    };
  },
});
