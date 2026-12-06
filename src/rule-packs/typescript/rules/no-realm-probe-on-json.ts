import { createRule } from "../../../core/index.js";
import { walk } from "../../../core/ast.js";
import {
  callsTo,
  eachClosedFunction,
  parameterIdentifier,
  type CallerSetCheck,
} from "./caller-sets.js";
import { isUntouchedBefore, parameterSubject, tagProbeSubject } from "./parameter-subject.js";
import { isTypeScriptSource, report } from "./shared.js";

const ruleId = "typescript/evidence/no-realm-probe-on-json";

export const realmProbeOnJsonCheck: CallerSetCheck = {
  ruleId,
  prefilter: "toString",
  wanted: (fn) => fn.params.some((parameter) => parameterIdentifier(parameter)),
  visit(fn, set, sets, evidence, _text, emit) {
    if (!fn.body) return;
    walk(fn.body, (node) => {
      const probed = node.type === "CallExpression" ? tagProbeSubject(node, evidence) : undefined;
      const subject = probed && parameterSubject(probed, fn, evidence);
      if (!probed || !subject) return;
      const fields = subject.path.length > 0;
      // A field is JSON only when the whole value is decoded; a literal's fields can hold anything.
      const proven = set.calls.every((call) => {
        const facts = sets.valueOnEntry(fn, call, subject.index);
        return fields ? facts.decoded : facts.plain;
      });
      if (!proven || (fields && !isUntouchedBefore(subject, node.start, evidence))) return;
      const target = [subject.name, ...subject.path].join(".");
      emit(
        node,
        `\`Object.prototype.toString\` tags \`${target}\`, but ${callsTo(set)} pass ${
          fields
            ? "a value decoded by `JSON.parse`, whose fields are strings, numbers, booleans, null, arrays and plain objects from this realm"
            : "an object or array literal or a `JSON.parse` result, which this realm built"
        }. No other realm can have made it.`,
        "Keep the check on the value and replace the tag with `typeof`, `Array.isArray` or a comparison with `null`. The tag is for values that may come from another realm.",
      );
    });
  },
};

export const noRealmProbeOnJson = createRule({
  meta: {
    id: ruleId,
    title: "Check decoded JSON with typeof instead of a realm probe",
    description:
      "Report `Object.prototype.toString.call(value)` on a parameter, or a field of one, that every call Doctor can list passes as decoded JSON or a plain literal.",
    why: "`Object.prototype.toString.call(value)` is a probe for a value that another realm or another copy of a class may have built. `JSON.parse` returns strings, numbers, booleans, null, arrays and plain objects of the realm that parsed them, and a literal is built by the file that writes it, so `typeof`, `Array.isArray` and `=== null` give the same answer, and a reader no longer wonders which foreign value the probe expects. Doctor reports only when every caller's argument is built that way in the calling file: for a field, the whole object must come from `JSON.parse` with one argument, nothing may call out with the object or write to it before the probe, and a literal is proof only for the value itself. A declared type, a request body, an `import()` result, a schema output, a provider proxy, a getter or a boxed value is never proof, and an exported function with an importer Doctor cannot list keeps the probe.",
    recommendedReplacement:
      "Replace the tag check with `typeof`, `Array.isArray` or a null check. Keep the field presence checks around it.",
    examples: [
      {
        title: "Every call passes decoded JSON",
        language: "ts",
        invalid:
          "export {}\nfunction parseRow(value: unknown) {\n  const input = value as Record<string, unknown>\n  return Object.prototype.toString.call(input.name) === '[object String]'\n}\nexport const read = (text: string) => parseRow(JSON.parse(text))\nexport const again = (text: string) => parseRow(JSON.parse(text))",
        valid:
          "export {}\nfunction parseRow(value: unknown) {\n  const input = value as Record<string, unknown>\n  return typeof input.name === 'string'\n}\nexport const read = (text: string) => parseRow(JSON.parse(text))",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-high",
    fixable: "suggestion",
    docsUrl: "https://vite-doctor.onmax.me/typescript#check-decoded-json-with-typeof",
    requires: { script: true },
    prefilter: { names: ["toString"] },
    aiGeneratedCodeRisk: "high",
  },
  create(ctx) {
    if (!isTypeScriptSource(ctx)) return;
    return {
      Program(program) {
        eachClosedFunction(ctx, program, realmProbeOnJsonCheck, (node, why, fix) =>
          report(ctx, node, ruleId, why, fix),
        );
      },
    };
  },
});
