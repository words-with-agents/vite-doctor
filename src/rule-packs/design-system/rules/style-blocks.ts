import type { AtRule, Declaration, Node, Root, Rule } from "postcss";
import { alphaOf, hasRainbowHues, hueOf, parseRgb } from "./paint.js";

export interface StyleColor {
  /** SFC offsets of the color literal. */
  start: number;
  end: number;
  text: string;
  property: string;
  nested: boolean;
  /** Opacity from 0 to 1 when the literal sets one, such as `rgba(0, 0, 0, 0.3)` or `#0000004d`. */
  alpha?: number;
  /** Identifies the rule the declaration belongs to, so colors of one rule can be matched. */
  rule: number;
  /** A `.dark` rule of the same block can override this declaration. */
  darkOverride: boolean;
}

interface StyleBlock {
  content: string;
  lang?: string;
  scoped?: boolean;
  module?: boolean | string;
  src?: string;
  loc: { start: { offset: number } };
}

type Parse = (css: string) => Root;
type SelectorMode = "plain" | "scoped" | "module";

let postcssParse: Promise<Parse> | undefined;

const colorFunctions = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
]);
// Their arguments are references, URLs, Vue bindings, or colors already paired per color scheme.
const opaqueFunctions = new Set([
  "url",
  "var",
  "v-bind",
  "env",
  "attr",
  "image-set",
  "src",
  "light-dark",
]);
// At-rules whose declarations define the theme or a custom property rather than use a color.
const definingAtRules = new Set(["theme", "property"]);
const groupingAtRules = new Set([
  "media",
  "supports",
  "container",
  "layer",
  "starting-style",
  "variant",
]);
// `.vc-light` and `.vc-dark` are the theme classes v-calendar puts on its root.
const themeClass = /\.(?:vc-)?(?:dark|light)(?:-mode|-theme)?(?![\w\u0080-\uFFFF-])/;
const themeAttribute =
  /^\[\s*(?:data-(?:theme|mode|color-scheme|color-mode|bs-theme)|theme|color-scheme)\s*=\s*(?:"(?:dark|light)"|'(?:dark|light)'|dark|light)\s*\]$/i;
const darkClassSelector = /^(?:html|:root)?\.dark\s+(\S[\s\S]*)$/;
const vueScopeEscape = /:(?:deep|global|slotted|v-deep|v-global|v-slotted)\b|>>>|\/deep\//;
// A mask reads only the alpha of its colors, so they never reach the screen.
const maskProperty = /^(?:-webkit-)?mask(?:-|$)/i;
// Dynamic parts that make a color function depend on a variable or the current color.
const dynamicArgument = /var\(|v-bind\(|env\(|attr\(|[$@]|#\{|\bcurrentcolor\b/i;
// A relative color, such as `rgb(from currentColor r g b / 50%)`, follows its origin color.
const relativeColor = /^\s*from\s+/i;
const gradientFunction = /^(?:-webkit-|-moz-|-o-)?(?:repeating-)?(?:linear|radial|conic)-gradient$/;

/**
 * Hardcoded color literals in an SFC's `<style>` blocks: hex colors and color functions with
 * literal arguments in plain declarations. Custom property definitions, `@theme` and `@property`
 * blocks, rules scoped to a color scheme or theme, `light-dark()`, `v-bind()`, `var()` fallbacks,
 * strings, URLs, and fully transparent colors, which paint nothing, are not colors the block hardcodes.
 * Blocks with `src`, Sass indented syntax, or Stylus are skipped; blocks PostCSS cannot parse are
 * counted in `unparsed`.
 */
export async function styleBlockColors(
  descriptor: unknown,
): Promise<{ colors: StyleColor[]; unparsed: number }> {
  // Boundary: the SFC handle types its descriptor as unknown; it is @vue/compiler-sfc's descriptor.
  const blocks = ((descriptor as { styles?: StyleBlock[] } | undefined)?.styles ?? []).filter(
    (block) => !block.src && readableLang(block.lang) && /#|\(/.test(block.content),
  );
  const colors: StyleColor[] = [];
  let unparsed = 0;
  if (!blocks.length) return { colors, unparsed };
  const parse = await loadPostcss();
  const ruleIds = new Map<Declaration["parent"], number>();
  for (const block of blocks) {
    const isModule = block.module !== undefined && block.module !== false;
    const mode = block.scoped ? "scoped" : isModule ? "module" : "plain";
    const css = withoutLineComments(block.content, block.lang);
    let root: Root;
    try {
      root = parse(withoutInterpolation(css, block.lang));
    } catch {
      unparsed++;
      continue;
    }
    const darkOverrides = darkClassOverrides(root, isModule);
    root.walkDecls((decl) => {
      if (/^(?:--|\$|@)/.test(decl.prop) || maskProperty.test(decl.prop)) return;
      if (insideDefiningAtRule(decl) || insideThemeScope(decl, mode, block.lang)) return;
      const start = valueOffset(decl);
      if (start === undefined) return;
      const value = decl.raws.value?.raw ?? decl.value;
      const literals = colorLiterals(value, css.slice(start, start + value.length));
      for (const literal of literals) {
        const text = block.content.slice(start + literal.start, start + literal.end);
        const alpha = alphaOf(text);
        if (alpha === 0) continue;
        colors.push({
          start: block.loc.start.offset + start + literal.start,
          end: block.loc.start.offset + start + literal.end,
          text,
          property: decl.prop,
          nested: literal.nested,
          rule: ruleIds.get(decl.parent) ?? ruleIds.set(decl.parent, ruleIds.size).size - 1,
          alpha,
          darkOverride: hasDarkOverride(darkOverrides, decl),
        });
      }
    });
  }
  return { colors, unparsed };
}

type DarkOverrides = Map<Node | undefined, Map<string, boolean>>;

/** Index compiled-safe `.dark` pairs and whether they include an important declaration. */
function darkClassOverrides(root: Root, isModule: boolean): DarkOverrides {
  const overrides: DarkOverrides = new Map();
  if (isModule) return overrides;
  root.walkRules((rule) => {
    if (vueScopeEscape.test(rule.selector)) return;
    for (let parent: Node | undefined = rule.parent; parent; parent = parent.parent) {
      if (parent.type === "rule") return;
    }
    const overridden = rule.selectors.map((selector) => darkClassSelector.exec(selector)?.[1]);
    if (!overridden.every(Boolean)) return;
    const selector = overridden.join(",");
    let keys = overrides.get(rule.parent);
    if (!keys) overrides.set(rule.parent, (keys = new Map()));
    const declarations = keys;
    rule.each((node) => {
      if (node.type !== "decl") return;
      const key = `${selector}\0${node.prop.toLowerCase()}`;
      declarations.set(key, !!node.important || declarations.get(key) === true);
    });
  });
  return overrides;
}

function hasDarkOverride(overrides: DarkOverrides, decl: Declaration): boolean {
  const rule = decl.parent;
  if (!rule || !isRule(rule)) return false;
  const selector = rule.selectors.join(",");
  const important = overrides.get(rule.parent)?.get(`${selector}\0${decl.prop.toLowerCase()}`);
  return important !== undefined && (!decl.important || important);
}

function loadPostcss(): Promise<Parse> {
  postcssParse ??= import("postcss").then((postcss) => (css) => postcss.parse(css));
  return postcssParse;
}

function readableLang(lang: string | undefined): boolean {
  return lang === undefined || ["css", "pcss", "postcss", "scss", "less"].includes(lang);
}

// Keep offsets aligned with the original SFC while making the block readable by PostCSS.
function withoutLineComments(content: string, lang: string | undefined): string {
  if (lang !== "scss" && lang !== "less") return content;
  return content.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/)|(?<![^\s;{}])\/\/[^\r\n]*/g,
    (match, opaque: string | undefined) => opaque ?? " ".repeat(match.length),
  );
}

function withoutInterpolation(content: string, lang: string | undefined): string {
  if (lang !== "scss" && lang !== "less") return content;
  return content.replace(lang === "scss" ? /#\{[^{}]*\}/g : /@\{[^{}]*\}/g, (match) =>
    "_".repeat(match.length),
  );
}

// PostCSS types every container's `type` as a plain string, so these guards narrow by it.
function isAtRule(node: Node): node is AtRule {
  return node.type === "atrule";
}

function isRule(node: Node): node is Rule {
  return node.type === "rule";
}

function insideDefiningAtRule(node: Node): boolean {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (isAtRule(parent) && definingAtRules.has(parent.name.toLowerCase())) return true;
  return false;
}

function insideThemeScope(node: Node, mode: SelectorMode, lang: string | undefined): boolean {
  const preprocessed = lang === "scss" || lang === "less";
  let checkedSelector = false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isRule(parent) && !checkedSelector) {
      checkedSelector = true;
      if (isThemeSelector(parent.selector, mode)) return true;
    }
    if (!isAtRule(parent)) continue;
    const name = parent.name.toLowerCase();
    if (!groupingAtRules.has(name)) {
      checkedSelector = true;
      if (preprocessed && name !== "scope" && !/^(?:-\w+-)?keyframes$/.test(name)) return false;
    }
    if (name === "media" && isThemeMedia(parent.params)) return true;
    if (name === "variant" && /^(?:dark|light)$/.test(parent.params.trim())) return true;
  }
  return false;
}

function isThemeMedia(params: string): boolean {
  const query = params.replace(/\/\*[\s\S]*?\*\//g, " ").trim();
  if (query.includes("\\")) return false;
  const mediaType = /^(?:only\s+)?(?!not\b|and\b|or\b|only\b)[a-z][\w-]*\s+and\s*/i.exec(query);
  let start = mediaType?.[0].length ?? 0;
  let scoped = false;
  while (query[start] === "(") {
    const end = matchingParen(query, start);
    scoped ||= /^\(\s*prefers-color-scheme\s*:\s*(?:dark|light)\s*\)$/i.test(
      query.slice(start, end),
    );
    if (end === query.length) return scoped;
    const and = /^\s*and(?![\w-])\s*/i.exec(query.slice(end));
    if (!and) return false;
    start = end + and[0].length;
  }
  return false;
}

function isThemeSelector(selector: string, mode: SelectorMode): boolean {
  if (/\\|\/\*/.test(selector)) return false;
  const token = /\[(?:"[^"]*"|'[^']*'|[^\]"'])*\]|(?<!:)(?::global|::v-global)\(|[(),[\]"']/g;
  let scoped = false;
  let globalTheme: boolean | undefined;
  let start = 0;
  for (let match = token.exec(selector); match; match = token.exec(selector)) {
    scoped ||= themeClass.test(selector.slice(start, match.index));
    const text = match[0];
    if (text.endsWith("(")) {
      const open = token.lastIndex - 1;
      token.lastIndex = matchingParen(selector, open);
      if (mode === "scoped" && text !== "(")
        globalTheme ??= isThemeSelector(selector.slice(open + 1, token.lastIndex - 1), "plain");
      else if (mode === "module" && text === ":global(")
        scoped ||= isThemeSelector(selector.slice(open + 1, token.lastIndex - 1), "plain");
    } else if (themeAttribute.test(text)) scoped = true;
    else if (!text.startsWith("[") || text === "[") return false;
    start = token.lastIndex;
  }
  return globalTheme ?? (scoped || themeClass.test(selector.slice(start)));
}

function valueOffset(decl: Declaration): number | undefined {
  const start = decl.source?.start?.offset;
  if (start === undefined) return undefined;
  return start + decl.prop.length + (decl.raws.between ?? ":").length;
}

/** Color literals in one declaration value, with offsets into the value. */
function colorLiterals(value: string, source: string) {
  type Literal = { start: number; end: number; nested: boolean };
  const found: Literal[] = [];
  const functions: Array<{ end: number; stops?: Literal[] }> = [];
  const gradients: Literal[][] = [];
  function record(start: number, end: number) {
    const literal = { start, end, nested: functions.length > 0 };
    found.push(literal);
    functions.at(-1)?.stops?.push(literal);
  }
  let index = 0;
  while (index < value.length) {
    while (functions.length && index >= functions[functions.length - 1].end) functions.pop();
    const char = value[index];
    if (char === '"' || char === "'") {
      index = skipString(value, index);
      continue;
    }
    if (char === "/" && value[index + 1] === "*") {
      const close = value.indexOf("*/", index + 2);
      index = close === -1 ? value.length : close + 2;
      continue;
    }
    if (char === "#") {
      const hex = /^#([\da-f]+)(?![\w-])/i.exec(value.slice(index));
      const before = value[index - 1];
      if (hex && [3, 4, 6, 8].includes(hex[1].length) && !(before && /[\w-]/.test(before)))
        record(index, index + hex[0].length);
      index += hex ? hex[0].length : 1;
      continue;
    }
    const name = /^[a-z][\w-]*(?=\()/i.exec(value.slice(index));
    if (name && !(index > 0 && /[\w-]/.test(value[index - 1]))) {
      const open = index + name[0].length;
      const close = matchingParen(value, open);
      const lower = name[0].toLowerCase();
      if (opaqueFunctions.has(lower)) {
        index = close;
        continue;
      }
      const args = source.slice(open + 1, close - 1).replace(/\/\*[\s\S]*?\*\//g, " ");
      if (colorFunctions.has(lower)) {
        if (!dynamicArgument.test(args) && !relativeColor.test(args)) record(index, close);
        index = close;
        continue;
      }
      // A mix with a variable or the current color follows the theme.
      if (lower === "color-mix" && dynamicArgument.test(args)) {
        index = close;
        continue;
      }
      const stops = gradientFunction.test(lower) ? [] : undefined;
      if (stops) gradients.push(stops);
      functions.push({ end: close, stops });
      index = open + 1;
      continue;
    }
    index++;
  }
  const artwork = new Set<Literal>();
  for (const stops of gradients) {
    const hues = stops.flatMap(({ start, end }) => {
      const rgb = parseRgb(source.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, " "));
      const hue = rgb && rgb[3] > 0 ? hueOf(rgb) : undefined;
      return hue === undefined ? [] : [hue];
    });
    if (hasRainbowHues(hues)) for (const stop of stops) artwork.add(stop);
  }
  return artwork.size ? found.filter((literal) => !artwork.has(literal)) : found;
}

function skipString(value: string, start: number): number {
  const quote = value[start];
  let index = start + 1;
  while (index < value.length && value[index] !== quote) index += value[index] === "\\" ? 2 : 1;
  return index + 1;
}

/** The offset just after the `)` closing the `(` at `open`, or the value's end. */
function matchingParen(value: string, open: number): number {
  let depth = 0;
  let index = open;
  while (index < value.length) {
    const char = value[index];
    if (char === '"' || char === "'") {
      index = skipString(value, index);
      continue;
    }
    if (char === "/" && value[index + 1] === "*") {
      const end = value.indexOf("*/", index + 2);
      index = end === -1 ? value.length : end + 2;
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return index + 1;
    index++;
  }
  return value.length;
}
