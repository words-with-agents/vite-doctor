import { createRule } from "../../../core/index.js";
import { walk } from "../../../core/ast.js";
import {
  callsTo,
  eachClosedFunction,
  parameterIdentifier,
  type CallerSetCheck,
} from "./caller-sets.js";
import { expression } from "./local-evidence.js";
import {
  isReadOnlySubject,
  parameterSubject,
  readsOwnArguments,
  tagProbeSubject,
} from "./parameter-subject.js";
import { isTypeScriptSource, report } from "./shared.js";

const ruleId = "typescript/evidence/no-realm-probe-on-json";
const prototypeFields = new Set(["__proto__", "prototype", "constructor"]);

const predicates = new Map([
  ["[object String]", "typeof value === 'string'"],
  ["[object Number]", "typeof value === 'number'"],
  ["[object Boolean]", "typeof value === 'boolean'"],
  ["[object BigInt]", "typeof value === 'bigint'"],
  ["[object Undefined]", "typeof value === 'undefined'"],
  ["[object Null]", "value === null"],
  ["[object Array]", "Array.isArray(value)"],
  ["[object Object]", "typeof value === 'object' && value !== null && !Array.isArray(value)"],
]);

export const realmProbeOnJsonCheck: CallerSetCheck = {
  ruleId,
  prefilter: "toString",
  wanted: (fn) => fn.params.some((parameter) => parameterIdentifier(parameter)),
  visit(fn, set, sets, evidence, _text, emit) {
    if (!fn.body || readsOwnArguments(fn)) return;
    walk(fn.body, (node) => {
      if (
        node.type !== "BinaryExpression" ||
        (node.operator !== "===" &&
          node.operator !== "!==" &&
          node.operator !== "==" &&
          node.operator !== "!=")
      )
        return;
      const left = expression(node.left, true);
      const right = expression(node.right, true);
      const [tag, probe] = left.type === "Literal" ? [left, right] : [right, left];
      const predicate =
        tag.type === "Literal" && typeof tag.value === "string" && predicates.get(tag.value);
      if (!predicate || probe.type !== "CallExpression") return;
      if (
        (tag.value === "[object Array]" || tag.value === "[object Object]") &&
        (evidence.bindingAt("Array", node) || evidence.propertyWritten("Array", "isArray"))
      )
        return;
      const probed = tagProbeSubject(probe, evidence);
      const subject = probed && parameterSubject(probed, fn, evidence);
      if (!probed || !subject) return;
      if (subject.path.some((field) => prototypeFields.has(field))) return;
      const fields = subject.path.length > 0;
      // A field is JSON only when the whole value is decoded; a literal's fields can hold anything.
      const proven = set.calls.every((call) => {
        const origin = sets.passed(call, subject.index)?.inlineOrigin;
        return origin === "decoded" || (!fields && origin === "literal");
      });
      if (!proven || !isReadOnlySubject(subject, evidence)) return;
      const target = [subject.name, ...subject.path].join(".");
      const check =
        node.operator === "!==" || node.operator === "!=" ? `!(${predicate})` : predicate;
      emit(
        probe,
        `\`Object.prototype.toString\` tags \`${target}\`, but ${callsTo(set)} pass ${
          fields
            ? "a value decoded by `JSON.parse`, whose fields are strings, numbers, booleans, null, arrays and plain objects from this realm"
            : "a plain literal or a `JSON.parse` result, which this realm built"
        }. No other realm can have made it.`,
        `Replace the tag comparison with \`${check}\`, where \`value\` is the original probe target. Keep any field presence checks.`,
      );
    });
  },
};

export const noRealmProbeOnJson = createRule({
  meta: {
    id: ruleId,
    title: "Check decoded JSON with typeof instead of a realm probe",
    description:
      "Report tag comparisons on a parameter, or a field of one, when every caller passes inline decoded JSON or a plain literal and an equivalent predicate is available.",
    why: "`Object.prototype.toString.call(value)` is a probe for a value that another realm or another copy of a class may have built. For decoded JSON or plain literals, comparisons with standard tags can use `typeof`, `Array.isArray` or a null check instead. Doctor only uses a one-argument `JSON.parse` or a plain literal passed inline; a field requires the parse form. Doctor keeps the probe when it cannot rule out writes or escapes of the input or its fields, or when it cannot list every caller.",
    recommendedReplacement:
      "Use the suggested predicate on the original probe target. For `[object Object]`, check that the value is an object but neither null nor an array. Keep any field presence checks.",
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
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#check-decoded-json-with-typeof",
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
