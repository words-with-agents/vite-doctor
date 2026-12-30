import type * as AST from "./lint-ast.js";
import type { SourceCode } from "./shadcn-runner.js";
import { isNode, isNodeOf, type NodeOf } from "../../../core/ast.js";
import type { RuleContext } from "../../../core/index.js";
import { lineColumnAt } from "../../../core/internal/line-index.js";
import { TemplateNodeType, walkTemplate } from "../../../core/internal/template.js";
import { namedColorHex, parseRgb, type Rgb, samePaint } from "./paint.js";
import type { LintNode } from "./shadcn-lint.js";

const svgPaint = /^(?:fill|stroke|color|stop-?color|flood-?color|lighting-?color)$/i;
const noPaint = /^(?:none|transparent)$/i;

/** currentColor fits only an `<svg>` that paints one color outside its masks. */
export function attributeFix(
  ctx: RuleContext,
  data: Partial<Record<string, string>> | undefined,
  evidence: SvgPaintEvidence | undefined,
  offset: number,
  bomOffset: number,
): string | undefined {
  if (!data?.attribute || !data.value) return undefined;
  const { attribute, value } = data;
  const rgb = parseRgb(value);
  const percent = opacityPercent(rgb?.[3]);
  const mix = (variable: string) => `color-mix(in srgb, ${variable} ${percent}, transparent)`;
  const variable = percent
    ? `${mix("var(--color-<name>)")}, where --color-<name> is an opaque theme variable with the same color`
    : "a theme variable with the same color, declaring --color-<name> in the theme stylesheet if none exists";
  const twins = rgb
    ? (evidence?.paints ?? []).filter((paint) => {
        if (offset >= paint.start && offset < paint.end) return false;
        return paint.rgb && samePaint(rgb, paint.rgb);
      })
    : [];
  const lines = [
    ...new Set(twins.map((paint) => lineColumnAt(ctx.file.text, paint.start + bomOffset).line)),
  ];
  const shared = lines.length
    ? ` Use the same variable for the other paint attributes set to ${value} on line${lines.length === 1 ? "" : "s"} ${lines.join(", ")}, so they stay matched.`
    : "";
  const multicolor =
    evidence &&
    [...evidence.values].some((other) => {
      if (other.toLowerCase() === value.toLowerCase()) return false;
      const otherRgb = parseRgb(other);
      return !rgb || !otherRgb || !samePaint(rgb, otherRgb);
    });
  if (evidence?.values.size && !evidence.unknown && !multicolor && !percent)
    return `Use currentColor with a text color class, or ${variable}.${shared}`;
  const reason = evidence?.unknown
    ? " Doctor could not establish that the <svg> paints a single color, so change only this paint."
    : multicolor
      ? " The <svg> paints several colors, so currentColor would give its shapes the same color."
      : "";
  return `Replace ${attribute}="${value}" on this shape with ${variable}.${shared}${reason}`;
}

type SvgPaint = SourceSpan & { name: string; value: string; rgb: Rgb | undefined };
export interface SvgPaintEvidence {
  paints: SvgPaint[];
  values: Set<string>;
  unknown: boolean;
  /** Whether the paints alone show brand or illustration artwork. */
  artwork: boolean;
  /** Whether the paints are only black and white fills, as in a QR code. */
  qrCodePaints: boolean;
}
const svgPaintCache = new WeakMap<object, SvgPaintEvidence>();
const fillableSvgTag = /^(?:circle|ellipse|path|polygon|polyline|rect|text|textpath|tspan)$/i;
const svgContainerTag =
  /^(?:svg|g|a|switch|line|defs|mask|clippath|title|desc|metadata|lineargradient|radialgradient|stop)$/i;
const fixedFillTag = /^(?:svg|g|path|title|desc)$/i;

type SvgAttribute =
  | AST.VAttribute
  | AST.VDirective
  | NodeOf<"JSXAttribute">
  | NodeOf<"JSXSpreadAttribute">;

function tagName(element: LintNode): string | undefined {
  if (element.type === "VElement") return element.name;
  if (element.type === "JSXElement" && element.openingElement.name.type === "JSXIdentifier")
    return element.openingElement.name.name;
  return undefined;
}

/**
 * The attribute's static name. Undefined for a spread or a `v-bind` whose name is not static, and
 * null for any other attribute without a plain name, such as `v-on` or `xlink:href` in JSX.
 */
function attributeName(attr: SvgAttribute): string | null | undefined {
  if (attr.type === "JSXSpreadAttribute") return undefined;
  if (attr.type === "JSXAttribute")
    return attr.name.type === "JSXIdentifier" ? attr.name.name : null;
  if (!attr.directive) return attr.key.name;
  if (attr.key.name.name !== "bind") return null;
  return attr.key.argument?.type === "VIdentifier" ? attr.key.argument.name : undefined;
}

function attributeValue(attr: SvgAttribute): string | undefined {
  if (attr.type === "JSXSpreadAttribute") return undefined;
  if (attr.type === "JSXAttribute")
    return staticValue(
      attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value,
    );
  if (!attr.directive) return attr.value?.value;
  return staticValue(attr.value?.expression ?? attr.value);
}

function staticValue(node: LintNode | null | undefined): string | undefined {
  if (node?.type === "TemplateLiteral")
    return node.expressions.length ? undefined : (node.quasis.at(0)?.value.cooked ?? undefined);
  if (node?.type === "Literal" || node?.type === "VLiteral")
    return typeof node.value === "string" ? node.value : undefined;
  return undefined;
}

// ESLint parsers set `range` on every node; oxc's types mark it optional because oxc sets it only
// when asked.
function rangeOf(node: { range?: [number, number] }): [number, number] {
  return node.range!;
}

function isLintNode(value: unknown): value is LintNode {
  return isNode(value);
}

export function svgPaintsOf(
  node: LintNode | undefined,
  visitorKeys: SourceCode["visitorKeys"],
): SvgPaintEvidence | undefined {
  let svg: LintNode | undefined;
  for (let parent = node?.parent; parent; parent = parent.parent) {
    if (tagName(parent) === "svg") svg = parent;
  }
  if (!svg) return undefined;
  const cached = svgPaintCache.get(svg);
  if (cached) return cached;
  const evidence: SvgPaintEvidence = {
    paints: [],
    values: new Set(),
    unknown: false,
    artwork: false,
    qrCodePaints: false,
  };
  const wordmarkCandidate = isWideComponentRoot(svg);
  const wordmark = { localColor: false, letteringContours: 0 };
  const mark = { fixedFills: true, shapes: [] as { fill: string; path?: string }[] };
  const addPaint = (value: string) => {
    if (!noPaint.test(value) && parseRgb(value)?.[3] !== 0) evidence.values.add(value);
  };
  const visit = (
    child: LintNode | null | undefined,
    inheritedFill: string,
    drawn: boolean,
  ): void => {
    if (!child) return;
    const element = tagName(child);
    if (element === "mask") {
      mark.fixedFills = false;
      return;
    }
    drawn &&= element !== "defs" && element !== "clippath";
    let fill = inheritedFill;
    if (child.type === "VElement" || child.type === "JSXElement") {
      let pathData: string | undefined;
      if (!element || (!fillableSvgTag.test(element) && !svgContainerTag.test(element)))
        evidence.unknown = true;
      if (!element || !fixedFillTag.test(element)) mark.fixedFills = false;
      const attrs: SvgAttribute[] =
        child.type === "VElement" ? child.startTag.attributes : child.openingElement.attributes;
      for (const attr of attrs) {
        const name = attributeName(attr);
        if (typeof name !== "string") {
          if (name === undefined) {
            evidence.unknown = true;
            mark.fixedFills = false;
            wordmark.localColor = true;
          }
          continue;
        }
        if (/^(?:style|class|classname)$/i.test(name)) {
          evidence.unknown = true;
          if (/^style$/i.test(name) || !paintlessClass(attributeValue(attr)))
            mark.fixedFills = false;
        }
        const literal = isLiteralAttribute(attr);
        if (
          /^(?:opacity|fill-?opacity|stroke-?opacity|transform|mask|clip-?path|filter)$/i.test(name)
        )
          mark.fixedFills = false;
        if (!literal && /^(?:class|classname|d)$/i.test(name)) mark.fixedFills = false;
        if (/^(?:color|style)$/i.test(name)) wordmark.localColor = true;
        if ((wordmarkCandidate || mark.fixedFills) && drawn && element === "path" && name === "d")
          pathData = attributeValue(attr);
        if (!svgPaint.test(name)) continue;
        const value = attributeValue(attr)?.trim();
        if (!literal || (!/^fill$/i.test(name) && !(/^stroke$/i.test(name) && value === "none")))
          mark.fixedFills = false;
        if (!value || /^(?:url\(|var\(|initial$|unset$|revert)/i.test(value)) {
          evidence.unknown = true;
          mark.fixedFills = false;
          if (name.toLowerCase() === "fill") fill = "";
          continue;
        }
        if (value.toLowerCase() === "inherit") continue;
        if (name.toLowerCase() === "fill") fill = value;
        else addPaint(value);
        const rgb = parseRgb(value);
        if (!noPaint.test(value) && rgb?.[3] !== 0) {
          const [start, end] = rangeOf(attr);
          evidence.paints.push({ start, end, name: name.toLowerCase(), value, rgb });
        }
      }
      if (fill && element && fillableSvgTag.test(element)) {
        addPaint(fill);
        if (mark.fixedFills && drawn && !/^none$/i.test(fill))
          mark.shapes.push({ fill, path: pathData });
      }
      if (pathData && fill.toLowerCase() === "currentcolor")
        wordmark.letteringContours += (pathData.match(/[Mm]\s*[+\-.\d]/g) ?? []).length;
      for (const nested of child.children) visit(nested, fill, drawn);
      return;
    }
    if (child.type === "JSXExpressionContainer" || child.type === "VExpressionContainer") {
      evidence.unknown = true;
      mark.fixedFills = false;
    }
    // The parser's keys can leave out node types it does not produce.
    const keys = (Object.hasOwn(visitorKeys, child.type) && visitorKeys[child.type]) || [];
    for (const key of keys) {
      const children: unknown = Reflect.get(child, key);
      for (const nested of Array.isArray(children) ? children : [children])
        visit(isLintNode(nested) ? nested : undefined, fill, drawn);
    }
  };
  visit(svg, "black", true);
  const isWordmark = wordmarkCandidate && !wordmark.localColor && wordmark.letteringContours >= 4;
  evidence.artwork =
    hasArtworkPaints(evidence.paints, isWordmark) ||
    (mark.fixedFills && isTwoColorMark(svg, mark.shapes));
  evidence.qrCodePaints = hasQrCodePaints(evidence.paints);
  svgPaintCache.set(svg, evidence);
  return evidence;
}

const paintClass = /(?:^|[\s:!])-?(?:fill|stroke|text|bg|color|accent|from|via|to|opacity|\[)/;

function paintlessClass(value: string | undefined): boolean {
  return value !== undefined && !paintClass.test(value);
}

function isWideComponentRoot(svg: LintNode): boolean {
  if (svg.type !== "VElement") return false;
  const template = svg.parent;
  const isComponentRoot =
    template.type === "VElement" &&
    template.name === "template" &&
    template.parent.type === "VDocumentFragment" &&
    template.children.every(
      (child) => child === svg || (child.type === "VText" && !child.value.trim()),
    );
  if (!isComponentRoot) return false;
  const bounds = viewBoxOf(svg, false);
  if (!bounds) return false;
  const [, , width, height] = bounds;
  return height > 0 && width >= 2 * height;
}

function isLiteralAttribute(attr: SvgAttribute): boolean {
  return (
    (attr.type === "VAttribute" && !attr.directive) ||
    (attr.type === "JSXAttribute" && attr.value?.type === "Literal")
  );
}

function viewBoxOf(svg: LintNode, literalOnly: boolean): number[] | undefined {
  const attrs =
    svg.type === "VElement"
      ? svg.startTag.attributes
      : svg.type === "JSXElement"
        ? svg.openingElement.attributes
        : [];
  const viewBox = attrs.find((attr) => attributeName(attr)?.toLowerCase() === "viewbox");
  if (!viewBox || (literalOnly && !isLiteralAttribute(viewBox))) return undefined;
  const bounds = attributeValue(viewBox)
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  return bounds?.length === 4 && bounds.every(Number.isFinite) ? bounds : undefined;
}

// A themable icon paints one or two colors. Among the 19 Nimiq Pay files with raw paint attributes,
// every icon paints at most two literal colors and the multi-color illustrations paint three or more.
const artworkColors = 3;
const logoFile = /(?:^|[-_.])[Ll]ogo(?=$|[-_.A-Z])|[a-z\d]Logo(?![a-z])/;
// A QR code scans only as dark modules on a light quiet zone, so no theme may recolor it.
const qrCodeFile = /(?:^|[-_./])[Qq][Rr][-_]?[Cc]ode(?=$|[-_./A-Z])|[a-z\d]QR[-_]?Code(?![a-z])/;

function hasQrCodePaints(paints: SvgPaint[]): boolean {
  let black = false;
  let white = false;
  for (const { name, rgb } of paints) {
    if (name !== "fill" || !rgb || rgb[3] !== 1) return false;
    const [red, green, blue] = rgb;
    if (red === 0 && green === 0 && blue === 0) black = true;
    else if (red === 255 && green === 255 && blue === 255) white = true;
    else return false;
  }
  return black && white;
}

function hasArtworkPaints(paints: SvgPaint[], isWordmark: boolean): boolean {
  const colors = new Set<string>();
  for (const { value, rgb } of paints) {
    if (rgb) {
      if (isWordmark) return true;
      colors.add(rgb.slice(0, 3).map(Math.round).join());
    } else if (value.toLowerCase() !== "currentcolor") colors.add(value.toLowerCase());
  }
  return colors.size >= artworkColors;
}

function isTwoColorMark(svg: LintNode, shapes: { fill: string; path?: string }[]): boolean {
  let chromatic: { key: string; path: string } | undefined;
  const whitePaths: string[] = [];
  for (const { fill, path } of shapes) {
    const rgb = parseRgb(namedColorHex(fill) ?? fill);
    if (!rgb || rgb[3] !== 1 || !path) return false;
    const key = rgb.slice(0, 3).join();
    if (key === "0,220,130" || key === "255,0,0") {
      if (chromatic) return false;
      chromatic = { key, path: svgPathTokens(path) };
    } else if (key === "255,255,255") {
      whitePaths.push(svgPathTokens(path));
    } else return false;
  }
  if (!chromatic || !whitePaths.length) return false;
  const bounds = viewBoxOf(svg, true);
  if (!bounds) return false;
  const [, , width, height] = bounds;
  return (
    (chromatic.key === "0,220,130" &&
      height > 0 &&
      width >= 2 * height &&
      nuxtMountains.test(chromatic.path) &&
      whitePaths.reduce((sum, path) => sum + (path.match(/\b[Mm] /g) ?? []).length, 0) === 4) ||
    (chromatic.key === "255,0,0" &&
      bounds.join() === "0,0,68,48" &&
      youtubePlayPlate.test(chromatic.path) &&
      whitePaths.length === 1 &&
      youtubePlayTriangle.test(whitePaths[0]))
  );
}

function svgPathTokens(path: string): string {
  return (
    path
      .match(/[a-z]|[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?|[^\s,]/gi)
      ?.map((token) => (Number.isFinite(Number(token)) ? String(Number(token)) : token))
      .join(" ") ?? ""
  );
}

const nuxtMountains =
  /^M (?:23\.307 27\.4454 H 38\.2314 C 38\.7076|24\.7203 29\.704 H 41\.1008 C 41\.6211|168\.303 200 h 111\.522 c 3\.543|103\.405 120\.261 h 68\.52 c 2\.177) /;
const youtubePlayPlate =
  /^M 66\.52 7\.74 (?:c -0\.78 -2\.93|a 8(?:\.\d+)? 8(?:\.\d+)? 0 0 0 -5\.\d+ -5\.\d+) .* 34 (?:0(?:\.\d+)?|1) .* 34 (?:47(?:\.\d+)?|48(?:\.\d+)?) .* [Zz]$/;
const youtubePlayTriangle =
  /^(?:[Mm] 45 24 (?:(?:L )?27 14 (?:L )?27 34|27 14 v 20)|[Mm] 27 34 l 18 -10 -18 -10)(?: [Zz])?$/;

/**
 * Whether the `<svg>` is brand or illustration artwork, whose colors are part of the drawing rather
 * than a theme: it paints several literal colors, matches a known two-color mark, lives in a logo
 * component, uses fixed black and white fills in a QR code path, or has evidence of a standalone
 * wordmark.
 */
export function isSvgArtwork(evidence: SvgPaintEvidence, relativePath: string): boolean {
  if (logoFile.test(relativePath.slice(relativePath.lastIndexOf("/") + 1))) return true;
  return evidence.artwork || (evidence.qrCodePaints && qrCodeFile.test(relativePath));
}

export interface SourceSpan {
  start: number;
  end: number;
}

interface SvgGradient extends SourceSpan {
  /** The id as call sites spell it inside `url(#...)`, such as `fade` or `${id}-fade`. */
  id: string;
}

const gradientTags = new Set(["linearGradient", "radialGradient"]);
const paintAttribute = /^(?:fill|stroke|style|(?:xlink:?)?href)$/i;
const fragmentUrl = /^\s*url\(\s*(['"]?)#(.+?)\1\s*\)\s*$/i;

/**
 * The source spans of `<mask>` elements in the file's Vue template or JSX, and of gradients that
 * only masks reference, since a mask reads luminance and never paints those colors.
 */
export function svgMasks(ctx: RuleContext): SourceSpan[] {
  const text = ctx.file.text;
  if (!text.includes("<mask")) return [];
  const masks: SourceSpan[] = [];
  const gradients: SvgGradient[] = [];
  const references: (SourceSpan & { name: string; value: string; id?: string })[] = [];
  // An object, so the closures' writes stay visible to the type checker.
  const state = { ambiguous: false };
  const attribute = (
    name: string,
    source: string | undefined,
    bound: boolean,
    span: SourceSpan,
  ) => {
    if (name === "id" || !source) return;
    const value = bound ? /^`([^`\\]*)`$/.exec(source.trim())?.[1] : source;
    if (value === undefined) {
      state.ambiguous ||= paintAttribute.test(name);
      return;
    }
    if (/^(?:xlink:?)?href$/i.test(name) && value.includes("#")) state.ambiguous = true;
    if (paintAttribute.test(name) && /[\\%]/.test(value) && /url|\\/i.test(value))
      state.ambiguous = true;
    if (value.includes("#"))
      references.push({ name, value, id: fragmentUrl.exec(value)?.[2], ...span });
  };
  const template = ctx.file.sfc?.getTemplateAst();
  if (template) {
    walkTemplate(template, (node) => {
      if (node.type !== TemplateNodeType.ELEMENT) return;
      const span = { start: node.loc.start.offset, end: node.loc.end.offset };
      if (node.ns === 1 && node.tag === "mask") masks.push(span);
      let id: string | undefined;
      for (const prop of node.props) {
        const range = { start: prop.loc.start.offset, end: prop.loc.end.offset };
        if (prop.type === TemplateNodeType.ATTRIBUTE) {
          if (prop.name === "id") id = prop.value?.content;
          attribute(prop.name, prop.value?.content, false, range);
        } else if (prop.name === "bind") {
          if (!prop.arg?.isStatic) state.ambiguous = true;
          else {
            if (prop.arg.content === "id") id = boundId(prop.exp?.content);
            attribute(prop.arg.content, prop.exp?.content, true, range);
          }
        } else if (prop.name === "html") {
          state.ambiguous = true;
        }
      }
      if (id && node.ns === 1 && gradientTags.has(node.tag)) gradients.push({ id, ...span });
    });
  } else {
    const visit = (node: unknown): void => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child);
        return;
      }
      if (isNodeOf(node, "JSXElement")) {
        const { start, end } = node;
        const name =
          node.openingElement.name.type === "JSXIdentifier"
            ? node.openingElement.name.name
            : undefined;
        if (name === "mask") masks.push({ start, end });
        let id: string | undefined;
        for (const prop of node.openingElement.attributes) {
          if (prop.type === "JSXSpreadAttribute") {
            state.ambiguous = true;
            continue;
          }
          const propName = jsxAttributeName(prop);
          if (propName === "dangerouslySetInnerHTML") {
            state.ambiguous = true;
            continue;
          }
          const expression =
            prop.value?.type === "JSXExpressionContainer" ? prop.value.expression : undefined;
          const source = expression
            ? text.slice(expression.start, expression.end)
            : prop.value?.type === "Literal"
              ? prop.value.value
              : undefined;
          if (propName === "id") id = expression ? boundId(source) : source;
          attribute(propName, source, !!expression, { start: prop.start, end: prop.end });
        }
        if (id && name && gradientTags.has(name)) gradients.push({ id, start, end });
      }
      for (const [key, value] of Object.entries(node))
        if (key !== "parent" && value && typeof value === "object") visit(value);
    };
    visit(ctx.file.scriptAst);
  }
  if (state.ambiguous || !masks.length || /<style[\s>]/i.test(text)) return masks;
  const maskGradients: SourceSpan[] = [];
  for (const gradient of gradients) {
    const fragment = `#${gradient.id}`;
    const uses = references.filter((reference) => reference.value.includes(fragment));
    if (
      !uses.length ||
      uses.some(
        (reference) =>
          reference.id !== gradient.id ||
          !/^(?:fill|stroke)$/.test(reference.name) ||
          !masks.some((mask) => reference.start >= mask.start && reference.end <= mask.end),
      )
    )
      continue;
    let unaccounted = false;
    for (let at = text.indexOf(fragment); at !== -1; at = text.indexOf(fragment, at + 1)) {
      if (uses.some((use) => at >= use.start && at + fragment.length <= use.end)) continue;
      unaccounted = true;
      break;
    }
    if (!unaccounted) maskGradients.push(gradient);
  }
  return [...masks, ...maskGradients];
}

/** A JSX attribute's name as `svgMasks` reads it. Every `xlink:` attribute counts as `xlink:href`. */
function jsxAttributeName(prop: NodeOf<"JSXAttribute">): string {
  const { name } = prop;
  if (name.type === "JSXIdentifier") return name.name;
  return name.namespace.name === "xlink"
    ? "xlink:href"
    : `${name.namespace.name}:${name.name.name}`;
}

/** A bound id as `url(#...)` spells it: the body of a template literal, or `${expression}`. */
function boundId(expression: string | undefined): string | undefined {
  const source = expression?.trim();
  if (!source) return undefined;
  if (/^`[^`]*`$/.test(source)) return source.slice(1, -1);
  return /^[\w$.]+$/.test(source) ? `\${${source}}` : undefined;
}

export function opacityPercent(alpha: number | undefined): string | undefined {
  return alpha !== undefined && alpha < 1 ? `${Number((alpha * 100).toPrecision(15))}%` : undefined;
}
