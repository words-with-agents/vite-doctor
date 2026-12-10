import { relative } from "pathe";
import { memberName, setParent, walk, type Node, type NodeOf } from "../../../core/ast.js";
import { codeForRuleId, createRule, diagnosticForCode } from "../../../core/index.js";
import { doctorInternalDiagnostics } from "../../../core/internal-diagnostic-handles.js";
import { canReportFromWorkspace } from "../../../core/internal/rule-execution.js";
import { analyzeScript, scopeDialect } from "../../../core/internal/script-scope.js";
import { diagnosticCodesByRuleId, diagnostics } from "../diagnostics.js";
import {
  bindingWritten,
  createLocalEvidence,
  expression,
  type LocalEvidence,
} from "./local-evidence.js";
import { isGlobalName, tagProbeSubject } from "./parameter-subject.js";

const ruleId = "typescript/evidence/no-duplicate-recognizers";
const SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TAG = /^\[object (\w+)\]$/;
// `Object` and `Array` recognizers are plain-object and array guards, which divergent guards cover.
const SKIPPED_CLASSES = new Set(["Object", "Array"]);

interface Recognizer {
  file: string;
  name: string;
  exportNames: readonly string[];
  className: string;
  node: Node;
  text: string;
}

type FunctionLike = NodeOf<
  "FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression"
>;

function className(node: Node, parameter: string, evidence: LocalEvidence): string | undefined {
  const value = expression(node, true);
  const isParameter = (input: Node | undefined) => {
    const inner = input && expression(input, true);
    return inner?.type === "Identifier" && inner.name === parameter;
  };
  if (value.type === "BinaryExpression") {
    if (value.operator === "instanceof" && isParameter(value.left)) {
      const target = expression(value.right, true);
      if (target.type === "Identifier") return evidence.binding(target) ? undefined : target.name;
      return target.type === "MemberExpression" &&
        isGlobalName(target.object, "globalThis", evidence)
        ? memberName(target)
        : undefined;
    }
    if (value.operator !== "===" && value.operator !== "==") return undefined;
    for (const [probe, other] of [
      [value.left, value.right],
      [value.right, value.left],
    ] as const) {
      const literal = expression(other, true);
      const text =
        literal.type === "Literal" && typeof literal.value === "string" ? literal.value : "";
      const unwrapped = expression(probe, true);
      const subject =
        unwrapped.type === "CallExpression" ? tagProbeSubject(unwrapped, evidence) : undefined;
      if (subject && isParameter(subject)) return TAG.exec(text)?.[1];
      // `value[Symbol.toStringTag] === "Response"`
      if (
        unwrapped.type === "MemberExpression" &&
        unwrapped.computed &&
        isParameter(unwrapped.object)
      ) {
        const key = expression(unwrapped.property, true);
        if (
          key.type === "MemberExpression" &&
          memberName(key) === "toStringTag" &&
          isGlobalName(key.object, "Symbol", evidence)
        )
          return text || undefined;
      }
    }
    return undefined;
  }
  if (value.type !== "LogicalExpression") return undefined;
  const left = className(value.left, parameter, evidence);
  const right = className(value.right, parameter, evidence);
  if (value.operator === "||") return left && left === right ? left : undefined;
  if (value.operator !== "&&") return undefined;
  if (left && right) return left === right ? left : undefined;
  const [named, other] = left ? [left, value.right] : [right, value.left];
  return named && isNeutral(other, parameter) ? named : undefined;
}

/** A test that narrows nothing about the class: `value !== null`, `typeof value === "object"`. */
function isNeutral(node: Node, parameter: string): boolean {
  const value = expression(node, true);
  if (value.type === "Identifier") return value.name === parameter;
  if (value.type === "LogicalExpression")
    return (
      value.operator === "&&" &&
      isNeutral(value.left, parameter) &&
      isNeutral(value.right, parameter)
    );
  if (value.type !== "BinaryExpression") return false;
  const [left, right] = [expression(value.left, true), expression(value.right, true)];
  if (value.operator === "!==" || value.operator === "!=")
    return (
      left.type === "Identifier" &&
      left.name === parameter &&
      right.type === "Literal" &&
      right.value === null
    );
  if (value.operator !== "===" && value.operator !== "==") return false;
  const operand = left.type === "UnaryExpression" && expression(left.argument, true);
  return (
    left.type === "UnaryExpression" &&
    left.operator === "typeof" &&
    operand &&
    operand.type === "Identifier" &&
    operand.name === parameter &&
    right.type === "Literal" &&
    (right.value === "object" || right.value === "function")
  );
}

/** The class a function recognizes when its whole body is one test on its one parameter. */
function recognizedClass(fn: FunctionLike, evidence: LocalEvidence): string | undefined {
  const [parameter] = fn.params;
  if (fn.params.length !== 1 || parameter.type !== "Identifier" || fn.async || fn.generator)
    return undefined;
  const body = fn.body;
  const statement =
    body?.type === "BlockStatement" && body.body.length === 1 ? body.body[0] : undefined;
  const result =
    body?.type !== "BlockStatement"
      ? body
      : statement?.type === "ReturnStatement"
        ? statement.argument
        : undefined;
  const found = result && className(result, parameter.name, evidence);
  return found && !SKIPPED_CLASSES.has(found) ? found : undefined;
}

function recognizersOf(file: string, text: string): Recognizer[] {
  if (!/instanceof|toString/.test(text)) return [];
  const program = analyzeScript(text, scopeDialect(file))?.ast;
  if (!program) return [];
  walk(program, (node, parent) => {
    if (parent) setParent(node, parent);
  });
  const evidence = createLocalEvidence(program, { unwrapWriteAssertions: true });
  const found: Recognizer[] = [];
  const add = (
    id: NodeOf<"Identifier"> | null,
    exportedAs: string | undefined,
    fn: FunctionLike,
  ) => {
    const recognized = recognizedClass(fn, evidence);
    if (!recognized) return;
    const exportNames = new Set<string>();
    if (exportedAs !== undefined) exportNames.add(exportedAs);
    if (id) {
      const binding = evidence.binding(id);
      if (!binding || binding.kind === "ambiguous" || bindingWritten(evidence, binding)) return;
      for (const reference of evidence.references(id)) {
        const parent = evidence.parent(reference);
        if (
          parent?.type === "ExportSpecifier" &&
          parent.local === reference &&
          parent.exportKind !== "type"
        ) {
          const declaration = evidence.parent(parent);
          if (
            declaration?.type !== "ExportNamedDeclaration" ||
            declaration.exportKind === "type" ||
            declaration.source
          )
            continue;
          const { exported } = parent;
          exportNames.add(exported.type === "Identifier" ? exported.name : String(exported.value));
        } else if (
          parent?.type === "ExportDefaultDeclaration" &&
          parent.declaration === reference
        ) {
          exportNames.add("default");
        }
      }
    }
    found.push({
      file,
      name: id?.name ?? "default",
      exportNames: [...exportNames],
      className: recognized,
      node: id ?? fn,
      text,
    });
  };
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.body)
      add(
        declaration.id,
        statement.type === "ExportDefaultDeclaration"
          ? "default"
          : statement.type === "ExportNamedDeclaration"
            ? declaration.id?.name
            : undefined,
        declaration,
      );
    if (
      statement.type === "ExportDefaultDeclaration" &&
      (declaration?.type === "ArrowFunctionExpression" ||
        declaration?.type === "FunctionExpression")
    )
      add(null, "default", declaration);
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue;
    for (const declarator of declaration.declarations) {
      const init = expression(declarator.init, true);
      if (
        declarator.id.type === "Identifier" &&
        (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression")
      )
        add(
          declarator.id,
          statement.type === "ExportNamedDeclaration" ? declarator.id.name : undefined,
          init,
        );
    }
  }
  return found;
}

export const noDuplicateRecognizers = createRule({
  meta: {
    id: ruleId,
    title: "Keep one recognizer for each class",
    description:
      "Report a function whose body only checks that its argument is an instance or tagged value of a class when another function of the project already recognizes the same class.",
    why: "Two functions that answer 'is this a Response?' may accept different inputs. Doctor groups single-parameter tests built from `instanceof` with an unshadowed global constructor, `Object.prototype.toString.call(value) === '[object X]'` or `value[Symbol.toStringTag] === 'X'`. Tests of one class can be joined by `||` or combined with a null or `typeof` check on the parameter. Local and imported constructors are not matched by spelling alone. When one recognizer has more importing files than any other, the rest are reported with its export name and path, but usage does not establish equivalence. Plain-object and array guards are left to divergent-guard checks. The Rule is opt-in because the intended acceptance behavior is a project decision.",
    recommendedReplacement:
      "Compare which inputs the recognizers accept. Agree on the intended behavior before sharing an implementation, and keep separate recognizers if they serve different contracts.",
    examples: [
      {
        title: "Two helpers that recognize a Response",
        language: "ts",
        invalid:
          "export {}\nconst isResponse = (value: unknown) => value instanceof Response\nconst isWebResponse = (value: unknown) => Object.prototype.toString.call(value) === '[object Response]'\nexport const both = [isResponse, isWebResponse]",
        valid:
          "export {}\nconst isResponse = (value: unknown) => value instanceof Response\nconst isDate = (value: unknown) => Object.prototype.toString.call(value) === '[object Date]'\nexport const both = [isResponse, isDate]",
      },
    ],
    category: "evidence",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "structural-review",
    docsUrl: "https://vite-doctor.onmax.me/typescript#keep-one-recognizer-per-class",
    execution: "workspace",
    requires: { script: true, crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["facts", "graph"],
    cost: "medium",
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const recognizers: Recognizer[] = [];
        for (const path of await ctx.inventory.sourcePaths()) {
          if (!SCRIPT_FILE.test(path)) continue;
          const text = ctx.fs.readText(path);
          if (text) recognizers.push(...recognizersOf(path, text));
        }
        const groups = Map.groupBy(recognizers, (recognizer) => recognizer.className);
        const code = codeForRuleId(diagnosticCodesByRuleId, ruleId);
        const diagnostic = code && diagnosticForCode(diagnostics, code);
        if (!diagnostic) throw doctorInternalDiagnostics.DOC0013({ ruleId });
        const usage = await ctx.inventory.exportUsage();
        for (const [name, group] of groups) {
          if (group.length < 2) continue;
          const ranked = group.map((recognizer) => {
            const exports = recognizer.exportNames.map((name) => usage.of(recognizer.file, name));
            const used = exports.find((item) => item.importers.length > 0);
            return {
              recognizer,
              name: used?.name,
              count: new Set(
                exports.flatMap((item) => item.importers.map((importer) => importer.file)),
              ).size,
            };
          });
          const top = Math.max(...ranked.map((item) => item.count));
          const leaders = ranked.filter((item) => item.count === top);
          const keep = top > 0 && leaders.length === 1 ? leaders[0] : undefined;
          const others = group.filter((recognizer) => recognizer !== keep?.recognizer);
          for (const recognizer of others) {
            if (!canReportFromWorkspace(ctx, recognizer.file, ruleId)) continue;
            const where = (item: Recognizer) =>
              `\`${item.name}\` in ${relative(ctx.project.root, item.file)}`;
            const peers = group.filter((item) => item !== recognizer);
            const keptExport =
              keep &&
              `${keep.name === "default" ? "the default export" : `\`${keep.name}\``} from ${relative(ctx.project.root, keep.recognizer.file)}`;
            ctx.report(
              diagnostic({
                why: `\`${recognizer.name}\` recognizes \`${name}\`, and so ${keep ? `does ${where(keep.recognizer)}, which ${top === 1 ? "one other file imports" : `${top} other files import`}` : `${peers.length === 1 ? "does" : "do"} ${peers.map(where).join(", ")}, and no one of them is imported by more files than the rest`}.`,
                fix: `Compare the inputs accepted by these recognizers${keptExport ? `, including ${keptExport}` : ""}. Agree on the intended acceptance behavior before consolidating; keep them separate if their contracts differ.`,
              }),
              {
                ruleId,
                file: recognizer.file,
                range: ctx.helpers.rangeFromOffsets(
                  recognizer.file,
                  recognizer.text,
                  recognizer.node.start,
                  recognizer.node.end,
                ),
                category: "evidence",
              },
            );
          }
        }
      },
    };
  },
});
