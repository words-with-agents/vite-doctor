import { parseSync } from "oxc-parser";
import { dirname, extname, join, resolve } from "pathe";
import { parse as parseCss } from "postcss";
import { minVersion, satisfies, subset, validRange } from "semver";
import type { RuleContext } from "../../../core/index.js";
import { propertyKey, TYPE_AND_PARENS, unwrapExpression, walk } from "../../../core/ast.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { ownerRoot } from "./inventory.js";
import { arbitraryUtility, baseUtility } from "./tailwind.js";

/** How Doctor reads an arbitrary value against the project's scale, when it differs from @shadcn/lint. */
export type ScaleReading =
  | { messageId: "arbitraryValueWithScale"; replacement: string; scaleBasis?: string }
  | { messageId: "arbitraryValueNearScale"; suggestions: string; scaleBasis?: string }
  | { messageId: "arbitraryValue" };

/**
 * @shadcn/lint reads the scale of Tailwind v4, where every quarter step exists. Tailwind v3 has a
 * fixed list of steps, and both versions name some percentages and scale factors that @shadcn/lint
 * leaves as one-off values.
 */
export function readScale(
  ctx: RuleContext,
  version: TailwindVersion | undefined,
  messageId: string | undefined,
  data: Record<string, unknown>,
): ScaleReading | undefined {
  const className = data.className;
  const scaleComparison =
    messageId === "arbitraryValueWithScale" || messageId === "arbitraryValueNearScale";
  if (typeof className !== "string" || (!scaleComparison && messageId !== "arbitraryValue"))
    return undefined;
  const generic = { messageId: "arbitraryValue" } as const;
  if (!version) return scaleComparison ? generic : undefined;
  const equivalent = namedKeywordOrLineHeight(className, version);
  if (equivalent) return { messageId: "arbitraryValueWithScale", replacement: equivalent };
  if (version.major === 3) {
    const spacing = v3Spacing(ctx, className, version.minor);
    if (spacing) return spacing;
  }
  if (scaleComparison) {
    const utility = arbitraryParts.exec(className)?.[4] ?? "";
    const key = themeKey(utility) ?? (/^text$/.test(utility) ? "fontSize" : "borderRadius");
    return version.major === 3 || customizesTheme(ctx, key) ? generic : undefined;
  }
  const replacement = namedCandidate(ctx, className, version.major);
  return replacement ? { messageId: "arbitraryValueWithScale", replacement } : undefined;
}

type TailwindVersion = { major: 3 | 4; minor: number; patch: number };

export function tailwindVersion(ctx: RuleContext): TailwindVersion | undefined {
  const root = ownerRoot(ctx);
  const packages = projectWorkspacePackages(ctx.project);
  for (const dir of new Set([root, "."])) {
    const deps = packages.find((item) => item.root === dir)?.packages ?? {};
    if ("tailwindcss" in deps) {
      const version = rangeInMajor(deps.tailwindcss);
      if (version?.major !== 3 && version?.major !== 4) return undefined;
      return { major: version.major, minor: version.minor, patch: version.patch };
    }
    for (const [name, firstV4] of [
      ["@nuxtjs/tailwindcss", 7],
      ["@nuxt/ui", 3],
      ["@nuxt/ui-pro", 3],
    ] as const) {
      if (!(name in deps)) continue;
      const version = rangeInMajor(deps[name]);
      if (!version) return undefined;
      return { major: version.major < firstV4 ? 3 : 4, minor: 0, patch: 0 };
    }
  }
  return undefined;
}

export function rangeInMajor(range: string | undefined) {
  if (!range || !validRange(range)) return undefined;
  const minimum = minVersion(range);
  return minimum &&
    !minimum.prerelease.length &&
    satisfies(minimum, range) &&
    subset(range, `${minimum.major}.x`)
    ? minimum
    : undefined;
}

// Tailwind v3's default spacing keys, in px.
const v3SpacingSteps = new Map<string, number>([
  ["0", 0],
  ["px", 1],
  ...[0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40]
    .concat([44, 48, 52, 56, 60, 64, 72, 80, 96])
    .map((step): [string, number] => [String(step), step * 4]),
]);
const v3LeadingSteps = new Map(
  [3, 4, 5, 6, 7, 8, 9, 10].map((step): [string, number] => [String(step), step * 4]),
);

// The v3 theme key each spacing utility reads, which a config can extend or replace.
const v3ThemeKeys: [RegExp, string][] = [
  [/^scroll-m[xytrblse]?$/, "scrollMargin"],
  [/^scroll-p[xytrblse]?$/, "scrollPadding"],
  [/^(?:m[xytrblse]?)$/, "margin"],
  [/^(?:p[xytrblse]?)$/, "padding"],
  [/^w$/, "width"],
  [/^h$/, "height"],
  [/^min-w$/, "minWidth"],
  [/^max-w$/, "maxWidth"],
  [/^min-h$/, "minHeight"],
  [/^max-h$/, "maxHeight"],
  [/^size$/, "size"],
  [/^(?:inset(?:-[xy])?|top|right|bottom|left|start|end)$/, "inset"],
  [/^translate-[xy]$/, "translate"],
  [/^basis$/, "flexBasis"],
  [/^indent$/, "textIndent"],
  [/^gap(?:-[xy])?$/, "gap"],
  [/^space-[xy]$/, "space"],
  [/^leading$/, "lineHeight"],
];

const arbitraryParts = /^(.*?)(!?)(-?)([a-z]+(?:-[a-z]+)*)-\[([^\]]+)\](!?)$/;
const themeKey = (utility: string) => v3ThemeKeys.find(([pattern]) => pattern.test(utility))?.[1];
const at16px = " (assuming a 16px root font size)";

function v3Spacing(ctx: RuleContext, className: string, minor: number): ScaleReading | undefined {
  const parts = arbitraryParts.exec(className);
  if (!parts || !/^\d+(?:\.\d+)?px$/.test(parts[5])) return undefined;
  const [, variants, leading, negative, utility, value, trailing] = parts;
  const key = themeKey(utility);
  if (!key) return undefined;
  if (
    (minor < 3 && /^(?:(?:scroll-)?[mp][se]|start|end)$/.test(utility)) ||
    (minor < 4 && /^(?:size|min-w|min-h|max-w)$/.test(utility)) ||
    (negative &&
      !/^(?:m|scroll-m|inset|top|right|bottom|left|start|end|translate-|space-|indent)/.test(
        utility,
      )) ||
    customizesTheme(ctx, key)
  )
    return { messageId: "arbitraryValue" };
  const steps = key === "lineHeight" ? v3LeadingSteps : v3SpacingSteps;
  const px = Number.parseFloat(value);
  const toClass = (name: string) => `${variants}${leading}${negative}${utility}-${name}${trailing}`;
  const exact = [...steps].find(([, stepPx]) => stepPx === px);
  if (exact)
    return {
      messageId: "arbitraryValueWithScale",
      replacement: toClass(exact[0]),
      scaleBasis: exact[0] === "px" || exact[0] === "0" ? "" : at16px,
    };
  const suggestions = [...steps]
    .toSorted(([, a], [, b]) => Math.abs(a - px) - Math.abs(b - px) || a - b)
    .slice(0, 2)
    .map(([name, stepPx]) => `${toClass(name)} (${negative ? -stepPx : stepPx}px)`)
    .join(", ");
  return { messageId: "arbitraryValueNearScale", suggestions, scaleBasis: at16px };
}

const configFiles = ["tailwind.config", "nuxt.config"].flatMap((name) =>
  ["js", "cjs", "mjs", "ts", "cts", "mts"].map((extension) => `${name}.${extension}`),
);

/** Whether a Tailwind config may change the v3 steps `key` reads. Doctor never runs the config. */
function customizesTheme(ctx: RuleContext, key: string): boolean {
  const pattern = new RegExp(`\\b(?:spacing|presets|corePlugins|${key})\\b`);
  return projectConfigs(ctx).some((file) => pattern.test(ctx.fs.readText(file) ?? ""));
}

function projectConfigs(ctx: RuleContext): string[] {
  const roots = new Set([join(ctx.project.root, ownerRoot(ctx)), ctx.project.root]);
  return [...roots].flatMap((root) => configFiles.map((file) => join(root, file)));
}

const keywordColorUtilities =
  /^(?:bg|text|border(?:-[xytrblse]|-b[se])?|divide|ring(?:-offset)?|inset-ring|outline|decoration|accent|caret|fill|stroke|from|via|to|placeholder)$/;

function namedKeywordOrLineHeight(
  className: string,
  { major, minor, patch }: TailwindVersion,
): string | undefined {
  if (major !== 4) return undefined;
  const parts = arbitraryUtility(className);
  if (!parts || parts.negative) return undefined;
  const { variants, leading, utility, hint, value, modifier, trailing } = parts;
  const named = (suffix: string) =>
    `${variants}${leading}${utility}-${suffix}${modifier}${trailing}`;
  if (
    (minor > 1 || (minor === 1 && patch >= 5)) &&
    !hint &&
    !modifier &&
    /^(?:min-|max-)?h$/.test(utility) &&
    /^\+?(?:\d*\.\d+|\d+)lh$/i.test(value) &&
    Number(value.slice(0, -2)) === 1
  )
    return named("lh");
  const keyword = value.toLowerCase();
  if (
    (hint && hint !== "color") ||
    (keyword !== "inherit" && keyword !== "currentcolor") ||
    !keywordColorUtilities.test(utility)
  )
    return undefined;
  return named(keyword === "inherit" ? "inherit" : "current");
}

const fractions = new Map([
  [50, "1/2"],
  [25, "1/4"],
  [75, "3/4"],
  [100, "full"],
]);
// Utilities that name these fractions in both Tailwind v3 and v4.
const fractionUtilities = /^(?:inset(?:-[xy])?|top|right|bottom|left|translate-[xy]|w|h|basis)$/;
const signedUtilities = /^(?:inset(?:-[xy])?|top|right|bottom|left|translate-[xy])$/;
const v3ScaleSteps = new Set([0, 50, 75, 90, 95, 100, 105, 110, 125, 150]);

function namedCandidate(ctx: RuleContext, className: string, major: 3 | 4): string | undefined {
  const parts = arbitraryParts.exec(className);
  if (!parts) return undefined;
  const [, variants, leading, outerSign, utility, inner, trailing] = parts;
  const named = (sign: string, name: string) =>
    `${variants}${leading}${sign}${utility}-${name}${trailing}`;
  const percent = /^(-?)(\d+(?:\.\d+)?)%$/.exec(inner);
  if (percent && fractionUtilities.test(utility)) {
    const negative = (outerSign === "-") !== (percent[1] === "-");
    if (negative && !signedUtilities.test(utility)) return undefined;
    const name = fractions.get(Number(percent[2]));
    // Every fraction utility has a v3 theme key, so `themeKey` finds one.
    return name && !customizesTheme(ctx, themeKey(utility)!)
      ? named(negative ? "-" : "", name)
      : undefined;
  }
  const factor = /^(\d*\.?\d+)$/.exec(inner);
  if (factor && !outerSign && (major === 3 ? /^scale(?:-[xy])?$/ : /^scale-[xy]$/).test(utility)) {
    const value = Number(factor[1]);
    const step = Math.round(value * 100);
    if (step / 100 !== value || customizesTheme(ctx, "scale")) return undefined;
    return major === 4 || v3ScaleSteps.has(step) ? named("", String(step)) : undefined;
  }
  return undefined;
}

// The theme namespaces each utility reads named steps from: `--border-width-*` in a v4 `@theme`,
// `borderWidth` in a v3 config.
const widthScales: Partial<Record<string, string[]>> = {
  border: ["border-width"],
  "divide-x": ["divide-width", "border-width"],
  "divide-y": ["divide-width", "border-width"],
  outline: ["outline-width"],
  ring: ["ring-width"],
  "inset-ring": ["ring-width"],
  "ring-offset": ["ring-offset-width"],
  decoration: ["text-decoration-thickness"],
  stroke: ["stroke-width"],
  w: ["width", "container", "spacing"],
  h: ["height", "spacing"],
  size: ["size", "spacing"],
  "min-w": ["min-width", "container", "spacing"],
  "min-h": ["min-height", "spacing"],
  "max-w": ["max-width", "container", "spacing"],
  "max-h": ["max-height", "spacing"],
};

/**
 * Hairlines fall between default scale steps. Tailwind v4 also has numeric border and stroke
 * utilities that don't require a theme token. Neither exemption applies to declared steps.
 */
export function isUnscaledWidth(
  ctx: RuleContext,
  className: string,
  themeFile: string | null,
  version: TailwindVersion | undefined,
): boolean {
  const parts = arbitraryUtility(className);
  if (!parts || parts.negative || parts.modifier) return false;
  const v4 = version?.major === 4;
  const utility = parts.utility.replace(
    v4 ? /^border-(?:[xytrblse]|bs|be)$/ : /^border-[xytrblse]$/,
    "border",
  );
  const scales = widthScales[utility];
  if (!scales) return false;
  const value = /^(\d*\.?\d+)(px)?$/.exec(parts.value);
  if (!value || (!value[2] && utility !== "stroke")) return false;
  if (
    parts.hint &&
    (!v4 ||
      !(
        (utility === "border" && parts.hint === "length") ||
        (utility === "stroke" && parts.hint === (value[2] ? "length" : "number"))
      ))
  )
    return false;
  const width = Number(value[1]);
  const hairline = width > 0 && width < 2 && !Number.isInteger(width);
  const wholeWidth =
    v4 && Number.isInteger(width) && (utility === "border" || (utility === "stroke" && !value[2]));
  return (
    (hairline || wholeWidth) &&
    !declaresWidthStep(ctx, themeFile, scales, width, utility === "stroke", version)
  );
}

export function isUnthemedStrokeWidth(
  ctx: RuleContext,
  className: string,
  themeFile: string | null,
  version: TailwindVersion | undefined,
): boolean {
  const value = /^!?\[stroke-width:([^\]]+)\]!?$/.exec(baseUtility(className))?.[1];
  if (value === undefined) return false;
  const width = pixels(value, true);
  return (
    width === undefined ||
    !declaresWidthStep(ctx, themeFile, widthScales.stroke!, width, true, version)
  );
}

function declaresWidthStep(
  ctx: RuleContext,
  themeFile: string | null,
  scales: string[],
  width: number,
  unitless: boolean,
  version: TailwindVersion | undefined,
): boolean {
  if (themeFile !== null && stylesheetDeclaresStep(ctx, themeFile, scales, width, unitless)) {
    return true;
  }
  const configs = version?.major === 4 ? stylesheetConfigs(ctx, themeFile) : projectConfigs(ctx);
  return configs.some((file) => configDeclaresStep(ctx, file, scales, width, unitless));
}

function stylesheetConfigs(ctx: RuleContext, themeFile: string | null): readonly string[] {
  if (themeFile === null) return [];
  const key = `design-system:width-theme-configs:${themeFile}`;
  const cached = ctx.cache.get<readonly string[]>(key);
  if (cached) return cached;
  const configs = new Set<string>();
  const visited = new Set<string>();
  const visit = (file: string): boolean => {
    if (visited.has(file)) return true;
    const text = ctx.fs.readText(file);
    if (text === undefined) return false;
    visited.add(file);
    let css;
    try {
      css = parseCss(text);
    } catch {
      return true;
    }
    const relative = /^\.{1,2}\//;
    css.walkAtRules("config", (rule) => {
      if (rule.parent?.type !== "root") return;
      const match = /^(?:"([^"]+)"|'([^']+)')$/.exec(rule.params);
      const entry = match?.[1] ?? match?.[2];
      if (entry && relative.test(entry)) configs.add(resolve(dirname(file), entry));
    });
    css.walkAtRules("import", (rule) => {
      const match = /^(?:"([^"]+)"|'([^']+)')/.exec(rule.params);
      const entry = match?.[1] ?? match?.[2];
      if (!entry || !relative.test(entry)) return;
      const imported = resolve(dirname(file), entry);
      if (!visit(imported) && !extname(imported)) visit(`${imported}.css`);
    });
    return true;
  };
  visit(themeFile);
  const files = [...configs];
  ctx.cache.set(key, files);
  return files;
}

function stylesheetDeclaresStep(
  ctx: RuleContext,
  file: string,
  scales: string[],
  width: number,
  unitless: boolean,
): boolean {
  const declarations = themeDeclarations(ctx, file);
  const named = new RegExp(`^--(?:${scales.join("|")})-[\\w-]+$`);
  for (const [name, value] of declarations) {
    if (named.test(name) && matchesWidth(value, width, unitless)) return true;
  }
  // A v4 `--spacing` sets the unit spacing utilities multiply in quarter steps.
  const unit = scales.includes("spacing") ? pixels(declarations.get("--spacing") ?? "") : undefined;
  return !!unit && Number.isInteger(Math.round(((width * 4) / unit) * 1e6) / 1e6);
}

function themeDeclarations(ctx: RuleContext, file: string): Map<string, string> {
  const key = `design-system:hairline-theme:${file}`;
  const cached = ctx.cache.get<Map<string, string>>(key);
  if (cached) return cached;
  const declarations = new Map<string, string>();
  try {
    parseCss(ctx.fs.readText(file) ?? "").walkDecls(/^--/, (decl) => {
      if (decl.parent?.type === "atrule" && decl.parent.name === "theme") {
        declarations.set(decl.prop, decl.value);
      }
    });
  } catch {
    declarations.clear();
  }
  ctx.cache.set(key, declarations);
  return declarations;
}

function configDeclaresStep(
  ctx: RuleContext,
  file: string,
  scales: string[],
  width: number,
  unitless: boolean,
): boolean {
  const steps = configSteps(ctx, file);
  return scales.some((scale) => {
    const key = scale.replace(/-(\w)/g, (_, char: string) => char.toUpperCase());
    return steps.get(key)?.some((value) => matchesWidth(value, width, unitless));
  });
}

function configSteps(ctx: RuleContext, file: string): Map<string, string[]> {
  const key = `design-system:hairline-config:${file}`;
  const cached = ctx.cache.get<Map<string, string[]>>(key);
  if (cached) return cached;
  const steps = new Map<string, string[]>();
  const source = ctx.fs.readText(file);
  if (source) {
    const { program, errors } = parseSync(file, source, { sourceType: "unambiguous" });
    if (!errors.length) {
      walk(program, (node) => {
        if (node.type !== "Property") return;
        const scale = unwrapExpression(node.value, TYPE_AND_PARENS);
        if (scale.type !== "ObjectExpression") return;
        const name = propertyKey(node.key, node.computed);
        if (!name) return;
        for (const entry of scale.properties) {
          if (entry.type !== "Property") continue;
          const literal = unwrapExpression(entry.value, TYPE_AND_PARENS);
          if (literal.type !== "Literal") continue;
          const value = literal.value;
          if (typeof value !== "string" && typeof value !== "number") continue;
          const values = steps.get(name) ?? [];
          values.push(String(value));
          steps.set(name, values);
        }
      });
    }
  }
  ctx.cache.set(key, steps);
  return steps;
}

function matchesWidth(text: string, width: number, unitless: boolean): boolean {
  const value = pixels(text, unitless);
  return value !== undefined && Math.abs(value - width) < 1e-6;
}

function pixels(text: string, unitless = false): number | undefined {
  const match = /^(\d*\.?\d+)(px|rem)?$/.exec(text.trim());
  return match && (match[2] || unitless)
    ? Number(match[1]) * (match[2] === "rem" ? 16 : 1)
    : undefined;
}
