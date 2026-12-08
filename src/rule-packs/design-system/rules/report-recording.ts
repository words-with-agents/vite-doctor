import type { Linter, SourceCode } from "eslint";
import { parse as parseCss, type Declaration } from "postcss";
import type { AST } from "vue-eslint-parser";
import {
  coercedPropertyKey,
  memberName,
  type Node,
  type NodeOf,
  propertyName,
  TYPE_AND_PARENS,
  TYPE_PARENS_CHAIN,
  unwrapExpression,
} from "../../../core/ast.js";
import { escapeRegExp } from "../../../core/internal/utils.js";
import type { StyleCall } from "./nuxt-ui.js";
import type { LintNode } from "./shadcn-lint.js";
import { parseRgb } from "./paint.js";
import { svgPaintsOf, type SvgPaintEvidence } from "./svg-paint.js";

export type ShadcnPlugin = NonNullable<Linter.Config["plugins"]>[string];

// The data each finding was reported with, such as its `className`. A custom `message` or settings
// note replaces the text the data could be read back from, so it is recorded at report time.
export type RecordedReport = {
  data: Record<string, unknown>;
  /** Finding identity, including dynamic styles whose wording upstream customized. */
  messageKind?: string;
  arbitraryValueKind?: "arbitraryValue" | "arbitraryValueWithScale" | "arbitraryValueNearScale";
  defaultArbitraryPolicy: boolean;
  defaultRawColorPolicy: boolean;
  baselineRestylePolicy?: "default" | "configured";
  exemptInlineStyle: boolean;
  /** The finding sits in the option of a light, dark, or system theme picker. */
  themePreview: boolean;
  /** The whole class string a raw palette class was found in. */
  classList?: string;
  classArray?: string;
  /** Static classes on a native element eligible for the unpainted-border check. */
  elementClasses?: string[];
  paintClasses?: string[];
  /** Static classes of each enclosing element, nearest first; `undefined` ends the list at one that binds its classes or is a component. */
  ancestorClasses?: Array<string[] | undefined>;
  svgPaints?: SvgPaintEvidence;
  styleCall?: StyleCall;
};
export const recordedReports = new WeakMap<Linter.LintMessage, RecordedReport>();
let reports: Map<string, RecordedReport[]> | undefined;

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
            const defaultRawColorPolicy =
              name === "no-raw-colors" && !hasVocabularyPolicy(context.options[0]);
            const layoutBaseline =
              name === "no-restyle" ? restyleLayoutBaseline(context.options[0]) : undefined;
            const deniesProperty =
              name === "no-inline-styles" ? inlineStyleDeny(context.options[0]) : undefined;
            // Boundary: ESLint's scope types name ESTree nodes; these scopes hold the parser's nodes.
            const source = context.sourceCode as ScopeSource;
            let styleAttribute: StyleAttribute | undefined;
            const recording = Object.create(context, {
              sourceCode: {
                value:
                  name === "no-inline-styles"
                    ? trackingVueStyleAttribute(
                        // Boundary: a JavaScript Rule's context holds a JavaScript SourceCode.
                        context.sourceCode as SourceCode,
                        (attribute) => (styleAttribute = attribute),
                      )
                    : context.sourceCode,
              },
              report: {
                // Boundary: the upstream Rule hands ESLint's report descriptor, typed here by the
                // fields read.
                value(descriptor: ReportDescriptor) {
                  const loc = descriptor.loc ?? descriptor.node?.loc;
                  const start = loc && ("start" in loc ? loc.start : loc);
                  if (reports && start) {
                    const key = reportKey(ruleId, start.line, start.column + 1);
                    const data = descriptor.data ?? {};
                    const messageKind =
                      descriptor.messageId ??
                      (name === "no-inline-styles" &&
                      typeof data.component === "string" &&
                      !Object.hasOwn(data, "property")
                        ? "dynamicStyle"
                        : undefined);
                    const recordsClasses =
                      name === "no-raw-colors" &&
                      typeof data.className === "string" &&
                      (!descriptor.messageId || descriptor.messageId.startsWith("paletteClass"));
                    const report: RecordedReport = {
                      data,
                      messageKind,
                      arbitraryValueKind:
                        name === "no-arbitrary-values" ? arbitraryValueKind(data) : undefined,
                      defaultArbitraryPolicy,
                      defaultRawColorPolicy,
                      baselineRestylePolicy:
                        descriptor.messageId === "layoutClassClosed" &&
                        typeof data.component === "string"
                          ? layoutBaseline?.(data.component)
                          : undefined,
                      exemptInlineStyle:
                        deniesProperty !== undefined &&
                        typeof data.property === "string" &&
                        !deniesProperty(data.component, data.property) &&
                        (data.property.startsWith("--")
                          ? isTransparent(descriptor.node, data.property)
                          : receivesSvgStyle(styleAttribute) ||
                            isExemptInlineStyle(
                              source,
                              descriptor.node,
                              data.property,
                              styleAttribute,
                            )),
                      themePreview: defaultArbitraryPolicy && previewsTheme(descriptor.node),
                      classList: recordsClasses ? stringValue(descriptor.node) : undefined,
                      classArray: recordsClasses ? vueClassArray(descriptor.node) : undefined,
                      elementClasses: recordsClasses ? elementClasses(descriptor.node) : undefined,
                      paintClasses:
                        recordsClasses && defaultRawColorPolicy
                          ? paintClasses(descriptor.node)
                          : undefined,
                      ancestorClasses:
                        recordsClasses && defaultRawColorPolicy
                          ? ancestorClasses(descriptor.node)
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
                        name === "no-inline-styles" && messageKind === "dynamicStyle"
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
            const visitors = rule.create(recording);
            if (name === "no-inline-styles") {
              for (const selector of ["JSXAttribute", "JSXSpreadAttribute"]) {
                const visit = visitors[selector];
                if (!visit) continue;
                visitors[selector] = (node) => {
                  styleAttribute = node as unknown as StyleAttribute;
                  try {
                    visit(node);
                  } finally {
                    styleAttribute = undefined;
                  }
                };
              }
            }
            return visitors;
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
export function recordingReports(lint: () => Linter.LintMessage[]): Linter.LintMessage[] {
  reports = new Map();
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
    reports = undefined;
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
    case "TemplateElement":
      return node.parent?.type === "TemplateLiteral" && !node.parent.expressions.length
        ? (node.value.cooked ?? undefined)
        : undefined;
    default:
      return undefined;
  }
}

const plainHtmlContainer =
  /^(?:a|article|aside|div|footer|header|li|main|nav|ol|p|section|span|ul)$/;

function startTagOf(node: LintNode | undefined) {
  let tag = node?.parent;
  while (tag && tag.type !== "VStartTag") tag = tag.parent;
  return tag?.type === "VStartTag" ? tag : undefined;
}

/** The static classes of an element, or undefined when its classes or styles may bind at runtime. */
function staticClasses(tag: AST.VStartTag, branch?: AST.VDirective): string[] | undefined {
  const classes: string[] = [];
  for (const attribute of tag.attributes) {
    if (attribute === branch) continue;
    if (attribute.directive) {
      const name = attribute.key.argument;
      if (
        attribute.key.name.name === "bind" &&
        (!name || name.type !== "VIdentifier" || /^(?:class|style|is)$/i.test(name.name))
      )
        return undefined;
    } else if (attribute.key.name === "style" || attribute.key.name === "is") return undefined;
    else if (attribute.key.name === "class" && attribute.value)
      classes.push(...attribute.value.value.split(/\s+/));
  }
  return classes.filter(Boolean);
}

const paintContainer =
  /^(?:a|article|aside|b|blockquote|button|caption|code|dd|details|div|dl|dt|em|fieldset|figcaption|figure|footer|form|h[1-6]|header|i|label|legend|li|main|mark|nav|ol|p|pre|section|small|span|strong|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/;

function isPaintContainer(element: AST.VElement): boolean {
  return (
    element.namespace === "http://www.w3.org/1999/xhtml" && paintContainer.test(element.rawName)
  );
}

function paintClasses(reportNode: LintNode | undefined): string[] | undefined {
  const node =
    reportNode?.type === "TemplateElement" ? (reportNode.parent ?? undefined) : reportNode;
  if (node?.parent?.type === "JSXAttribute") {
    const attribute = node.parent;
    const tag = attribute.parent;
    if (
      tag?.type !== "JSXOpeningElement" ||
      tag.name.type !== "JSXIdentifier" ||
      !paintContainer.test(tag.name.name) ||
      attribute.name.type !== "JSXIdentifier" ||
      !/^(?:class|className)$/.test(attribute.name.name) ||
      tag.attributes.some(
        (other) =>
          other !== attribute &&
          (other.type === "JSXSpreadAttribute" ||
            (other.name.type === "JSXIdentifier" &&
              /^(?:class|className|style|is)$/.test(other.name.name))),
      )
    )
      return undefined;
    return stringValue(node)?.split(/\s+/).filter(Boolean);
  }
  const tag = startTagOf(node);
  if (!tag || !isPaintContainer(tag.parent)) return undefined;
  if (node?.type === "VLiteral") return staticClasses(tag);
  if (node?.type !== "Literal" && !(node?.type === "TemplateLiteral" && !node.expressions.length))
    return undefined;
  let branch: LintNode = node;
  while (branch.parent?.type === "ConditionalExpression") {
    if (branch.parent.test === branch) return undefined;
    branch = branch.parent;
  }
  const expression = branch.parent;
  if (expression?.type !== "VExpressionContainer") return undefined;
  const attribute = expression.parent;
  if (
    attribute.type !== "VAttribute" ||
    attribute.key.name.name !== "bind" ||
    attribute.key.argument?.type !== "VIdentifier" ||
    attribute.key.argument.name !== "class"
  )
    return undefined;
  const siblings = staticClasses(tag, attribute);
  return siblings && [...siblings, ...(stringValue(node) ?? "").split(/\s+/).filter(Boolean)];
}

function elementClasses(node: LintNode | undefined): string[] | undefined {
  const tag = startTagOf(node);
  if (
    !tag ||
    tag.parent.namespace !== "http://www.w3.org/1999/xhtml" ||
    !plainHtmlContainer.test(tag.parent.rawName)
  )
    return undefined;
  return staticClasses(tag);
}

function ancestorClasses(node: LintNode | undefined): Array<string[] | undefined> | undefined {
  const tag = startTagOf(node);
  if (!tag) return undefined;
  const chain: Array<string[] | undefined> = [];
  for (let element = tag.parent.parent; element.type === "VElement"; element = element.parent) {
    const classes = isPaintContainer(element) ? staticClasses(element.startTag) : undefined;
    chain.push(classes);
    if (!classes) break;
  }
  return chain;
}

function vueClassArray(reportNode: LintNode | undefined): string | undefined {
  const node = reportNode?.type === "TemplateElement" ? reportNode.parent : reportNode;
  const array = node?.parent;
  if (
    (node?.type !== "Literal" &&
      !(node?.type === "TemplateLiteral" && node.expressions.length === 0)) ||
    array?.type !== "ArrayExpression" ||
    array.parent?.type !== "VExpressionContainer"
  )
    return undefined;
  const directive = array.parent.parent;
  if (
    directive.type !== "VAttribute" ||
    directive.key.name.name !== "bind" ||
    directive.key.argument?.type !== "VIdentifier" ||
    directive.key.argument.name !== "class"
  )
    return undefined;
  return array.elements
    .map((entry) =>
      entry?.type === "Literal" || (entry?.type === "TemplateLiteral" && !entry.expressions.length)
        ? stringValue(entry)
        : undefined,
    )
    .join(" ");
}

const themeVariable = /^var\(\s*--[\w-]+\s*\)$/i;
// `top: calc(var(--sticky-fold) + 1rem)` and `calc(100% * (3 / 24))` are arithmetic over a theme
// variable or over the element's own box, which no class holds.
const layoutMath = /^(?:(?:calc|min|max|clamp)\(.*\bvar\(\s*--.*|calc\([\d.%\s()*/+-]*)\)$/is;
const cssComment = /\/\*.*?\*\//gs;
const cssStringOrComment = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*.*?\*\//gs;
const interpolation = "\ufffc";

/**
 * Whether the value reported for `property` reads runtime data. The Rule reports the value node of
 * an object entry, or the whole CSS string, whose declaration for `property` holds the expression.
 */
function isExemptInlineStyle(
  source: ScopeSource,
  node: LintNode | undefined,
  property: string,
  attribute: StyleAttribute | undefined,
): boolean {
  if (!node) return false;
  if (besideRuntimeKey(source, attribute, node, property)) return true;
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
  if (
    value.type === "TemplateLiteral" &&
    text
      .replace(cssStringOrComment, (token) => (token.startsWith("/*") ? " " : token))
      .includes(interpolation)
  )
    return true;
  const exempt = (text: string) => {
    const value = text.replace(cssComment, " ").trim();
    return themeVariable.test(value) || layoutMath.test(value);
  };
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

// A custom property set to `#0000` or `transparent` paints nothing, so it cannot clash with a theme.
function isTransparent(node: LintNode | undefined, property: string): boolean {
  const text = stringValue(node);
  if (text === undefined) return false;
  let values = [text];
  if (node?.parent?.type !== "Property" && text.includes(":")) {
    try {
      values = parseCss(text)
        .nodes.filter(
          (entry): entry is Declaration => entry.type === "decl" && entry.prop === property,
        )
        .map((entry) => entry.value);
    } catch {
      return false;
    }
  }
  return (
    values.length > 0 &&
    values.every((value) => parseRgb(value.replace(/\/\*[\s\S]*?\*\//g, " "))?.[3] === 0)
  );
}

const svgNamespace = "http://www.w3.org/2000/svg";

function staticAttribute(element: AST.VElement, name: string): string | undefined {
  for (const attribute of element.startTag.attributes) {
    if (!attribute.directive && attribute.key.name === name) return attribute.value?.value;
  }
  return undefined;
}

function previewsTheme(node: LintNode | undefined): boolean {
  const isRadioOption = (child: AST.VElement["children"][number]): child is AST.VElement =>
    child.type === "VElement" &&
    (/^radio-?group-?item$/i.test(child.rawName) ||
      (child.rawName === "input" && staticAttribute(child, "type")?.toLowerCase() === "radio"));
  let branch: AST.VElement | undefined;
  for (let current = (node as AST.Node | undefined)?.parent; current; current = current.parent) {
    if (current.type !== "VElement") continue;
    if (/^(?:button|a|input|select|textarea|radio-?group-?item)$/i.test(current.rawName))
      return false;
    if (/^label$/i.test(current.rawName)) {
      const options = current.children.filter(isRadioOption);
      if (!branch || options.length !== 1) return false;
      const [option] = options;
      const target = staticAttribute(current, "for");
      return (
        (target === undefined || target === staticAttribute(option, "id")) &&
        ["light", "dark", "system"].includes(staticAttribute(option, "value") ?? "")
      );
    }
    branch = current;
  }
  return false;
}

// What an `<svg>` draws is part of the drawing, such as a polygon's `fill` or a gradient sheet's
// `position`, so no class or theme value stands in for it. The HTML inside a `<foreignObject>`
// has the HTML namespace and is still checked.
function receivesSvgStyle(attribute: StyleAttribute | undefined): boolean {
  return attribute?.type === "VAttribute" && attribute.parent.parent.namespace === svgNamespace;
}

type StyleAttribute =
  | AST.VAttribute
  | AST.VDirective
  | NodeOf<"JSXAttribute" | "JSXSpreadAttribute">;

/**
 * The Rule reports a bound style object where it is written, which may be in `<script setup>`
 * far from the element that receives it. Track the attribute the Rule visits when it reports.
 */
function trackingVueStyleAttribute(
  sourceCode: SourceCode,
  visiting: (attribute: StyleAttribute | undefined) => void,
): SourceCode {
  const services = sourceCode.parserServices as {
    defineTemplateBodyVisitor?: (template: Record<string, unknown>, script?: unknown) => unknown;
  };
  const define = services.defineTemplateBodyVisitor;
  if (typeof define !== "function") return sourceCode;
  // The proxies wrap an empty object so the traps need not honor frozen properties of the originals.
  const trackedServices = new Proxy(Object.create(services), {
    get: (_, key) =>
      key === "defineTemplateBodyVisitor"
        ? (template: Record<string, (node: LintNode) => void>, script?: unknown) =>
            define.call(
              services,
              Object.fromEntries(
                Object.entries(template).map(([selector, visit]) => [
                  selector,
                  (node: LintNode) => {
                    visiting(node.type === "VAttribute" ? node : undefined);
                    try {
                      visit(node);
                    } finally {
                      visiting(undefined);
                    }
                  },
                ]),
              ),
              script,
            )
        : Reflect.get(services, key),
  });
  return new Proxy(Object.create(sourceCode), {
    get(_, key) {
      if (key === "parserServices") return trackedServices;
      const value = Reflect.get(sourceCode, key, sourceCode);
      return typeof value === "function" ? value.bind(sourceCode) : value;
    },
  });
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

function boundStyle(
  source: ScopeSource,
  attribute: StyleAttribute,
  budget: { remaining: number },
): LintNode | undefined {
  let spread: LintNode;
  if (attribute.type === "VAttribute") {
    if (!attribute.directive || attribute.key.name.name !== "bind" || !attribute.value?.expression)
      return;
    const argument = attribute.key.argument;
    if (argument)
      return argument.type === "VIdentifier" && argument.name === "style"
        ? attribute.value.expression
        : undefined;
    spread = attribute.value.expression;
  } else if (attribute.type === "JSXAttribute") {
    return attribute.name.type === "JSXIdentifier" &&
      attribute.name.name === "style" &&
      attribute.value?.type === "JSXExpressionContainer" &&
      attribute.value.expression.type !== "JSXEmptyExpression"
      ? attribute.value.expression
      : undefined;
  } else {
    spread = attribute.argument;
  }
  const resolved = resolveStyleBinding(source, spread, budget);
  if (resolved?.type === "ObjectExpression")
    return styleObjectEntries(source, resolved, budget).values.get("style");
}

function styleObjectEntries(
  source: ScopeSource,
  object: LintNode & { type: "ObjectExpression" },
  budget: { remaining: number },
) {
  const values = new Map<string | LintNode, LintNode>();
  let runtimeKey = false;
  const collect = (object: LintNode & { type: "ObjectExpression" }) => {
    for (const entry of object.properties) {
      if (entry.type === "SpreadElement") {
        const spread = resolveStyleBinding(source, entry.argument, budget);
        if (spread?.type === "ObjectExpression") collect(spread);
        else if (!spread || !isConstantValue(source, spread, budget)) runtimeKey = true;
      } else if (entry.type === "Property") {
        const key =
          coercedPropertyKey(entry.key as Node, entry.computed, TYPE_AND_PARENS) ??
          (entry.computed
            ? coercedPropertyKey(
                resolveStyleBinding(source, entry.key, budget) as Node | undefined,
                true,
              )
            : undefined);
        if (key === undefined && !isConstantValue(source, entry.key, budget)) runtimeKey = true;
        values.set(key ?? entry.key, entry.value);
      } else {
        runtimeKey = true;
      }
    }
  };
  collect(object);
  return { values, runtimeKey };
}

function besideRuntimeKey(
  source: ScopeSource,
  attribute: StyleAttribute | undefined,
  node: LintNode,
  property: string,
): boolean {
  if (node.parent?.type !== "Property") return false;
  const budget = { remaining: 128 };
  const matches = (expression: LintNode): boolean | undefined => {
    const resolved = resolveStyleBinding(source, expression, budget);
    if (resolved?.type === "ConditionalExpression")
      return matches(resolved.consequent) ?? matches(resolved.alternate);
    if (resolved?.type === "LogicalExpression")
      return (
        matches(resolved.right) ?? (resolved.operator !== "&&" ? matches(resolved.left) : undefined)
      );
    if (resolved?.type !== "ObjectExpression") return;
    const entries = styleObjectEntries(source, resolved, budget);
    if (entries.values.get(property) !== node) return;
    if (entries.runtimeKey) return true;
    for (const value of entries.values.values()) {
      if (value !== node && !isConstantValue(source, value, budget)) return true;
    }
    return false;
  };
  const binding = attribute && boundStyle(source, attribute, budget);
  const result = binding && matches(binding);
  if (result !== undefined) return result;
  const object = node.parent.parent;
  return object?.type === "ObjectExpression" && matches(object) === true;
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
