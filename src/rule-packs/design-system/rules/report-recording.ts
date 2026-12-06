import type { Linter, SourceCode } from "eslint";
import { parse as parseCss, type Declaration } from "postcss";
import type { AST } from "vue-eslint-parser";
import {
  memberName,
  type Node,
  type NodeOf,
  propertyName,
  TYPE_AND_PARENS,
  TYPE_PARENS_CHAIN,
  unwrapExpression,
} from "../../../core/ast.js";
import { escapeRegExp } from "../../../core/internal/utils.js";
import type { NuxtProjectInfo } from "../../../core/project-info.js";
import type { StyleCall } from "./nuxt-ui.js";
import type { LintNode } from "./shadcn-lint.js";
import { svgPaintsOf, type SvgPaintEvidence } from "./svg-paint.js";

export type ShadcnPlugin = NonNullable<Linter.Config["plugins"]>[string];

// The data each finding was reported with, such as its `className`. A custom `message` or settings
// note replaces the text the data could be read back from, so it is recorded at report time.
export type RecordedReport = {
  data: Record<string, unknown>;
  arbitraryValueKind?: "arbitraryValue" | "arbitraryValueWithScale" | "arbitraryValueNearScale";
  defaultArbitraryPolicy: boolean;
  baselineRestylePolicy?: "default" | "configured";
  exemptInlineStyle: boolean;
  /** The whole class string a raw palette class was found in. */
  classList?: string;
  svgPaints?: SvgPaintEvidence;
  styleCall?: StyleCall;
};
export const recordedReports = new WeakMap<Linter.LintMessage, RecordedReport>();
let recordingRun: { reports: Map<string, RecordedReport[]>; nuxt?: NuxtProjectInfo } | undefined;

const reportKey = (ruleId: string, line: number, column: number) => `${ruleId}\0${line}\0${column}`;

type ScopeVariable = {
  defs: Array<{ type: string; node: LintNode; parent?: LintNode | null }>;
  references: Array<{ identifier: LintNode; isValueReference?: boolean }>;
  scope: EslintScope;
};
type EslintScope = { type: string; set: Map<string, ScopeVariable>; upper: EslintScope | null };
type ScopeSource = {
  ast: { templateBody?: AST.VElement };
  getScope(node: unknown): EslintScope;
  scopeManager: { globalScope: EslintScope & { childScopes: EslintScope[] } } | null;
};

type Position = { line: number; column: number };
// ESLint gives every node a `loc`, which oxc's node types leave out.
type ReportDescriptor = {
  messageId?: string;
  data?: Record<string, unknown>;
  loc?: { start: Position; end: Position } | Position;
  node?: LintNode & { loc?: { start: Position } };
};

export function recordingReportData(plugin: ShadcnPlugin): ShadcnPlugin {
  const rules = Object.fromEntries(
    Object.entries(plugin.rules ?? {}).map(([name, rule]) => {
      const ruleId = `shadcn/${name}`;
      return [
        name,
        {
          ...rule,
          create(context: {
            options: unknown[];
            report(descriptor: unknown): void;
            // ESLint core types a plugin Rule for any language; these Rules lint JavaScript.
            sourceCode: unknown;
          }) {
            const defaultArbitraryPolicy =
              name === "no-arbitrary-values" && !hasVocabularyPolicy(context.options[0]);
            const layoutBaseline =
              name === "no-restyle" ? restyleLayoutBaseline(context.options[0]) : undefined;
            const deniesProperty =
              name === "no-inline-styles" ? inlineStyleDeny(context.options[0]) : undefined;
            // Boundary: ESLint's scope types name ESTree nodes; these scopes hold the parser's nodes.
            const source = context.sourceCode as ScopeSource;
            const recording = Object.create(context, {
              report: {
                // Boundary: the upstream Rule hands ESLint's report descriptor, typed here by the
                // fields read.
                value(descriptor: ReportDescriptor) {
                  const loc = descriptor.loc ?? descriptor.node?.loc;
                  const start = loc && ("start" in loc ? loc.start : loc);
                  if (recordingRun && start) {
                    const { reports, nuxt } = recordingRun;
                    const key = reportKey(ruleId, start.line, start.column + 1);
                    const data = descriptor.data ?? {};
                    const report: RecordedReport = {
                      data,
                      arbitraryValueKind:
                        name === "no-arbitrary-values" ? arbitraryValueKind(data) : undefined,
                      defaultArbitraryPolicy,
                      baselineRestylePolicy:
                        descriptor.messageId === "layoutClassClosed" &&
                        typeof data.component === "string"
                          ? layoutBaseline?.(data.component)
                          : undefined,
                      exemptInlineStyle:
                        deniesProperty !== undefined &&
                        (typeof data.property === "string"
                          ? !data.property.startsWith("--") &&
                            !deniesProperty(data.component, data.property) &&
                            isExemptInlineStyle(source, descriptor.node, data.property)
                          : typeof data.component === "string" &&
                            isGeometryBinding(source, descriptor.node, nuxt, (key) =>
                              deniesProperty(data.component, key),
                            )),
                      classList:
                        name === "no-raw-colors" && descriptor.messageId?.startsWith("paletteClass")
                          ? stringValue(descriptor.node)
                          : undefined,
                      svgPaints:
                        name === "no-raw-colors" && typeof data.attribute === "string"
                          ? // Boundary: a JavaScript Rule's context holds a JavaScript SourceCode.
                            svgPaintsOf(
                              descriptor.node,
                              (context.sourceCode as SourceCode).visitorKeys,
                            )
                          : undefined,
                      styleCall:
                        name === "no-inline-styles" && descriptor.messageId === "dynamicStyle"
                          ? styleCallOf(source, descriptor.node)
                          : undefined,
                    };
                    const queue = reports.get(key);
                    if (queue) queue.push(report);
                    else reports.set(key, [report]);
                  }
                  context.report(descriptor);
                },
              },
            });
            return rule.create(recording);
          },
        },
      ];
    }),
  );
  return { ...plugin, rules };
}

function findVariable(scope: EslintScope | null, name: string): ScopeVariable | undefined {
  for (; scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return variable;
  }
}

function referencedVariable(source: ScopeSource, target: LintNode & { type: "Identifier" }) {
  let container: LintNode | null | undefined = target.parent;
  while (container && container.type !== "VExpressionContainer") container = container.parent;
  const targetNode: object = target;
  if (container?.references.some((reference) => reference.id === targetNode && reference.variable))
    return;
  return (
    findVariable(source.getScope(target), target.name) ??
    (container && findVariable(templateScriptScope(source), target.name)) ??
    undefined
  );
}

function constDeclaration(variable: ScopeVariable | undefined) {
  if (variable?.defs.length !== 1) return;
  const [definition] = variable.defs;
  if (
    definition.type === "Variable" &&
    definition.node.type === "VariableDeclarator" &&
    definition.parent?.type === "VariableDeclaration" &&
    definition.parent.kind === "const"
  )
    return definition.node;
}

const templateReferences = new WeakMap<AST.VElement, Map<string, AST.Reference[]>>();
const templateWrites = new WeakMap<AST.Reference[], Set<string> | null>();

/** Vue's script scope only records synthetic uses; collect the actual template references. */
function templateBindingReferences(source: ScopeSource, variable: ScopeVariable, name: string) {
  const template = source.ast.templateBody;
  if (!template || findVariable(templateScriptScope(source), name) !== variable) return;
  let byName = templateReferences.get(template);
  if (!byName) {
    byName = new Map();
    templateReferences.set(template, byName);
    const pending: AST.VNode[] = [template];
    for (let node = pending.pop(); node; node = pending.pop()) {
      switch (node.type) {
        case "VElement":
          pending.push(node.startTag);
          for (const child of node.children) pending.push(child);
          break;
        case "VStartTag":
          for (const attribute of node.attributes) pending.push(attribute);
          break;
        case "VAttribute":
          if (!node.directive) break;
          if (node.value) pending.push(node.value);
          if (node.key.argument?.type === "VExpressionContainer") pending.push(node.key.argument);
          break;
        case "VExpressionContainer":
          for (const reference of node.references) {
            if (reference.variable || reference.isValueReference === false) continue;
            const uses = byName.get(reference.id.name);
            if (uses) uses.push(reference);
            else byName.set(reference.id.name, [reference]);
          }
          break;
      }
    }
  }
  return byName.get(name);
}

function templateScriptScope(source: ScopeSource) {
  const global = source.scopeManager?.globalScope;
  return global?.childScopes.find((scope) => scope.type === "module") ?? global ?? null;
}

function templateCanMutate(
  source: ScopeSource,
  variable: ScopeVariable,
  name: string,
  initializer: LintNode,
  key: string,
): boolean {
  const references = templateBindingReferences(source, variable, name);
  if (!references) return false;
  let writes = templateWrites.get(references);
  if (writes === undefined) {
    writes = new Set();
    for (const reference of references) {
      const written = templateWrite(reference, initializer);
      if (written === null) {
        writes = null;
        break;
      }
      if (written !== undefined) writes.add(written);
    }
    templateWrites.set(references, writes);
  }
  return writes === null || writes.has(key);
}

const templateReadWrappers: ReadonlySet<string> = TYPE_PARENS_CHAIN;

function templateWrite(reference: AST.Reference, initializer: LintNode): string | null | undefined {
  if (reference.mode !== "r") return null;
  let node: LintNode = reference.id;
  let value: LintNode | undefined = initializer;
  let directOwnKey: string | undefined;
  let depth = 0;
  for (let parent = node.parent; parent; parent = node.parent) {
    if (templateReadWrappers.has(parent.type)) {
      node = parent;
      continue;
    }
    if (parent.type !== "MemberExpression" || parent.object !== node) break;
    depth++;
    const key = memberName(parent as NodeOf<"MemberExpression">, TYPE_AND_PARENS);
    if (key === undefined) {
      return depth === 1 &&
        parent.parent?.type === "VExpressionContainer" &&
        parent.parent.parent.type === "VElement" &&
        isPrimitiveRecord(initializer)
        ? undefined
        : null;
    }
    const entry = objectEntry(value, key);
    directOwnKey = depth === 1 && entry && key !== "__proto__" ? key : undefined;
    value = entry && unwrapExpression(entry as Node, TYPE_AND_PARENS);
    node = parent;
  }
  const effect = templateMemberEffect(node);
  if (effect === "write" && directOwnKey !== undefined) return directOwnKey;
  if (effect || depth === 0 || value?.type === "ObjectExpression") return null;
}

function isPrimitiveRecord(node: LintNode): boolean {
  if (node.type !== "ObjectExpression") return false;
  return (node as NodeOf<"ObjectExpression">).properties.every((property) => {
    const key = propertyName(property, TYPE_AND_PARENS);
    if (key === undefined || key === "__proto__" || property.type !== "Property") return false;
    if (property.kind !== "init" || property.method) return false;
    const value = unwrapExpression(property.value, TYPE_AND_PARENS);
    return value.type === "Literal" && !("regex" in value);
  });
}

function templateMemberEffect(member: LintNode): "write" | "invoke" | undefined {
  let node = member;
  for (let parent = node.parent; parent; parent = node.parent) {
    switch (parent.type) {
      case "AssignmentExpression":
      case "AssignmentPattern":
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node ? "write" : undefined;
      case "UpdateExpression":
        return "write";
      case "UnaryExpression":
        return parent.operator === "delete" ? "write" : undefined;
      case "CallExpression":
        return parent.callee === node ? "invoke" : undefined;
      case "TaggedTemplateExpression":
        return parent.tag === node ? "invoke" : undefined;
      case "VExpressionContainer":
        return parent.parent.type === "VAttribute" && parent.parent.key.name.name === "model"
          ? "write"
          : undefined;
      case "Property":
        if (parent.parent?.type !== "ObjectPattern" || parent.value !== node) return;
        break;
      case "ArrayPattern":
      case "ObjectPattern":
      case "RestElement":
        break;
      default:
        return;
    }
    node = parent;
  }
}

/** The `const` call a dynamic style binding reads, such as `const { style } = useScrollShadow(el)`. */
function styleCallOf(source: ScopeSource, node: LintNode | undefined): StyleCall | undefined {
  if (!node) return;
  let property: string | undefined;
  let target: LintNode = node;
  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier" &&
    node.object.type === "Identifier"
  ) {
    property = node.property.name;
    target = node.object;
  }
  if (target.type !== "Identifier") return;
  const name = target.name;
  const variable = referencedVariable(source, target);
  const definition = constDeclaration(variable);
  if (!variable || !definition) return;
  const declared = definition.init;
  const init = declared?.type === "AwaitExpression" ? declared.argument : declared;
  if (init?.type !== "CallExpression" || init.callee.type !== "Identifier") return;
  const id = definition.id;
  if (id.type === "ObjectPattern") {
    if (property) return;
    const entry = id.properties.find(
      (item) =>
        item.type === "Property" && item.value.type === "Identifier" && item.value.name === name,
    );
    if (entry?.type !== "Property" || entry.computed || entry.key.type !== "Identifier") return;
    property = entry.key.name;
  } else if (id.type !== "Identifier") return;
  const callee = findVariable(variable.scope, init.callee.name);
  if (!callee) return { callee: init.callee.name, property };
  if (callee.defs.length !== 1) return;
  const [imported] = callee.defs;
  if (imported.type !== "ImportBinding" || imported.node.type !== "ImportSpecifier") return;
  const { imported: importedName } = imported.node;
  // vue-eslint-parser types an import source as any literal; it is always a string.
  const from =
    imported.parent?.type === "ImportDeclaration" ? imported.parent.source.value : undefined;
  return {
    callee: importedName.type === "Identifier" ? importedName.name : importedName.value,
    source: typeof from === "string" ? from : undefined,
    property,
  };
}

/** Runs `lint` while recording each report's data, then attaches it to the matching message. */
export function recordingReports(
  nuxt: NuxtProjectInfo | undefined,
  lint: () => Linter.LintMessage[],
): Linter.LintMessage[] {
  const reports = new Map<string, RecordedReport[]>();
  recordingRun = { reports, nuxt };
  try {
    const messages = lint();
    for (const message of messages) {
      const report = reports
        .get(reportKey(message.ruleId ?? "", message.line, message.column))
        ?.shift();
      if (report) recordedReports.set(message, report);
    }
    return messages;
  } finally {
    recordingRun = undefined;
  }
}

function stringValue(node: LintNode | undefined): string | undefined {
  switch (node?.type) {
    case "Literal":
    case "VLiteral":
    case "JSXText":
    case "VText":
      return typeof node.value === "string" ? node.value : undefined;
    case "TemplateLiteral":
      return node.quasis.map(({ value }) => value.cooked ?? "").join(" ");
    default:
      return undefined;
  }
}

const themeVariable = /^var\(\s*--[\w-]+\s*\)$/i;
const interpolation = "\ufffc";

/**
 * Whether the value reported for `property` reads runtime data. The Rule reports the value node of
 * an object entry, or the whole CSS string, whose declaration for `property` holds the expression.
 */
function isExemptInlineStyle(
  source: ScopeSource,
  node: LintNode | undefined,
  property: string,
): boolean {
  if (!node) return false;
  const budget = { remaining: 128 };
  const value = resolveStyleBinding(source, node, budget);
  if (!value) return node.parent?.type === "Property";
  if (value.type !== "TemplateLiteral" && value.type !== "Literal" && value.type !== "VLiteral")
    return !isConstantValue(source, value, budget);
  const text =
    value.type === "TemplateLiteral"
      ? value.quasis
          .map(({ value: part }, index) => {
            const expression = value.expressions.at(index);
            if (!expression) return part.cooked ?? "";
            const resolved = resolveStyleBinding(source, expression, budget);
            const replacement =
              resolved?.type === "Literal"
                ? String(resolved.value)
                : resolved && isConstantValue(source, resolved, budget)
                  ? "_"
                  : interpolation;
            return (part.cooked ?? "") + replacement;
          })
          .join("")
      : value.value;
  if (typeof text !== "string") return false;
  const exempt = (text: string) => text.includes(interpolation) || themeVariable.test(text.trim());
  if (node.parent?.type === "Property") return exempt(text);
  if (!text.includes(":")) return exempt(text);
  try {
    const declarations = parseCss(text).nodes.filter(
      (entry): entry is Declaration =>
        entry.type === "decl" && entry.prop.toLowerCase() === property.toLowerCase(),
    );
    return declarations.length > 0 && declarations.every((entry) => exempt(entry.value));
  } catch {
    return false;
  }
}

// Where an element sits and how large it is comes from measurement or state, so no theme value
// stands in for the key, whatever the value says.
const geometryProperties = new Set([
  "left",
  "top",
  "right",
  "bottom",
  "inset",
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "transform",
  "translate",
  "scale",
  "rotate",
  "transform-origin",
  "grid-column",
  "grid-row",
  "grid-area",
  "grid-template-columns",
  "grid-template-rows",
  "animation-delay",
  "animation-duration",
  "transition-delay",
  "transition-duration",
]);

const vueComputedSource = /^(?:vue|@vue\/(?:reactivity|runtime-core|runtime-dom))$/;

function isVueComputed(
  source: ScopeSource,
  callee: LintNode & { type: "Identifier" },
  nuxt: NuxtProjectInfo | undefined,
): boolean {
  const isVueAutoImport = (name: string) => {
    if (!nuxt?.autoImportsAuthoritative || nuxt.autoImportHasResolver) return false;
    const entry = nuxt.runtimeAutoImportEntries?.find((entry) => (entry.as ?? entry.name) === name);
    return (
      !!entry && !entry.type && entry.name === "computed" && vueComputedSource.test(entry.from)
    );
  };
  const variable = referencedVariable(source, callee);
  if (!variable) {
    return !!nuxt?.autoImportEnabled && isVueAutoImport(callee.name);
  }
  if (variable.defs.length !== 1) return false;
  const [binding] = variable.defs;
  if (
    binding.type !== "ImportBinding" ||
    binding.node.type !== "ImportSpecifier" ||
    ("importKind" in binding.node && binding.node.importKind === "type") ||
    binding.parent?.type !== "ImportDeclaration" ||
    ("importKind" in binding.parent && binding.parent.importKind === "type")
  )
    return false;
  const { imported } = binding.node;
  const name = imported.type === "Identifier" ? imported.name : imported.value;
  const from = binding.parent.source.value;
  return (
    typeof from === "string" &&
    (from === "#imports"
      ? isVueAutoImport(name)
      : name === "computed" && vueComputedSource.test(from))
  );
}

function isGeometryBinding(
  source: ScopeSource,
  node: LintNode | undefined,
  nuxt: NuxtProjectInfo | undefined,
  denied: (property: string) => boolean,
): boolean {
  if (node?.type !== "Identifier") return false;
  const budget = { remaining: 128 };
  const call = resolveStyleBinding(source, node, budget);
  if (
    call?.type !== "CallExpression" ||
    call.callee.type !== "Identifier" ||
    !isVueComputed(source, call.callee, nuxt)
  )
    return false;
  const getter = call.arguments.at(0);
  if (
    !getter ||
    (getter.type !== "ArrowFunctionExpression" && getter.type !== "FunctionExpression")
  )
    return false;
  if (getter.async || (getter.type === "FunctionExpression" && getter.generator)) return false;
  const body = getter.body;
  if (!body) return false;
  let returned: LintNode | null | undefined = body;
  if (body.type === "BlockStatement") {
    const statements = (body as NodeOf<"BlockStatement">).body;
    const last = statements.at(-1);
    if (last?.type !== "ReturnStatement") return false;
    if (statements.slice(0, -1).some((statement) => statement.type !== "VariableDeclaration"))
      return false;
    returned = last.argument;
  }
  const object = returned && unwrapExpression(returned as Node, TYPE_AND_PARENS);
  if (object?.type !== "ObjectExpression") return false;
  return (
    object.properties.length > 0 &&
    object.properties.every((entry) => {
      if (entry.type !== "Property" || entry.computed || entry.kind !== "init" || entry.method)
        return false;
      const property = propertyName(entry)?.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
      return (
        property !== undefined &&
        geometryProperties.has(property) &&
        !denied(property) &&
        !isConstantValue(source, entry.value, budget)
      );
    }) &&
    budget.remaining > 0
  );
}

function resolveStyleBinding(
  source: ScopeSource,
  node: LintNode,
  budget: { remaining: number },
): LintNode | undefined {
  while (budget.remaining-- > 0) {
    switch (node.type) {
      case "TSAsExpression":
      case "TSNonNullExpression":
      case "TSSatisfiesExpression":
      case "TSTypeAssertion":
      case "ParenthesizedExpression":
        node = node.expression;
        break;
      case "Identifier": {
        const declaration = constDeclaration(referencedVariable(source, node));
        if (declaration?.id.type !== "Identifier" || !declaration.init) return;
        node = declaration.init;
        break;
      }
      case "MemberExpression": {
        const member = node as NodeOf<"MemberExpression">;
        const key = memberName(member, TYPE_AND_PARENS);
        if (key === undefined || key === "__proto__") return node;
        const object = unwrapExpression(member.object, TYPE_AND_PARENS);
        let literal: LintNode | undefined;
        if (object.type === "Identifier") {
          const variable = referencedVariable(source, object);
          const declaration = constDeclaration(variable);
          if (
            !variable ||
            declaration?.id.type !== "Identifier" ||
            !declaration.init ||
            variable.references.some(
              (ref) =>
                ref.identifier !== declaration.id &&
                ref.identifier !== object &&
                ref.isValueReference !== false,
            )
          )
            return node;
          const initializer = unwrapExpression(declaration.init as Node, TYPE_AND_PARENS);
          if (templateCanMutate(source, variable, object.name, initializer, key)) return node;
          literal = initializer;
        } else {
          literal = resolveStyleBinding(source, object, budget);
        }
        const entry = objectEntry(literal, key);
        if (!entry) return node;
        node = entry;
        break;
      }
      default:
        return node;
    }
  }
}

function objectEntry(node: LintNode | undefined, key: string): LintNode | undefined {
  if (node?.type !== "ObjectExpression") return;
  for (const property of (node as NodeOf<"ObjectExpression">).properties.toReversed()) {
    const name = propertyName(property, TYPE_AND_PARENS);
    if (name === undefined) return;
    if (name === key && property.type === "Property")
      return property.kind === "init" && !property.method ? property.value : undefined;
  }
}

function isConstantValue(
  source: ScopeSource,
  value: LintNode,
  budget: { remaining: number },
): boolean {
  const node = resolveStyleBinding(source, value, budget);
  if (!node) return false;
  const constant = (child: LintNode) => isConstantValue(source, child, budget);
  switch (node.type) {
    case "Literal":
    case "VLiteral":
      return true;
    case "UnaryExpression":
      return constant(node.argument);
    case "BinaryExpression":
    case "LogicalExpression":
      return constant(node.left) && constant(node.right);
    case "ConditionalExpression":
      return constant(node.test) && constant(node.consequent) && constant(node.alternate);
    case "TemplateLiteral":
      return node.expressions.every(constant);
    default:
      return false;
  }
}

function arbitraryValueKind(data: Record<string, unknown>): RecordedReport["arbitraryValueKind"] {
  if (typeof data.replacement !== "string") return;
  if (data.replacement) return "arbitraryValueWithScale";
  return data.suggestions ? "arbitraryValueNearScale" : "arbitraryValue";
}

function inlineStyleDeny(options: unknown) {
  const config = options as
    | { deny?: string[]; contracts?: { pattern: string; deny?: string[] }[] }
    | undefined;
  const normalize = (property: string) =>
    property.startsWith("--")
      ? property
      : property.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
  const compile = (deny: string[] | undefined) =>
    (deny ?? []).map(
      (property) => new RegExp(`^${normalize(property).split("*").map(escapeRegExp).join(".*")}$`),
    );
  const baseline = compile(config?.deny);
  const contracts: { pattern: RegExp; deny: RegExp[] }[] = [];
  try {
    for (const contract of config?.contracts ?? [])
      contracts.push({
        pattern: new RegExp(contract.pattern),
        deny: contract.deny ? compile(contract.deny) : baseline,
      });
  } catch {
    return () => false;
  }
  return (component: unknown, property: string) => {
    const contract =
      typeof component === "string" && component
        ? contracts.findLast(({ pattern }) => pattern.test(component))
        : undefined;
    return (contract?.deny ?? baseline).some((pattern) => pattern.test(normalize(property)));
  };
}

function hasVocabularyPolicy(options: unknown): boolean {
  return (
    typeof options === "object" &&
    options !== null &&
    ("allow" in options || "deny" in options || "contracts" in options)
  );
}

function restyleLayoutBaseline(
  options: unknown,
): ((component: string) => RecordedReport["baselineRestylePolicy"]) | undefined {
  // Boundary: ESLint checked the options against the upstream Rule's schema before `create`.
  const config = options as { allow?: string[]; contracts?: { pattern: string }[] } | undefined;
  const baseline = config?.allow === undefined ? "default" : "configured";
  let patterns: RegExp[];
  try {
    patterns = (config?.contracts ?? []).map(({ pattern }) => new RegExp(pattern));
  } catch {
    return undefined;
  }
  return (component: string) =>
    patterns.some((pattern) => pattern.test(component)) ? undefined : baseline;
}
