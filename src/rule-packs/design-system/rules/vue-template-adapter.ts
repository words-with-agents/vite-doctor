import type { SFCDescriptor } from "@vue/compiler-sfc";
import { decodeHTML, decodeHTMLAttribute } from "entities/decode";
import type { Comment, Program } from "oxc-parser";
import { createVueScriptForParsing } from "../../../core/internal/sfc.js";
import {
  analyzeScriptProgram,
  firstError,
  parseEstree,
  scopeDialect,
  type ScopeDialect,
  type ScopeReference,
} from "../../../core/internal/script-scope.js";
import {
  contentFileOffsets,
  startTagEnd,
  templateAstFromDescriptor,
} from "../../../core/internal/template.js";
import type {
  TemplateAttributeNode,
  TemplateChildNode,
  TemplateDirectiveNode,
  TemplateElementNode,
  TemplateExpressionNode,
} from "../../../core/primitives.js";
import {
  shiftOffsets,
  type Range,
  type Reference,
  type Variable,
  type VAttribute,
  type VDirective,
  type VDirectiveKey,
  type VDocumentFragment,
  type VElement,
  type VEndTag,
  type VExpressionContainer,
  type VForExpression,
  type VIdentifier,
  type VLiteral,
  type VNode,
  type VOnExpression,
  type VSlotScopeExpression,
  type VStartTag,
  type VText,
} from "./lint-ast.js";

// Builds the nodes vue-eslint-parser hands to Rules from the template AST `@vue/compiler-sfc` already
// parsed, and from the directive expressions parsed with oxc. Not ported: Vue 2 filters
// (`value | filter`), the attributes of the root `<template>`, and `<script setup generic>`.

export interface ScriptError {
  message: string;
  offset: number;
}

export interface VueScript {
  program: Program;
  comments: Comment[];
  /** The dialect the script, and so each template expression, is parsed as. */
  dialect: ScopeDialect;
}

/** The `<script>` and `<script setup>` blocks as one module, as vue-eslint-parser's Program holds them. */
export function parseVueScript(
  text: string,
  descriptor: SFCDescriptor,
): VueScript | { error: ScriptError } {
  const blocks = [descriptor.script, descriptor.scriptSetup]
    .filter((block) => block !== null)
    .sort((left, right) => left.loc.start.offset - right.loc.start.offset);
  const { lang } = createVueScriptForParsing(descriptor, text);
  const dialect = scopeDialect("component.vue", lang.endsWith("x"));
  const programs: Program[] = [];
  const comments: Comment[] = [];
  for (const block of blocks) {
    const result = parseEstree(createVueScriptForParsing({ script: block }, text).text, dialect);
    const error = firstError(result);
    if (error) return { error: { message: error.message, offset: error.labels[0]?.start ?? 0 } };
    programs.push(result.program);
    comments.push(...result.comments);
  }
  const [first] = programs;
  if (programs.length === 0) return { program: emptyProgram(), comments, dialect };
  if (programs.length === 1) return { program: first, comments, dialect };
  const body = programs
    .flatMap((program) => program.body)
    .sort((left, right) => left.start - right.start);
  const end = Math.max(...programs.map((program) => program.end));
  return {
    program: { ...first, body, end, range: [first.start, end] },
    comments: comments.sort((left, right) => left.start - right.start),
    dialect,
  };
}

function emptyProgram(): Program {
  return {
    type: "Program",
    body: [],
    sourceType: "module",
    hashbang: null,
    start: 0,
    end: 0,
    range: [0, 0],
  };
}

export interface VueTemplate {
  /** The root `<template>` element, or null when the SFC has no HTML template. */
  templateBody: VElement | null;
  fragment: VDocumentFragment | null;
  comments: Array<{ value: string; range: Range }>;
}

const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const MATH_ML = "http://www.w3.org/1998/Math/MathML";
const NAMESPACES = [HTML, SVG, MATH_ML];

const SVG_ELEMENT_NAMES = new Map(
  (
    "altGlyph altGlyphDef altGlyphItem animateColor animateMotion animateTransform clipPath " +
    "feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting " +
    "feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR " +
    "feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight " +
    "feSpecularLighting feSpotLight feTile feTurbulence foreignObject glyphRef linearGradient " +
    "radialGradient solidColor textArea textPath"
  )
    .split(" ")
    .map((name) => [name.toLowerCase(), name]),
);

const SVG_ATTRIBUTE_NAMES = new Map(
  (
    "attributeName attributeType baseFrequency baseProfile calcMode clipPathUnits " +
    "diffuseConstant edgeMode filterUnits glyphRef gradientTransform gradientUnits kernelMatrix " +
    "kernelUnitLength keyPoints keySplines keyTimes lengthAdjust limitingConeAngle markerHeight " +
    "markerUnits markerWidth maskContentUnits maskUnits numOctaves pathLength " +
    "patternContentUnits patternTransform patternUnits pointsAtX pointsAtY pointsAtZ " +
    "preserveAlpha preserveAspectRatio primitiveUnits refX refY repeatCount repeatDur " +
    "requiredExtensions requiredFeatures specularConstant specularExponent spreadMethod " +
    "startOffset stdDeviation stitchTiles surfaceScale systemLanguage tableValues targetX " +
    "targetY textLength viewBox viewTarget xChannelSelector yChannelSelector zoomAndPan"
  )
    .split(" ")
    .map((name) => [name.toLowerCase(), name]),
);

// Elements whose text HTML does not decode character references in.
const RAW_TEXT = new Set(["style", "script", "xmp", "iframe", "noembed", "noframes", "noscript"]);

const SHORTHANDS: Record<string, string> = { ":": "bind", ".": "bind", "@": "on", "#": "slot" };
const IS_DIRECTIVE = /^(?:v-|[.:@#]).*[^.:@#]$/u;
const IS_FUNCTION_EXPRESSION =
  /^\s*([\w$_]+|(async\s*)?\([^)]*?\))\s*(:[^=]+)?=>|^\s*(async\s+)?function(?:\s+[\w$]+)?\s*\(/u;
const IS_SIMPLE_PATH =
  /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\['[^']*?'\]|\["[^"]*?"\]|\[\d+\]|\[[A-Za-z_$][\w$]*\])*$/u;
const ALIAS_ITERATOR = /^([\s\S]*?(?:\s|\)))(\bin\b|\bof\b)([\s\S]*)$/u;
const PARENS = /^(\s*\()([\s\S]*?)(\)\s*)$/u;

interface Context {
  text: string;
  dialect: ScopeDialect;
  comments: VueTemplate["comments"];
}

export function adaptTemplate(
  text: string,
  descriptor: SFCDescriptor,
  dialect: ScopeDialect,
): VueTemplate {
  const ast = templateAstFromDescriptor(descriptor);
  const template = descriptor.template;
  if (!ast || !template) return { templateBody: null, fragment: null, comments: [] };
  const ctx: Context = { text, dialect, comments: [] };
  const contentStart = template.loc.start.offset;
  const contentEnd = template.loc.end.offset;
  const startTagStart = Math.max(text.lastIndexOf("<template", contentStart), 0);
  const endTagStart = text.indexOf("</template", contentEnd);
  const startTag = make<VStartTag>("VStartTag", [startTagStart, contentStart], {
    selfClosing: false,
    attributes: [],
  });
  const endTag =
    endTagStart === -1
      ? null
      : make<VEndTag>("VEndTag", [endTagStart, text.indexOf(">", endTagStart) + 1], {});
  const element = make<VElement>("VElement", [startTagStart, endTag?.range[1] ?? contentEnd], {
    name: "template",
    rawName: "template",
    namespace: HTML,
    startTag,
    endTag,
    children: [],
    variables: [],
  });
  element.children = adaptChildren(ctx, ast.children, element, contentStart, contentEnd);
  const fragment = make<VDocumentFragment>("VDocumentFragment", [0, text.length], {
    children: [element],
  });
  return { templateBody: element, fragment, comments: ctx.comments };
}

/** A template node without the `loc` and `parent` the runner adds once the whole tree exists. */
function make<N extends VNode>(
  type: N["type"],
  range: Range,
  props: Omit<N, "type" | "range" | "loc" | "parent">,
): N {
  // Boundary: `loc` and `parent` are filled in by `decorate` for the whole tree at once.
  return { type, range, loc: null, parent: null, ...props } as unknown as N;
}

function adaptChildren(
  ctx: Context,
  children: TemplateChildNode[],
  owner: VElement,
  from: number,
  to: number,
): VElement["children"] {
  const raw = RAW_TEXT.has(owner.name);
  const result: VElement["children"] = [];
  let cursor = from;
  const text = (end: number) => {
    // The compiler drops whitespace between nodes and condenses the rest, so text comes from the source.
    if (end <= cursor) return;
    const source = ctx.text.slice(cursor, end);
    result.push(make<VText>("VText", [cursor, end], { value: raw ? source : decodeHTML(source) }));
  };
  for (const child of children) {
    if (child.type === 2) continue;
    text(child.loc.start.offset);
    cursor = child.loc.end.offset;
    if (child.type === 3) {
      ctx.comments.push({ value: child.content, range: [child.loc.start.offset, cursor] });
    } else if (child.type === 1) result.push(adaptElement(ctx, child));
    else result.push(interpolation(ctx, child.content, child.loc.start.offset, cursor));
  }
  text(to);
  return result;
}

function adaptElement(ctx: Context, node: TemplateElementNode): VElement {
  const { text } = ctx;
  const namespace = NAMESPACES[node.ns] ?? HTML;
  const lower = node.tag.toLowerCase();
  const name = namespace === SVG ? (SVG_ELEMENT_NAMES.get(lower) ?? lower) : lower;
  const start = node.loc.start.offset;
  const tagEnd = startTagEnd(node, text);
  const end = node.loc.end.offset;
  const closeStart = text.lastIndexOf("</", end);
  const closed =
    closeStart >= tagEnd &&
    text.slice(closeStart + 2, closeStart + 2 + name.length).toLowerCase() === lower;
  const startTag = make<VStartTag>("VStartTag", [start, tagEnd], {
    selfClosing: text.slice(tagEnd - 2, tagEnd) === "/>",
    attributes: [],
  });
  const endTag = closed ? make<VEndTag>("VEndTag", [closeStart, end], {}) : null;
  const element = make<VElement>("VElement", [start, end], {
    name,
    rawName: node.tag,
    namespace,
    startTag,
    endTag,
    children: [],
    variables: [],
  });
  startTag.attributes = node.props.map((prop) => adaptProp(ctx, prop, element));
  element.children = adaptChildren(ctx, node.children, element, tagEnd, closed ? closeStart : end);
  return element;
}

function adaptProp(
  ctx: Context,
  prop: TemplateAttributeNode | TemplateDirectiveNode,
  element: VElement,
): VAttribute | VDirective {
  const { text } = ctx;
  const start = prop.loc.start.offset;
  const end = prop.loc.end.offset;
  const keyText = /^=?[^\s=/>]*/u.exec(text.slice(start, end))?.[0] ?? "";
  const keyEnd = start + keyText.length;
  const value = valueSpan(text, keyEnd, end);
  const isDirective =
    IS_DIRECTIVE.test(keyText) ||
    keyText.toLowerCase() === "slot-scope" ||
    (keyText.toLowerCase() === "scope" && element.name === "template");
  if (!isDirective) {
    const lower = keyText.toLowerCase();
    const key = make<VIdentifier>("VIdentifier", [start, keyEnd], {
      name: element.namespace === SVG ? (SVG_ATTRIBUTE_NAMES.get(lower) ?? lower) : lower,
      rawName: keyText,
    });
    const literal = value
      ? make<VLiteral>("VLiteral", [value.start, end], {
          value: decodeHTMLAttribute(text.slice(value.inner, value.innerEnd)),
        })
      : null;
    return make<VAttribute>("VAttribute", [start, end], {
      directive: false,
      key,
      value: literal,
    });
  }
  const key = directiveKey(ctx, start, keyText);
  const directive = make<VDirective>("VAttribute", [start, end], {
    directive: true,
    key,
    value: null,
  });
  if (!value) {
    if (key.name.name === "bind") directive.value = sameNameShorthand(key);
    return directive;
  }
  const raw = text.slice(value.inner, value.innerEnd);
  const code = decodeHTMLAttribute(raw);
  const offsets = contentFileOffsets({
    type: 4,
    content: code,
    isStatic: false,
    loc: {
      start: { offset: value.inner, line: 0, column: 0 },
      end: { offset: value.innerEnd, line: 0, column: 0 },
      source: raw,
    },
  });
  directive.value = directiveValue(ctx, key, element, code, offsets, [value.start, end]);
  return directive;
}

/** Where a directive or attribute value sits after the `=`: with quotes, and without. */
function valueSpan(text: string, keyEnd: number, end: number) {
  let index = keyEnd;
  while (index < end && /\s/u.test(text.charAt(index))) index++;
  if (text.charAt(index) !== "=" || index >= end) return null;
  index++;
  while (index < end && /\s/u.test(text.charAt(index))) index++;
  const quote = text.charAt(index);
  if (quote !== '"' && quote !== "'") return { start: index, inner: index, innerEnd: end };
  const closed = end - 1 > index && text.charAt(end - 1) === quote;
  return { start: index, inner: index + 1, innerEnd: closed ? end - 1 : end };
}

function directiveKey(ctx: Context, offset: number, keyText: string): VDirectiveKey {
  const text = keyText.toLowerCase();
  const identifier = (from: number, to: number, name?: string) =>
    make<VIdentifier>("VIdentifier", [offset + from, offset + to], {
      name: name || text.slice(from, to),
      rawName: keyText.slice(from, to),
    });
  let name: VIdentifier | undefined;
  let argument: VIdentifier | VExpressionContainer | null = null;
  let index = 0;
  if (/^[.:@#]/u.test(text)) {
    name = identifier(0, 1, SHORTHANDS[text.charAt(0)]);
    index = 1;
  } else {
    const colon = text.indexOf(":");
    if (colon !== -1) {
      name = identifier(0, colon);
      index = colon + 1;
    }
  }
  if (name && text.charAt(index) === "[") {
    const length = text.slice(index).lastIndexOf("]");
    if (length !== -1) {
      argument = identifier(index, index + length + 1);
      index += length + 1 + (text.charAt(index + length + 1) === "." ? 1 : 0);
    }
  }
  const modifiers = text
    .slice(index)
    .split(".")
    .map((modifier) => {
      const result = identifier(index, index + modifier.length);
      index += modifier.length + 1;
      return result;
    });
  if (!name) name = modifiers.shift();
  else if (!argument && modifiers[0]?.name !== "") argument = modifiers.shift() ?? null;
  if (!name) throw new Error(`The directive ${keyText} has no name`);
  const kept = modifiers.filter((modifier) => modifier.name !== "");
  if (name.rawName === "." && !kept.some((modifier) => modifier.name === "prop")) {
    const position = (argument ?? name).range[1] - offset;
    kept.unshift(identifier(position, position, "prop"));
  }
  if (name.name.startsWith("v-")) name.name = name.name.slice(2);
  if (name.rawName.startsWith("v-")) name.rawName = name.rawName.slice(2);
  const key = make<VDirectiveKey>("VDirectiveKey", [offset, offset + keyText.length], {
    name,
    argument,
    modifiers: kept,
  });
  if (
    argument?.type === "VIdentifier" &&
    argument.name.startsWith("[") &&
    argument.name.endsWith("]")
  ) {
    const [from] = argument.range;
    const code = argument.rawName.slice(1, -1);
    key.argument = expressionContainer(
      argument.range,
      plainExpression(ctx, code, (at) => from + 1 + at),
    );
  }
  return key;
}

/** `:foo` is `:foo="foo"`, with the value's name camelized. */
function sameNameShorthand(key: VDirectiveKey): VExpressionContainer | null {
  const { argument } = key;
  if (argument?.type !== "VIdentifier") return null;
  const name = argument.rawName.replace(/-(\w)/gu, (_, letter: string) => letter.toUpperCase());
  if (!/^[A-Za-z_$][\w$]*$/u.test(name)) return null;
  const [start, end] = argument.range;
  const id = {
    type: "Identifier",
    name,
    decorators: [],
    optional: false,
    start,
    end,
    range: [start, end],
  };
  // Boundary: a hand-built Identifier is the same node oxc would produce for `foo`.
  const reference = { id, mode: "r", variable: null } as unknown as Reference;
  const container = make<VExpressionContainer>("VExpressionContainer", [start, end], {
    expression: id as unknown as VExpressionContainer["expression"],
    references: [reference],
  });
  return container;
}

interface Parsed {
  expression: VExpressionContainer["expression"];
  references: () => Reference[];
  variables: Variable[];
}

const NO_EXPRESSION: Parsed = { expression: null, references: () => [], variables: [] };

function directiveValue(
  ctx: Context,
  key: VDirectiveKey,
  element: VElement,
  code: string,
  offsets: (offset: number) => number,
  range: Range,
): VExpressionContainer {
  const name = key.name.name;
  let parsed: Parsed;
  if (name === "for") parsed = vFor(ctx, code, offsets);
  else if (name === "on" && key.argument) parsed = vOn(ctx, code, offsets);
  else if (
    name === "slot" ||
    name === "slot-scope" ||
    (name === "scope" && element.name === "template")
  )
    parsed = slotScope(ctx, code, offsets);
  else parsed = plainExpression(ctx, code, offsets);
  element.variables.push(...parsed.variables);
  return expressionContainer(range, parsed);
}

function interpolation(
  ctx: Context,
  content: TemplateExpressionNode,
  start: number,
  end: number,
): VExpressionContainer {
  return expressionContainer(
    [start, end],
    plainExpression(ctx, content.content, contentFileOffsets(content)),
  );
}

function expressionContainer(range: Range, parsed: Parsed): VExpressionContainer {
  const container = make<VExpressionContainer>("VExpressionContainer", range, {
    expression: parsed.expression,
    references: [],
  });
  let references: Reference[] | undefined;
  // Resolving a reference needs every variable of the enclosing elements, so it waits for first use.
  Object.defineProperty(container, "references", {
    enumerable: true,
    configurable: true,
    get() {
      if (!references) {
        references = parsed.references();
        resolveReferences(container, references);
      }
      return references;
    },
  });
  return container;
}

function resolveReferences(container: VExpressionContainer, references: Reference[]) {
  let element: VNode | null = container.parent;
  while (element && element.type !== "VElement") element = element.parent;
  if (!element) return;
  for (const reference of references) {
    for (let node: VNode | null = element; node.type === "VElement"; node = node.parent) {
      const variable = node.variables.find(
        (candidate) => "name" in candidate.id && candidate.id.name === reference.id.name,
      );
      if (!variable) continue;
      reference.variable = variable;
      variable.references.push(reference);
      break;
    }
  }
}

interface Fragment {
  program: Program;
  /** Moves an offset in the parsed text to the file. */
  move: (offset: number) => number;
}

/** Parses `text`, where the directive code starts at `shift`, for the nodes of that code. */
function parseFragment(
  ctx: Context,
  text: string,
  shift: number,
  offsets: (offset: number) => number,
): Fragment | null {
  const result = parseEstree(text, ctx.dialect);
  if (firstError(result)) return null;
  return { program: result.program, move: (offset) => offsets(offset - shift) };
}

function plainExpression(ctx: Context, code: string, offsets: (offset: number) => number): Parsed {
  const fragment = parseFragment(ctx, `0(${code})`, 2, offsets);
  const statement = fragment?.program.body[0];
  if (!fragment || fragment.program.body.length !== 1 || statement?.type !== "ExpressionStatement")
    return NO_EXPRESSION;
  const { program } = fragment;
  const call = statement.expression;
  if (call.type !== "CallExpression" || call.arguments.length !== 1) return NO_EXPRESSION;
  const [argument] = call.arguments;
  if (argument.type === "SpreadElement") return NO_EXPRESSION;
  shiftOffsets(argument, fragment.move);
  return { expression: argument, references: () => externalReferences(program), variables: [] };
}

function vOn(ctx: Context, code: string, offsets: (offset: number) => number): Parsed {
  if (IS_FUNCTION_EXPRESSION.test(code) || IS_SIMPLE_PATH.test(code))
    return plainExpression(ctx, code, offsets);
  if (code.trim() === "") return NO_EXPRESSION;
  const fragment = parseFragment(ctx, `void function($event){${code}}`, 22, offsets);
  const program = fragment?.program;
  const statement = program?.body[0];
  const expression = statement?.type === "ExpressionStatement" ? statement.expression : null;
  const fn = expression?.type === "UnaryExpression" ? expression.argument : null;
  if (!fragment || !program || fn?.type !== "FunctionExpression" || !fn.body) return NO_EXPRESSION;
  const block = fn.body;
  shiftOffsets(block, fragment.move);
  const first = block.body.at(0);
  const last = block.body.at(-1);
  const body = make<VOnExpression>(
    "VOnExpression",
    [first?.start ?? block.start + 1, last?.end ?? block.end - 1],
    { body: block.body },
  );
  return { expression: body, references: () => externalReferences(program), variables: [] };
}

function slotScope(ctx: Context, code: string, offsets: (offset: number) => number): Parsed {
  if (code.trim() === "") return NO_EXPRESSION;
  const fragment = parseFragment(ctx, `void function(${code}) {}`, 14, offsets);
  const program = fragment?.program;
  const statement = program?.body[0];
  const expression = statement?.type === "ExpressionStatement" ? statement.expression : null;
  const fn = expression?.type === "UnaryExpression" ? expression.argument : null;
  const first = fn?.type === "FunctionExpression" ? fn.params.at(0) : undefined;
  if (!fragment || !program || fn?.type !== "FunctionExpression" || !first) return NO_EXPRESSION;
  shiftOffsets(fn, fragment.move);
  const scope = analyzeScriptProgram(program, "module", true).globalScope;
  const params = make<VSlotScopeExpression>(
    "VSlotScopeExpression",
    [first.start, fn.params.at(-1)?.end ?? first.end],
    { params: fn.params },
  );
  const forScope = scope?.childScopes[0]?.childScopes[0];
  return {
    expression: params,
    references: () => externalReferences(program),
    variables: variablesOf(forScope, "scope"),
  };
}

function vFor(ctx: Context, code: string, offsets: (offset: number) => number): Parsed {
  const match = ALIAS_ITERATOR.exec(code);
  if (!match?.[1]?.trim()) return NO_EXPRESSION;
  const aliases = match[1];
  const parens = PARENS.exec(aliases);
  const withBrackets = parens
    ? `${parens[1].slice(0, -1)}[${parens[2]}]${parens[3].slice(1)}`
    : `[${aliases.slice(0, -1)}]`;
  const shift = parens ? 8 : 9;
  const fragment = parseFragment(
    ctx,
    `for(let ${withBrackets}${match[2]}${match[3]});`,
    shift,
    offsets,
  );
  const program = fragment?.program;
  const statement = program?.body[0];
  if (
    !fragment ||
    !program ||
    (statement?.type !== "ForInStatement" && statement?.type !== "ForOfStatement")
  )
    return NO_EXPRESSION;
  const { left, right } = statement;
  const pattern = left.type === "VariableDeclaration" ? left.declarations[0]?.id : null;
  if (pattern?.type !== "ArrayPattern") return NO_EXPRESSION;
  if (!parens && !pattern.elements.length) return NO_EXPRESSION;
  shiftOffsets(pattern, fragment.move);
  shiftOffsets(right, fragment.move);
  const elements = pattern.elements;
  const nodes = elements.filter((element) => element !== null);
  const first = nodes.at(0) ?? left;
  const last = nodes.at(-1) ?? right;
  const expression = make<VForExpression>(
    "VForExpression",
    [Math.min(first.start, last.start), right.end],
    { left: elements, right: right },
  );
  const scope = analyzeScriptProgram(program, "module", true).globalScope;
  const module = scope?.childScopes[0];
  const forScope = module?.block === scope?.block ? module?.childScopes[0] : module;
  return {
    expression,
    references: () => externalReferences(program),
    variables: variablesOf(forScope, "v-for"),
  };
}

function variablesOf(
  scope: ReturnType<typeof analyzeScriptProgram>["scopes"][number] | undefined,
  kind: Variable["kind"],
): Variable[] {
  return (scope?.variables ?? [])
    .filter((variable) => variable.defs.length >= 1)
    .map((variable) => ({
      id: variable.defs[0].name as unknown as Variable["id"],
      kind,
      references: [],
    }));
}

/** What the parsed code reads from outside itself: the references vue-eslint-parser lists. */
function externalReferences(program: Program): Reference[] {
  const { through } = analyzeScriptProgram(program, "module", true).globalScope!;
  return through
    .filter(
      (reference, index) => index === 0 || reference.identifier !== through[index - 1].identifier,
    )
    .map(transformReference);
}

function transformReference(reference: ScopeReference): Reference {
  return {
    id: reference.identifier as unknown as Reference["id"],
    mode: reference.isReadOnly() ? "r" : reference.isWriteOnly() ? "w" : "rw",
    variable: null,
    isValueReference: reference.isValueReference,
    isTypeReference: reference.isTypeReference,
  };
}
