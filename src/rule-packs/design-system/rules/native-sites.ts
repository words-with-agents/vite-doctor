import {
  propertyName,
  TYPE_AND_PARENS,
  unwrapExpression,
  walk,
  type Node,
} from "../../../core/ast.js";
import type {
  RuleContext,
  SourceRange,
  TemplateAstNode,
  TemplateDirectiveNode,
  TemplateElementNode,
  TemplateExpressionNode,
} from "../../../core/index.js";
import { lineColumnAt } from "../../../core/internal/line-index.js";
import {
  parseTemplateExpression,
  TemplateNodeType,
  walkTemplate,
} from "../../../core/internal/template.js";

const defaultMergeFunctions = ["cn", "cx", "clsx", "cva", "tv", "twMerge", "twJoin", "classNames"];
const defaultVariantFunctions = ["cva", "tv"];

export interface NativeSettings {
  mergeFunctions?: readonly string[];
  variantFunctions?: readonly string[];
}

/** A piece of class text and where it sits in the file. */
export interface SiteString {
  value: string;
  start: number;
  end: number;
  /** The text differs from the source, as when an HTML entity or an escape spells a character. */
  decoded: boolean;
}

export interface StyleEntry {
  property: string;
  /** The value when it is a string or number written in the source, otherwise null. */
  value: string | null;
  start: number;
  end: number;
}

type SiteKind = "class" | "style" | "paint" | "helper";

export interface NativeSite {
  kind: SiteKind;
  /** The attribute that holds the site, such as `className`, `:class` as `class`, `style`, or `fill`. */
  attribute: string | null;
  /** The element's tag as written, or null outside markup. */
  element: string | null;
  /** Whether the element is a component rather than a native tag. */
  component: boolean;
  /** The dotted helper name for a call site. */
  helper: string | null;
  /** Class text in source order. For a variant helper, the text of every variant and slot. */
  strings: SiteString[];
  /** Expressions whose classes the host cannot read, such as an identifier or an unknown call. */
  unresolved: Array<{ start: number; end: number }>;
  /** A `style` attribute or binding's properties; undefined when the style is not an object or text. */
  style?: StyleEntry[];
  /** A paint attribute's static value. */
  paint?: SiteString;
  start: number;
  end: number;
  range: SourceRange;
}

interface NativeSuppressions {
  /** Whether an `eslint-disable` comment turns the Rule off at the offset. */
  isSuppressed(rule: string, offset: number): boolean;
  /** An `eslint` comment can change a Rule's options, which the host does not read. */
  hasInlineConfig: boolean;
}

export interface NativeSites {
  sites: NativeSite[];
  suppressions: NativeSuppressions;
}

const classAttribute = /^(class:list|(?!data-|aria-)[^:]*class(name)?s?)$/i;
const paintAttribute = /^(?:fill|stroke|color|stop-?color|flood-?color|lighting-?color)$/i;

function isClassAttribute(name: string): boolean {
  return classAttribute.test(name);
}

function isPaintAttribute(name: string): boolean {
  return paintAttribute.test(name);
}

/** Every class, style, and paint site of the file, read from Doctor's own script and template ASTs. */
export function nativeSitesFor(ctx: RuleContext, settings: NativeSettings = {}): NativeSites {
  const key = `design-system:native-sites:${ctx.file.path}:${ctx.file.hash}:${JSON.stringify(settings)}`;
  const cached = ctx.cache.get<NativeSites>(key);
  if (cached) return cached;
  const read = new SiteReader(ctx, settings);
  const sites = read.run();
  ctx.cache.set(key, sites);
  return sites;
}

interface Collected {
  strings: SiteString[];
  unresolved: Array<{ start: number; end: number }>;
}

class SiteReader {
  readonly #ctx: RuleContext;
  readonly #helpers: ReadonlySet<string>;
  readonly #variantHelpers: ReadonlySet<string>;
  readonly #consumed = new Set<Node>();
  readonly #sites: NativeSite[] = [];
  readonly #comments: Array<{ value: string; start: number; end: number; block: boolean }> = [];

  constructor(ctx: RuleContext, settings: NativeSettings) {
    this.#ctx = ctx;
    this.#variantHelpers = new Set([
      ...defaultVariantFunctions,
      ...(settings.variantFunctions ?? []),
    ]);
    this.#helpers = new Set([
      ...defaultMergeFunctions,
      ...(settings.mergeFunctions ?? []),
      ...this.#variantHelpers,
    ]);
  }

  run(): NativeSites {
    const { file } = this.#ctx;
    const program = file.scriptAst;
    if (program) {
      for (const comment of program.comments)
        this.#comments.push({
          value: comment.value,
          start: comment.start,
          end: comment.end,
          block: comment.type === "Block",
        });
      this.#readScript(program);
    }
    if (file.templateAst) this.#readTemplate(file.templateAst);
    this.#sites.sort((left, right) => left.start - right.start || left.end - right.end);
    return { sites: this.#sites, suppressions: suppressionsOf(file.text, this.#comments) };
  }

  #range(start: number, end: number): SourceRange {
    return this.#ctx.helpers.rangeFromOffsets(this.#ctx.file.path, this.#ctx.file.text, start, end);
  }

  #push(
    kind: SiteKind,
    node: { start: number; end: number },
    element: { tag: string; component: boolean } | null,
    extra: Partial<NativeSite> & { attribute: string | null },
  ) {
    this.#sites.push({
      kind,
      element: element?.tag ?? null,
      component: element?.component ?? false,
      helper: null,
      strings: [],
      unresolved: [],
      ...extra,
      start: node.start,
      end: node.end,
      range: this.#range(node.start, node.end),
    });
  }

  #readScript(program: Node) {
    walk(program, (node, parent) => {
      if (node.type === "JSXAttribute") {
        const opening = parent?.type === "JSXOpeningElement" ? parent : undefined;
        this.#readJsxAttribute(node, opening);
      } else if (node.type === "CallExpression") this.#readHelperCall(node);
    });
  }

  #readJsxAttribute(
    node: Extract<Node, { type: "JSXAttribute" }>,
    opening: Extract<Node, { type: "JSXOpeningElement" }> | undefined,
  ) {
    const name =
      node.name.type === "JSXNamespacedName"
        ? `${node.name.namespace.name}:${node.name.name.name}`
        : node.name.name;
    const element = opening ? jsxElement(opening.name) : null;
    const value =
      node.value?.type === "JSXExpressionContainer" ? node.value.expression : node.value;
    const expression = value?.type === "JSXEmptyExpression" ? null : (value ?? null);
    if (isClassAttribute(name)) {
      this.#push("class", node, element, {
        attribute: name,
        ...this.#collect(expression),
      });
    } else if (name === "style") {
      this.#push("style", node, element, {
        attribute: name,
        style: this.#styleOf(expression),
      });
    } else if (isPaintAttribute(name)) {
      this.#push("paint", node, element, {
        attribute: name,
        paint: this.#staticString(expression),
      });
    }
  }

  #readHelperCall(node: Extract<Node, { type: "CallExpression" }>) {
    if (this.#consumed.has(node)) return;
    const helper = dottedName(node.callee);
    if (!helper || !this.#helpers.has(helper)) return;
    this.#push("helper", node, null, { attribute: null, helper, ...this.#collect(node) });
  }

  #staticString(node: Node | null | undefined): SiteString | undefined {
    const value = unwrapExpression(node, TYPE_AND_PARENS);
    if (value?.type === "Literal" && typeof value.value === "string")
      return this.#string(value.value, value.start, value.end);
    if (value?.type === "TemplateLiteral" && !value.expressions.length && value.quasis[0])
      return this.#string(value.quasis[0].value.cooked ?? "", value.start, value.end);
    return undefined;
  }

  #string(value: string, start: number, end: number): SiteString {
    const raw = this.#ctx.file.text.slice(start, end);
    return { value, start, end, decoded: raw.slice(1, -1) !== value };
  }

  #styleOf(node: Node | null): StyleEntry[] | undefined {
    const value = unwrapExpression(node, TYPE_AND_PARENS);
    if (value?.type === "ObjectExpression") {
      const entries: StyleEntry[] = [];
      for (const property of value.properties) {
        if (property.type !== "Property") return undefined;
        const name = propertyName(property);
        if (name === undefined) return undefined;
        const text = this.#staticString(property.value);
        const literal =
          property.value.type === "Literal" && typeof property.value.value === "number"
            ? String(property.value.value)
            : undefined;
        entries.push({
          property: name,
          value: text?.value ?? literal ?? null,
          start: property.start,
          end: property.end,
        });
      }
      return entries;
    }
    const text = this.#staticString(value);
    return text ? styleTextEntries(text) : undefined;
  }

  /**
   * The class text of an expression. A helper call reads like `@shadcn/lint` does: every argument,
   * and for a variant helper every variant and slot. Identifiers are not followed, so they are
   * unresolved.
   */
  #collect(expression: Node | null): Collected {
    const out: Collected = { strings: [], unresolved: [] };
    if (expression) this.#visit(expression, expression, false, out);
    return out;
  }

  #unread(node: { start: number; end: number }, out: Collected) {
    if (!out.unresolved.some((item) => item.start === node.start && item.end === node.end))
      out.unresolved.push({ start: node.start, end: node.end });
  }

  #visit(node: Node | null | undefined, root: Node, valuesMode: boolean, out: Collected) {
    if (!node) return;
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string")
          out.strings.push(this.#string(node.value, node.start, node.end));
        return;
      case "TemplateLiteral":
        this.#visitTemplate(node, valuesMode, root, out);
        return;
      case "ConditionalExpression":
        this.#visit(node.consequent, root, valuesMode, out);
        this.#visit(node.alternate, root, valuesMode, out);
        return;
      case "LogicalExpression":
        if (node.operator !== "&&") this.#visit(node.left, root, valuesMode, out);
        this.#visit(node.right, root, valuesMode, out);
        return;
      case "ArrayExpression":
        for (const element of node.elements) this.#visit(element, root, valuesMode, out);
        return;
      case "NewExpression":
        if (node.callee.type === "Identifier" && node.callee.name === "Set") {
          for (const argument of node.arguments) this.#visit(argument, root, valuesMode, out);
          return;
        }
        this.#unread(node, out);
        return;
      case "ObjectExpression":
        for (const property of node.properties) {
          if (property.type !== "Property") {
            this.#unread(property, out);
            continue;
          }
          if (valuesMode) this.#visit(property.value, root, true, out);
          else {
            const key = propertyName(property);
            if (key === undefined) this.#unread(property, out);
            else out.strings.push(this.#keyString(property.key, key));
          }
        }
        return;
      case "CallExpression": {
        const callee = dottedName(node.callee);
        if (callee && this.#helpers.has(callee)) {
          this.#consumed.add(node);
          if (this.#variantHelpers.has(callee))
            for (const argument of node.arguments) this.#visitVariantConfig(argument, root, out);
          else for (const argument of node.arguments) this.#visit(argument, root, false, out);
          return;
        }
        this.#unread(node, out);
        return;
      }
      case "TSAsExpression":
      case "TSNonNullExpression":
      case "TSSatisfiesExpression":
      case "ParenthesizedExpression":
        this.#visit(node.expression, root, valuesMode, out);
        return;
      case "Identifier":
        if (node.name !== "undefined") this.#unread(node, out);
        return;
      default:
        this.#unread(node, out);
    }
  }

  #keyString(key: Node, value: string): SiteString {
    return this.#string(value, key.start, key.end);
  }

  #visitTemplate(
    node: Extract<Node, { type: "TemplateLiteral" }>,
    valuesMode: boolean,
    root: Node,
    out: Collected,
  ) {
    node.quasis.forEach((quasi, index) => {
      let text = quasi.value.cooked ?? "";
      if (index > 0 && !/^\s/.test(text)) text = text.replace(/^\S+/, "");
      if (index < node.expressions.length && !/\s$/.test(text))
        text = text.replace(/(?<!\S)\S+$/, "");
      if (text.trim())
        out.strings.push({ value: text, start: quasi.start, end: quasi.end, decoded: true });
    });
    node.expressions.forEach((expression, index) => {
      const before = node.quasis[index]?.value.cooked ?? "";
      const after = node.quasis[index + 1]?.value.cooked ?? "";
      if ((before !== "" && !/\s$/.test(before)) || (after !== "" && !/^\s/.test(after)))
        this.#unread(node, out);
      else this.#visit(expression, root, valuesMode, out);
    });
  }

  #visitVariantConfig(node: Node | undefined, root: Node, out: Collected) {
    if (!node) return;
    if (node.type !== "ObjectExpression") {
      this.#visit(node, root, true, out);
      return;
    }
    for (const property of node.properties) {
      if (property.type !== "Property") {
        this.#unread(property, out);
        continue;
      }
      switch (propertyName(property)) {
        case "base":
        case "slots":
        case "class":
        case "className":
        case "variants":
          this.#visit(property.value, root, true, out);
          break;
        case "compoundVariants":
        case "compoundSlots":
          if (property.value.type === "ArrayExpression")
            for (const entry of property.value.elements) {
              if (entry?.type !== "ObjectExpression") continue;
              for (const inner of entry.properties) {
                const key = inner.type === "Property" ? propertyName(inner) : undefined;
                if (inner.type === "Property" && (key === "class" || key === "className"))
                  this.#visit(inner.value, root, true, out);
              }
            }
          break;
      }
    }
  }

  #readTemplate(root: TemplateAstNode) {
    walkTemplate(root, (node) => {
      if (node.type === TemplateNodeType.COMMENT)
        this.#comments.push({
          value: node.content,
          start: node.loc.start.offset,
          end: node.loc.end.offset,
          block: true,
        });
      else if (node.type === TemplateNodeType.ELEMENT) this.#readElement(node);
      else if (node.type === TemplateNodeType.INTERPOLATION)
        this.#readExpressionCalls(node.content);
    });
  }

  #readElement(element: TemplateElementNode) {
    const owner = {
      tag: element.tag,
      component: element.tagType === 1 || /^[A-Z]|[-.]/.test(element.tag),
    };
    for (const prop of element.props) {
      if (prop.type === TemplateNodeType.ATTRIBUTE) {
        const text = prop.value
          ? this.#string(
              prop.value.content,
              prop.value.loc.start.offset + 1,
              prop.value.loc.end.offset - 1,
            )
          : undefined;
        if (isClassAttribute(prop.name))
          this.#push("class", span(prop), owner, {
            attribute: prop.name,
            strings: text ? [text] : [],
          });
        else if (prop.name === "style")
          this.#push("style", span(prop), owner, {
            attribute: prop.name,
            style: text ? styleTextEntries(text) : undefined,
          });
        else if (isPaintAttribute(prop.name))
          this.#push("paint", span(prop), owner, { attribute: prop.name, paint: text });
      } else this.#readDirective(prop, owner);
    }
  }

  #readDirective(directive: TemplateDirectiveNode, owner: { tag: string; component: boolean }) {
    const expression = directive.exp;
    if (!expression) return;
    const parsed = parseTemplateExpression(expression);
    const argument =
      directive.name === "bind" && directive.arg?.type === TemplateNodeType.SIMPLE_EXPRESSION
        ? directive.arg
        : null;
    const name = argument?.isStatic ? argument.content : null;
    if (!parsed) return;
    if (name && isClassAttribute(name)) {
      this.#push("class", span(directive), owner, {
        attribute: name,
        ...this.#collect(parsed),
      });
    } else if (name === "style") {
      this.#push("style", span(directive), owner, {
        attribute: name,
        style: this.#styleOf(parsed),
      });
    } else if (name && isPaintAttribute(name)) {
      this.#push("paint", span(directive), owner, {
        attribute: name,
        paint: this.#staticString(parsed),
      });
    }
    this.#readNodeCalls(parsed);
  }

  #readExpressionCalls(expression: TemplateExpressionNode) {
    const parsed = parseTemplateExpression(expression);
    if (parsed) this.#readNodeCalls(parsed);
  }

  #readNodeCalls(root: Node) {
    walk(root, (node) => {
      if (node.type === "CallExpression") this.#readHelperCall(node);
    });
  }
}

function span(node: { loc: { start: { offset: number }; end: { offset: number } } }) {
  return { start: node.loc.start.offset, end: node.loc.end.offset };
}

function jsxElement(name: Node): { tag: string; component: boolean } {
  const tag = jsxName(name);
  return { tag, component: name.type === "JSXMemberExpression" || /^[A-Z]/.test(tag) };
}

function jsxName(name: Node): string {
  switch (name.type) {
    case "JSXMemberExpression":
      return `${jsxName(name.object)}.${name.property.name}`;
    case "JSXNamespacedName":
      return `${name.namespace.name}:${name.name.name}`;
    case "JSXIdentifier":
      return name.name;
    default:
      return "";
  }
}

/** `cn`, or `utils.cn` for a member call, and null for any other callee. */
function dottedName(callee: Node): string | null {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type !== "MemberExpression" || callee.computed) return null;
  if (callee.property.type !== "Identifier") return null;
  const object = dottedName(callee.object);
  return object ? `${object}.${callee.property.name}` : null;
}

/** A static `style` text as its declarations, with file offsets taken from the text's own offset. */
function styleTextEntries(text: SiteString): StyleEntry[] {
  const entries: StyleEntry[] = [];
  let offset = 0;
  for (const part of text.value.split(";")) {
    const colon = part.indexOf(":");
    const property = colon === -1 ? "" : part.slice(0, colon).trim();
    if (property)
      entries.push({
        property,
        value: part.slice(colon + 1).trim(),
        start: text.start + 1 + offset,
        end: text.start + 1 + offset + part.length,
      });
    offset += part.length + 1;
  }
  return entries;
}

const directivePattern =
  /^\s*(eslint-(?:disable|enable)(?:-next-line|-line)?)(?:\s+([\s\S]*?))?\s*$/;

interface SuppressionEvent {
  offset: number;
  kind: "disable" | "enable";
  rules: string[] | "all";
}

function suppressionsOf(
  source: string,
  comments: ReadonlyArray<{ value: string; start: number; end: number; block: boolean }>,
): NativeSuppressions {
  const events: SuppressionEvent[] = [];
  const lines: Array<{ line: number; rules: string[] | "all" }> = [];
  let hasInlineConfig = false;
  for (const comment of comments) {
    if (/^\s*eslint(?:\s|$)/.test(comment.value) && comment.block) hasInlineConfig = true;
    const match = directivePattern.exec(comment.value.split(/\s--\s/)[0] ?? "");
    if (!match) continue;
    const rules = ruleList(match[2]);
    const first = lineColumnAt(source, comment.start).line;
    const last = lineColumnAt(source, comment.end).line;
    switch (match[1]) {
      case "eslint-disable":
        events.push({ offset: comment.start, kind: "disable", rules });
        break;
      case "eslint-enable":
        events.push({ offset: comment.start, kind: "enable", rules });
        break;
      case "eslint-disable-line":
        lines.push({ line: first, rules });
        break;
      case "eslint-disable-next-line":
        lines.push({ line: last + 1, rules });
        break;
    }
  }
  events.sort((left, right) => left.offset - right.offset);
  return {
    hasInlineConfig,
    isSuppressed(rule, offset) {
      const named = (rules: string[] | "all") =>
        rules === "all" || rules.includes(rule) || rules.includes(`shadcn/${rule}`);
      const line = lineColumnAt(source, offset).line;
      if (lines.some((entry) => entry.line === line && named(entry.rules))) return true;
      let disabled = false;
      for (const event of events) {
        if (event.offset > offset) break;
        if (!named(event.rules)) continue;
        disabled = event.kind === "disable";
      }
      return disabled;
    },
  };
}

function ruleList(text: string | undefined): string[] | "all" {
  const rules = (text ?? "")
    .split(",")
    .map((rule) => rule.trim())
    .filter(Boolean);
  return rules.length ? rules : "all";
}
