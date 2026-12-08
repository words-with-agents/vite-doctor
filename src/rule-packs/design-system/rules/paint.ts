import colors from "tailwindcss/colors";
import { list } from "postcss";
import { isRecord } from "../../../core/internal/utils.js";

/** An sRGB color with 0–255 channels and a 0–1 alpha. */
export type Rgb = [r: number, g: number, b: number, alpha: number];

const named: Partial<Record<string, Rgb>> = {
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
  transparent: [0, 0, 0, 0],
};

const colorKeywords = new Map(
  `aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc
bisque:ffe4c4 black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a
burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50
cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b
darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9
darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc
darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f
darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff
dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0
forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700
goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0
hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa
lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080
lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90
lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa
lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0
lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa
mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371
mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585
midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead
navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500
orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093
papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6
purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1
saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee
sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090
snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8
tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5
yellow:ffff00 yellowgreen:9acd32 transparent:00000000`
    .split(/\s+/)
    .map((entry) => {
      const [name, hex] = entry.split(":");
      return [name, `#${hex}`] as const;
    }),
);

export function namedColorHex(value: string): string | undefined {
  return colorKeywords.get(value.trim().toLowerCase());
}

export function hasLiteralColor(arbitraryValue: string): boolean {
  return literalColors(arbitraryValue).length > 0;
}

/** Color literals in a Tailwind arbitrary value; `nested` marks one inside another function. */
export function literalColors(arbitraryValue: string): Array<{ text: string; nested: boolean }> {
  const value = arbitraryValue
    .replace(/(?<![a-z\d-])var\(\s*--(?:[\w\p{L}\p{N}-]|\\.)+(?=\s*[,)])/giu, "var(")
    .replace(/(?<!\\)_/g, " ");
  const tokens =
    /\burl\((?:\\.|[^\\)])*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[\da-z]+|[-\w]+\(?/gi;
  const found: Array<{ text: string; nested: boolean }> = [];
  for (const { 0: raw, index } of value.matchAll(tokens)) {
    const token = raw.toLowerCase();
    const before = value.slice(0, index);
    const nested = before.split("(").length > before.split(")").length;
    if (colorKeywords.has(token) || /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(token))
      found.push({ text: raw, nested });
    else if (/^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\($/.test(token)) {
      let depth = 0;
      let end = index;
      while (end < value.length && (value[end] !== ")" || --depth > 0))
        if (value[end++] === "(") depth++;
      found.push({ text: value.slice(index, end + 1), nested });
    }
  }
  return found;
}

type ThemePaint = "theme" | "transparent" | undefined;
const variable = /^var\(\s*--((?:[\w\p{L}\p{N}-]|\\.)+)\s*\)$/iu;
const cssFunction = /^([a-z-]+)\((.+)\)$/i;
const dimension =
  /^(?:0|[+-]?(?:\d*\.\d+|\d+)(?:[eE][+-]?\d+)?(?:[a-z]+|%)|(?:calc|min|max|clamp)\(.+\))$/i;
const percentage = /^(?:[+-]?(?:\d*\.\d+|\d+)%|(?:calc|min|max|clamp)\(.+\))$/i;
const borderStyle = /^(?:none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i;
const borderWidth = /^(?:thin|medium|thick)$/i;

function valueParts(value: string): string[] {
  return list.split(value, ["_", " ", "\t", "\n"], false);
}

function combinePaint(operands: readonly ThemePaint[]): ThemePaint {
  if (!operands.length || operands.includes(undefined)) return undefined;
  return operands.includes("theme") ? "theme" : "transparent";
}

function colorPaint(value: string): ThemePaint {
  if (variable.test(value)) return "theme";
  if (/^transparent$/i.test(value)) return "transparent";
  const fn = cssFunction.exec(value);
  if (!fn) return undefined;
  const name = fn[1].toLowerCase();
  if (name === "color-mix") {
    const [method, ...colors] = list.comma(fn[2]);
    if (!/^in(?:_|\s)/i.test(method) || colors.length !== 2) return undefined;
    return combinePaint(
      colors.map((operand) => {
        const parts = valueParts(operand);
        if (percentage.test(parts[0])) parts.shift();
        else if (parts.length === 2 && (percentage.test(parts[1]) || variable.test(parts[1])))
          parts.pop();
        return parts.length === 1 ? colorPaint(parts[0]) : undefined;
      }),
    );
  }
  const [first, origin, ...channels] = valueParts(fn[2]);
  if (
    /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)$/.test(name) &&
    /^from$/i.test(first) &&
    channels.length > 0
  )
    return colorPaint(origin);
  if (/^(?:oklch|oklab|lch|lab)$/.test(name) && !origin && variable.test(first)) return "theme";
  return undefined;
}

function isDeclaredColor(value: string, colorTokens: ReadonlySet<string> | null): boolean {
  const name = variable.exec(value)?.[1];
  return !!(name?.startsWith("color-") && colorTokens?.has(name.slice("color-".length)));
}

function shadowPaint(
  value: string,
  maxLengths: number,
  colorTokens: ReadonlySet<string> | null,
): ThemePaint {
  const parts = valueParts(value).filter((part) => !/^inset$/i.test(part));
  const lengths = parts.filter((part) => dimension.test(part));
  const colors = parts.filter((part) => !dimension.test(part));
  if (lengths.length < 2 || lengths.length > maxLengths || colors.length !== 1) return undefined;
  if (
    lengths.length !== maxLengths &&
    variable.test(colors[0]) &&
    !isDeclaredColor(colors[0], colorTokens)
  )
    return undefined;
  return colorPaint(colors[0]);
}

function gradientPaint(value: string, colorTokens: ReadonlySet<string> | null): ThemePaint {
  const fn = /^(?:repeating-)?(?:linear|radial|conic)-gradient\((.+)\)$/i.exec(value);
  if (!fn) return undefined;
  const stops = list.comma(fn[1]);
  const first = valueParts(stops[0]);
  if (
    stops.length > 2 &&
    (/^(?:to|circle|ellipse|at|closest-side|closest-corner|farthest-side|farthest-corner|from|in)$/i.test(
      first[0],
    ) ||
      dimension.test(first[0]) ||
      (first.length === 1 && variable.test(first[0]) && !isDeclaredColor(first[0], colorTokens)))
  )
    stops.shift();
  if (stops.length < 2) return undefined;
  return combinePaint(
    stops.map((stop) => {
      const [color, ...positions] = valueParts(stop);
      return positions.length <= 2 &&
        positions.every((part) => dimension.test(part) || variable.test(part))
        ? colorPaint(color)
        : undefined;
    }),
  );
}

/** Recognize variables in color slots, not in an unrelated dimension, style, channel or weight. */
export function themeCompositePaint(
  value: string,
  kind: string,
  colorTokens: ReadonlySet<string> | null,
): boolean {
  if (!/var\(/i.test(value)) return false;
  const layers = list.comma(value);
  if (layers.length === 1 && valueParts(value).length === 1 && colorPaint(value) === "theme")
    return true;
  if (/^(?:bg|background(?:-image)?)$/.test(kind))
    return (
      combinePaint(
        layers.map((layer) =>
          valueParts(layer).length === 1
            ? (gradientPaint(layer, colorTokens) ?? colorPaint(layer))
            : undefined,
        ),
      ) === "theme"
    );
  if (kind.endsWith("shadow"))
    return (
      combinePaint(
        layers.map((layer) =>
          shadowPaint(layer, /^(?:drop|text)-shadow$/.test(kind) ? 3 : 4, colorTokens),
        ),
      ) === "theme"
    );
  if (kind === "filter") {
    const filters = valueParts(value);
    const shadows = filters.filter((part) => /^drop-shadow\(/i.test(part));
    return (
      filters.every((part) =>
        /^(?:blur|brightness|contrast|drop-shadow|grayscale|hue-rotate|invert|opacity|saturate|sepia)\(.+\)$/i.test(
          part,
        ),
      ) &&
      combinePaint(
        shadows.map((part) => shadowPaint(part.slice("drop-shadow(".length, -1), 3, colorTokens)),
      ) === "theme"
    );
  }
  if (/^(?:border(?:-.+)?|outline)$/.test(kind) && !kind.endsWith("-color")) {
    const parts = valueParts(value);
    const widths = parts.filter((part) => dimension.test(part) || borderWidth.test(part));
    const styles = parts.filter((part) => borderStyle.test(part));
    const colors = parts.filter((part) => !widths.includes(part) && !styles.includes(part));
    return (
      colors.length === 1 &&
      colorPaint(colors[0]) === "theme" &&
      (!variable.test(colors[0]) || (widths.length === 1 && styles.length === 1))
    );
  }
  return false;
}

export function parseRgb(text: string): Rgb | undefined {
  const value = text.trim().toLowerCase();
  const namedColor = Object.hasOwn(named, value) ? named[value] : undefined;
  if (namedColor) return namedColor;
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(value)?.[1];
  if (hex) {
    const pairs = hex.length <= 4 ? hex.split("").map((c) => c + c) : hex.match(/../g);
    // The pattern above admits only 6 or 8 hex digits here, so `match` finds three or four pairs.
    const [r, g, b, a = "ff"] = pairs ?? [];
    return [parseInt(r, 16), parseInt(g, 16), parseInt(b, 16), parseInt(a, 16) / 255];
  }
  const fn = /^(rgba?|hsla?|oklch|oklab)\((.*)\)$/s.exec(value);
  if (!fn) return undefined;
  const args = fn[2];
  const [channels, alphaText] = args.includes("/")
    ? [args.slice(0, args.lastIndexOf("/")), args.slice(args.lastIndexOf("/") + 1)]
    : [args, undefined];
  const parts = channels.split(/[\s,]+/).filter(Boolean);
  const alphaPart = alphaText ?? (parts.length === 4 ? parts.pop() : undefined);
  if (parts.length !== 3) return undefined;
  const alpha = alphaPart === undefined ? 1 : parseAlpha(alphaPart);
  const [x, y, z] = [
    /^hsla?$/.test(fn[1]) ? hueDegrees(parts[0]) : number(parts[0], 1),
    number(parts[1], 1),
    fn[1] === "oklch" ? hueDegrees(parts[2]) : number(parts[2], 1),
  ];
  if (alpha === undefined || x === undefined || y === undefined || z === undefined)
    return undefined;
  // Each part already parsed above, so a percentage part parses at any scale.
  const pct = (part: string, scale: number) =>
    part.endsWith("%") ? number(part, scale) : undefined;
  switch (fn[1]) {
    case "rgb":
    case "rgba":
      return [pct(parts[0], 255) ?? x, pct(parts[1], 255) ?? y, pct(parts[2], 255) ?? z, alpha];
    case "hsl":
    case "hsla":
      return [...fromHsl(x, pct(parts[1], 1) ?? y / 100, pct(parts[2], 1) ?? z / 100), alpha];
    case "oklch": {
      const chroma = pct(parts[1], 0.4) ?? y;
      const hue = (z * Math.PI) / 180;
      return [
        ...fromOklab(pct(parts[0], 1) ?? x, chroma * Math.cos(hue), chroma * Math.sin(hue)),
        alpha,
      ];
    }
    default:
      return [
        ...fromOklab(pct(parts[0], 1) ?? x, pct(parts[1], 0.4) ?? y, pct(parts[2], 0.4) ?? z),
        alpha,
      ];
  }
}

const numericPart = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]*|%)$/;

function number(text: string, percentScale: number): number | undefined {
  const match = numericPart.exec(text.trim());
  if (!match) return text.trim() === "none" ? 0 : undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  if (match[2] === "%") return (value / 100) * percentScale;
  if (!match[2]) return value;
}

function hueDegrees(text: string): number | undefined {
  if (text === "none") return 0;
  const match = numericPart.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  switch (match[2]) {
    case "":
    case "deg":
      return value % 360;
    case "grad":
      return (value % 400) * 0.9;
    case "rad":
      return ((value % (2 * Math.PI)) * 180) / Math.PI;
    case "turn":
      return (value % 1) * 360;
  }
}

export function alphaOf(color: string): number | undefined {
  if (color.startsWith("#")) return parseRgb(color)?.[3];
  const args = color
    .slice(color.indexOf("(") + 1, color.lastIndexOf(")"))
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  const slash = args.lastIndexOf("/");
  const commas = args.split(",");
  const alpha = slash !== -1 ? args.slice(slash + 1) : commas.length === 4 ? commas[3] : undefined;
  return alpha === undefined ? 1 : parseAlpha(alpha);
}

function parseAlpha(text: string): number | undefined {
  const alpha = number(text.toLowerCase(), 1);
  return alpha === undefined ? undefined : Math.max(0, Math.min(1, alpha));
}

function fromHsl(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + (((h % 360) + 360) % 360) / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

function fromOklab(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const gamma = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** Whether two colors paint the same, ignoring alpha and allowing only conversion error. */
export function samePaint(a: Rgb, b: Rgb): boolean {
  return [0, 1, 2].every((index) => Math.abs(a[index] - b[index]) <= 0.0001);
}

/** The color Tailwind v4's default palette renders for a name such as `slate-600` or `white`. */
export function tailwindPaletteColor(name: string): Rgb | undefined {
  const [hue, shade] = name.split("-");
  const entry: unknown = colors[hue as keyof typeof colors];
  const value = !name.includes("-") ? entry : isRecord(entry) ? entry[shade] : undefined;
  return typeof value === "string" ? parseRgb(value) : undefined;
}

/** The default Tailwind v4 palette entry that paints this color, such as `amber-800` for `#973c00`. */
export function tailwindPaletteName(rgb: Rgb): string | undefined {
  if (rgb[3] !== 1) return undefined;
  const hex = hexColor(rgb);
  for (const [hue, shades] of Object.entries(colors)) {
    if (typeof shades === "string") {
      const shadeRgb = parseRgb(shades);
      if (shadeRgb && hexColor(shadeRgb) === hex) return hue;
    }
    if (!isRecord(shades)) continue;
    for (const [shade, value] of Object.entries(shades)) {
      const shadeRgb = typeof value === "string" ? parseRgb(value) : undefined;
      if (shadeRgb && hexColor(shadeRgb) === hex) return `${hue}-${shade}`;
    }
  }
  return undefined;
}

/** A fill white text reads on at 7:1 or better, so no mode changes what sits on it. */
export function isDarkFill([r, g, b]: Rgb): boolean {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) <= 0.1;
}

export function hexColor(rgb: Rgb): string {
  const channel = (value: number) =>
    Math.round(Math.max(0, Math.min(255, value)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(rgb[0])}${channel(rgb[1])}${channel(rgb[2])}${rgb[3] === 1 ? "" : channel(rgb[3] * 255)}`;
}

// A gradient through three hues at least this far apart reads as a rainbow, not a themed surface.
const hueSpread = 30;

/** The HSL hue of a color in degrees, or undefined for a gray. */
export function hueOf([r, g, b]: Rgb): number | undefined {
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  if (chroma < 40) return undefined;
  const sector =
    max === r
      ? ((g - b) / chroma + 6) % 6
      : max === g
        ? (b - r) / chroma + 2
        : (r - g) / chroma + 4;
  return sector * 60;
}

/** For each starting hue, the next two earliest eligible hues leave the most room for the wraparound gap. */
export function hasRainbowHues(hues: readonly number[]): boolean {
  if (hues.length < 3) return false;
  const sorted = hues.toSorted((left, right) => left - right);
  let second = 1;
  let third = 2;
  for (const first of sorted) {
    while (second < sorted.length && sorted[second] - first < hueSpread) second++;
    if (second === sorted.length) return false;
    while (third < sorted.length && sorted[third] - sorted[second] < hueSpread) third++;
    if (third === sorted.length) return false;
    if (360 - (sorted[third] - first) >= hueSpread) return true;
  }
  return false;
}
