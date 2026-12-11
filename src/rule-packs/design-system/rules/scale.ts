import { parseSync, type Expression } from "oxc-parser";
import { dirname, join, resolve } from "pathe";
import { list, parse as parseCss } from "postcss";
import { minVersion, satisfies, subset, validRange } from "semver";
import stockIndex from "tailwindcss/index.css?raw";
import tailwindPlugin from "tailwindcss/plugin";
import stockPreflight from "tailwindcss/preflight.css?raw";
import stockTheme from "tailwindcss/theme.css?raw";
import stockUtilities from "tailwindcss/utilities.css?raw";
import type { RuleContext } from "../../../core/index.js";
import { propertyKey, TYPE_AND_PARENS, unwrapExpression, walk } from "../../../core/ast.js";
import { projectWorkspacePackages } from "../../../core/internal/applicability.js";
import { resolvePackageCss } from "./class-evidence.js";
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

type WidthTheme = ReadonlyMap<string, string> | null;
type ScaleTheme = {
  widths: WidthTheme;
  namespaceSteps: ReadonlySet<string>;
  incomplete: boolean;
};

const namespaceRoots = /^(?:opacity|(?:rotate|scale|skew)(?:-[xyz])?|flex|grow|shrink)$/;
const nativeNamespaceRoots = ["opacity", "rotate", "scale", "skew"] as const;
const unreadPlugin = tailwindPlugin.withOptions(() => () => {});
type LoadDesignSystem = (typeof import("tailwindcss"))["__unstable__loadDesignSystem"];
type ScaleDesign = Awaited<ReturnType<LoadDesignSystem>>;
let stockDesign: ReturnType<LoadDesignSystem> | undefined;

export function readEmScale(
  parts: NonNullable<ReturnType<typeof arbitraryUtility>>,
  theme: WidthTheme | undefined,
): ScaleReading | undefined {
  const { variants, leading, negative, utility, value, hint, modifier, trailing } = parts;
  if (!theme || negative || (hint && hint !== "length") || (modifier && utility !== "text"))
    return undefined;
  const valueInEm = emAmount(value);
  if (valueInEm === undefined) return undefined;
  const prefix =
    utility === "text"
      ? "--text-"
      : /^rounded(?:-(?:[setrbl]|[tb][rl]|[se][se]))?$/.test(utility)
        ? "--radius-"
        : undefined;
  if (!prefix) return undefined;
  for (const [name, step] of theme) {
    if (!name.startsWith(prefix) || emAmount(step) !== valueInEm) continue;
    const suffix = name.slice(prefix.length);
    if (!/^[\w-]+$/.test(suffix) || suffix.includes("--")) continue;
    return {
      messageId: "arbitraryValueWithScale",
      replacement: `${variants}${leading}${utility}-${suffix}${modifier}${trailing}`,
      scaleBasis: "",
    };
  }
  return undefined;
}

function emAmount(value: string): number | undefined {
  const match = /^([+-]?(?:\d*\.\d+|\d+))em$/i.exec(value.trim());
  return match ? Number(match[1]) : undefined;
}

const stockStylesheets = new Map([
  ["tailwindcss/index.css", stockIndex],
  ["tailwindcss/preflight.css", stockPreflight],
  ["tailwindcss/theme.css", stockTheme],
  ["tailwindcss/utilities.css", stockUtilities],
]);

function readStylesheet(ctx: RuleContext, id: string, base: string) {
  const stockPath =
    id === "tailwindcss" ? "tailwindcss/index.css" : id.replace(/(?:\.css)?$/, ".css");
  const stock = stockStylesheets.get(stockPath);
  if (stock !== undefined) return { path: stockPath, base, content: stock };
  // `#build/` is Nuxt's build directory, where modules such as Nuxt UI generate their theme.
  const path = /^\.{1,2}\//.test(id)
    ? resolve(base, id)
    : id.startsWith("#build/")
      ? resolve(ctx.project.root, ownerRoot(ctx), ".nuxt", id.slice(7))
      : resolvePackageCss(ctx.fs, base, id, "tailwind");
  if (!path) return undefined;
  const file = ctx.fs.stat(path)?.isFile() ? path : `${path}.css`;
  const stylesheet = ctx.fs.realpath(file) ?? file;
  const content = ctx.fs.readText(stylesheet);
  if (content !== undefined) return { path: stylesheet, base: dirname(stylesheet), content };
}

export type CandidateEvidence = "present" | "missing" | "unknown";

interface CompiledCandidate {
  existence: CandidateEvidence;
  colorProperties: ReadonlySet<string>;
  complete: boolean;
}

const colorProperty = /^(?:color|[\w-]+-color|fill|stroke|--tw-gradient-(?:from|via|to))$/;

export function v4CandidateEvidence(ctx: RuleContext, file: string) {
  const key = `design-system:candidate-theme:${file}`;
  let pending = ctx.cache.get<ReturnType<typeof compileCandidateTheme>>(key);
  if (!pending) {
    pending = compileCandidateTheme(ctx, file);
    ctx.cache.set(key, pending);
  }
  return pending;
}

async function compileCandidateTheme(ctx: RuleContext, file: string) {
  const css = ctx.fs.readText(file);
  if (css === undefined) return undefined;
  let incomplete = false;
  try {
    const { __unstable__loadDesignSystem } = await import("tailwindcss");
    const design = await __unstable__loadDesignSystem(css, {
      base: dirname(file),
      async loadStylesheet(id, base) {
        const sheet = readStylesheet(ctx, id, base);
        if (sheet) return sheet;
        incomplete = true;
        return { path: resolve(base, id), base, content: "" };
      },
      async loadModule(id, base, kind) {
        incomplete = true;
        return { path: id, base, module: kind === "plugin" ? unreadPlugin : {} };
      },
    });
    const candidates = new Map<string, CompiledCandidate>();
    return (candidate: string): CompiledCandidate => {
      const cached = candidates.get(candidate);
      if (cached) return cached;
      const generated = design.candidatesToCss([candidate])[0];
      const existence = generated ? "present" : incomplete ? "unknown" : "missing";
      const colorProperties = new Set<string>();
      if (generated) {
        parseCss(generated).walkDecls(colorProperty, ({ prop, parent }) => {
          if (parent?.type !== "atrule" || parent.name !== "property") colorProperties.add(prop);
        });
      }
      const evidence: CompiledCandidate = { existence, colorProperties, complete: !incomplete };
      candidates.set(candidate, evidence);
      return evidence;
    };
  } catch {
    return undefined;
  }
}

export function v4ScaleTheme(ctx: RuleContext, file: string): Promise<ScaleTheme> {
  const key = `design-system:scale-theme:${file}`;
  let pending = ctx.cache.get<Promise<ScaleTheme>>(key);
  if (!pending) {
    pending = compileScaleTheme(ctx, file);
    ctx.cache.set(key, pending);
  }
  return pending;
}

async function compileScaleTheme(ctx: RuleContext, file: string): Promise<ScaleTheme> {
  const unreadable = { widths: null, namespaceSteps: new Set<string>(), incomplete: true };
  const css = ctx.fs.readText(file);
  if (css === undefined) return unreadable;
  const { __unstable__loadDesignSystem } = await import("tailwindcss");
  const incomplete = { widths: false, namespaces: false };
  try {
    const design = await __unstable__loadDesignSystem(css, {
      base: dirname(file),
      async loadStylesheet(id, base) {
        const sheet = readStylesheet(ctx, id, base);
        if (sheet) return sheet;
        incomplete.widths = incomplete.namespaces = true;
        return { path: resolve(base, id), base, content: "" };
      },
      async loadModule(id, base, kind) {
        if (kind === "config") {
          const path = resolveScaleConfig(ctx, id, base);
          if (path) {
            const source = ctx.fs.readText(path);
            const config = source === undefined ? undefined : literalScaleConfig(path, source);
            if (config) {
              incomplete.widths ||= config.widthsIncomplete;
              incomplete.namespaces ||= config.namespacesIncomplete;
              return { path, base: dirname(path), module: { theme: config.theme } };
            }
          }
        }
        incomplete.widths = incomplete.namespaces = true;
        return { path: id, base, module: kind === "plugin" ? unreadPlugin : {} };
      },
    });
    const namespaceSteps = new Set<string>();
    const stock = await (stockDesign ??= __unstable__loadDesignSystem(""));
    for (const root of design.utilities.keys("functional")) {
      if (!namespaceRoots.test(root)) continue;
      const family = nativeNamespaceRoots.find(
        (name) => root === name || root.startsWith(`${name}-`),
      );
      const stockGroups = stock.utilities.getCompletions(root).length;
      const groups = design.utilities.getCompletions(root).slice(stockGroups);
      if (
        (family && design.theme.keysInNamespaces([`--${family}`]).length) ||
        groups.some(({ values }) => values.some((value) => value !== null))
      )
        namespaceSteps.add(root);
    }
    for (const name of design.utilities.keys("static")) {
      if (stock.utilities.has(name, "static")) continue;
      for (let split = name.lastIndexOf("-"); split > 0; split = name.lastIndexOf("-", split - 1)) {
        const root = name.slice(0, split);
        if (!namespaceRoots.test(root)) continue;
        if (!namespaceSteps.has(root) && staticScaleStep(design, name, root))
          namespaceSteps.add(root);
        break;
      }
    }
    return {
      widths: incomplete.widths
        ? null
        : new Map([...design.theme.entries()].map(([key, { value }]) => [key, value])),
      namespaceSteps,
      incomplete: incomplete.namespaces,
    };
  } catch {
    return unreadable;
  }
}

type CompiledUtilityNode = ReturnType<ScaleDesign["compileAstNodes"]>[number]["node"];

function collectUtilityDeclarations(
  nodes: readonly CompiledUtilityNode[],
  declarations: Map<string, string>,
) {
  for (const node of nodes) {
    if (node.kind === "declaration" && node.value) declarations.set(node.property, node.value);
    if (node.kind === "rule" && node.selector.trim() === "&")
      collectUtilityDeclarations(node.nodes, declarations);
  }
}

function normalizeScaleFactor(value: string): number | string {
  const factor = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(%)?$/i.exec(value);
  return factor ? Number(factor[1]) / (factor[2] ? 100 : 1) : value;
}

function staticScaleStep(design: ScaleDesign, name: string, root: string): boolean {
  const candidate = design.theme.prefix ? `${design.theme.prefix}:${name}` : name;
  const declarations = new Map<string, string>();
  for (const parsed of design.parseCandidate(candidate)) {
    if (parsed.kind !== "static") continue;
    for (const { node } of design.compileAstNodes(parsed)) {
      if (node.kind === "rule") collectUtilityDeclarations(node.nodes, declarations);
    }
  }
  if (root === "grow" || root === "shrink") return declarations.has(`flex-${root}`);
  if (root === "flex")
    return (
      declarations.has("flex") ||
      ["flex-grow", "flex-shrink", "flex-basis"].every((property) => declarations.has(property))
    );
  if (root === "opacity" || root === "rotate") return declarations.has(root);

  if (root === "scale" || root.startsWith("scale-")) {
    const scale = declarations.get("scale");
    if (!scale) return false;
    const axes = list.space(scale).map((value) => {
      const variable = /^var\((--tw-scale-[xyz])\)$/.exec(value)?.[1];
      const factor = variable ? declarations.get(variable) : value;
      return factor === undefined ? undefined : normalizeScaleFactor(factor);
    });
    if (root === "scale") return axes[0] !== undefined && axes.every((value) => value === axes[0]);
    const axis = "xyz".indexOf(root.slice(-1));
    return (
      axes.length > 1 &&
      axes[axis] !== undefined &&
      axes.every((value, index) => index === axis || value === undefined || value === 1)
    );
  }

  const transform = declarations.get("transform");
  if (!transform) return false;
  if (root === "skew") return declarations.has("--tw-skew-x") && declarations.has("--tw-skew-y");
  if (declarations.has(`--tw-${root}`)) return true;
  const axis =
    /^skew([xy])\(\s*(?:0|[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(?:deg|grad|rad|turn))\s*\)$/i.exec(
      transform,
    )?.[1];
  return axis !== undefined && root === `skew-${axis.toLowerCase()}`;
}

function resolveScaleConfig(ctx: RuleContext, id: string, base: string): string | undefined {
  if (!/^\.{1,2}\//.test(id)) return undefined;
  const path = resolve(base, id);
  for (const stem of [path, join(path, "index")]) {
    for (const extension of ["", ".js", ".json", ".node", ".ts"]) {
      const candidate = `${stem}${extension}`;
      if (ctx.fs.stat(candidate)?.isFile()) return candidate;
    }
    if (ctx.fs.stat(join(path, "package.json"))?.isFile()) break;
  }
}

const widthConfigKeys = new Set(
  Object.values(widthScales).flatMap((scales) =>
    (scales ?? []).map((scale) => scale.replace(/-(\w)/g, (_, char: string) => char.toUpperCase())),
  ),
);

const namespaceConfigKeys = new Set([
  "opacity",
  "rotate",
  "scale",
  "skew",
  "flex",
  "flexGrow",
  "flexShrink",
]);

function literalScaleConfig(file: string, source: string) {
  const { program, errors } = parseSync(file, source, { sourceType: "unambiguous" });
  if (errors.length || program.body.length !== 1) return undefined;
  const [statement] = program.body;
  let exported: Expression;
  if (
    statement.type === "ExportDefaultDeclaration" &&
    statement.declaration.type !== "FunctionDeclaration" &&
    statement.declaration.type !== "ClassDeclaration" &&
    statement.declaration.type !== "TSInterfaceDeclaration"
  ) {
    exported = statement.declaration;
  } else if (
    statement.type === "ExpressionStatement" &&
    statement.expression.type === "AssignmentExpression"
  ) {
    const { left, operator, right } = statement.expression;
    if (
      operator !== "=" ||
      left.type !== "MemberExpression" ||
      left.computed ||
      left.object.type !== "Identifier" ||
      left.object.name !== "module" ||
      left.property.type !== "Identifier" ||
      left.property.name !== "exports"
    )
      return undefined;
    exported = right;
  } else return undefined;
  const options = literalProperties(exported);
  if (!options) return undefined;
  for (const key of ["presets", "plugins"]) {
    const option = options.get(key);
    if (option && !(option.type === "ArrayExpression" && !option.elements.length)) return undefined;
  }
  const theme = options.get("theme");
  if (!theme) return { theme: {}, widthsIncomplete: false, namespacesIncomplete: false };
  const properties = literalProperties(theme);
  if (!properties) return undefined;
  const extend = properties.get("extend");
  const extra = extend && literalProperties(extend);
  if (extend && !extra) return undefined;
  const base = literalScales(properties);
  const extended = extra && literalScales(extra);
  return {
    theme: { ...base.scales, extend: extended?.scales },
    widthsIncomplete: base.widthsIncomplete || !!extended?.widthsIncomplete,
    namespacesIncomplete: base.namespacesIncomplete || !!extended?.namespacesIncomplete,
  };
}

function literalScales(properties: Map<string, Expression>) {
  const scales: Record<string, Record<string, string | number>> = {};
  let widthsIncomplete = false;
  let namespacesIncomplete = false;
  for (const [name, expression] of properties) {
    const width = widthConfigKeys.has(name);
    const namespace = namespaceConfigKeys.has(name);
    if (!width && !namespace) continue;
    const entries = literalProperties(expression);
    const steps: [string, string | number][] = [];
    for (const [step, entry] of entries ?? []) {
      if (
        entry.type === "Literal" &&
        (typeof entry.value === "string" || typeof entry.value === "number")
      )
        steps.push([step, entry.value]);
    }
    if (!entries || steps.length !== entries.size) {
      widthsIncomplete ||= width;
      namespacesIncomplete ||= namespace;
    }
    scales[name] = Object.fromEntries(steps);
  }
  return { scales, widthsIncomplete, namespacesIncomplete };
}

function literalProperties(expression: Expression): Map<string, Expression> | undefined {
  const object = unwrapExpression(expression, TYPE_AND_PARENS);
  if (object.type !== "ObjectExpression") return undefined;
  const entries = new Map<string, Expression>();
  for (const property of object.properties) {
    if (
      property.type !== "Property" ||
      property.kind !== "init" ||
      property.method ||
      property.computed
    )
      return undefined;
    const key = propertyKey(property.key, false);
    if (key === undefined || ["__proto__", "constructor", "prototype"].includes(key))
      return undefined;
    entries.set(key, unwrapExpression(property.value, TYPE_AND_PARENS));
  }
  return entries;
}

/**
 * Hairlines fall between default scale steps. Tailwind v4 also has numeric border and stroke
 * utilities that don't require a theme token. Neither exemption applies to declared steps.
 */
export function isUnscaledWidth(
  ctx: RuleContext,
  className: string,
  themeFile: string | null,
  version: TailwindVersion | undefined,
  widthTheme: WidthTheme | undefined,
): boolean | "unknown" {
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
  if (!hairline && !wholeWidth) return false;
  return lacksWidthStep(ctx, themeFile, scales, width, utility === "stroke", version, widthTheme);
}

// Tailwind v4 reads these from a theme namespace only when the project declares one; otherwise the
// utility takes a bare number, so an arbitrary value has no token to use instead.
export function hasNoThemeNamespace(
  className: string,
  version: TailwindVersion | undefined,
  theme: ScaleTheme | undefined,
): boolean | "unknown" {
  if (version?.major !== 4) return false;
  const parts = arbitraryUtility(className);
  if (!parts || parts.modifier || !namespaceRoots.test(parts.utility)) return false;
  if (theme?.namespaceSteps.has(parts.utility)) return false;
  return theme?.incomplete ? "unknown" : true;
}

export function isUnthemedStrokeWidth(
  ctx: RuleContext,
  className: string,
  themeFile: string | null,
  version: TailwindVersion | undefined,
  widthTheme: WidthTheme | undefined,
): boolean | "unknown" {
  const value = /^!?\[stroke-width:([^\]]+)\]!?$/.exec(baseUtility(className))?.[1];
  if (value === undefined) return false;
  const width = pixels(value, true);
  return (
    width === undefined ||
    lacksWidthStep(ctx, themeFile, widthScales.stroke!, width, true, version, widthTheme)
  );
}

function lacksWidthStep(
  ctx: RuleContext,
  themeFile: string | null,
  scales: string[],
  width: number,
  unitless: boolean,
  version: TailwindVersion | undefined,
  widthTheme: WidthTheme | undefined,
): boolean | "unknown" {
  if (version?.major === 4) {
    if (widthTheme === null) return "unknown";
    return !widthTheme || !themeDeclaresStep(widthTheme, scales, width, unitless);
  }
  return (
    !(themeFile && themeDeclaresStep(themeDeclarations(ctx, themeFile), scales, width, unitless)) &&
    !projectConfigs(ctx).some((file) => configDeclaresStep(ctx, file, scales, width, unitless))
  );
}

function themeDeclaresStep(
  declarations: ReadonlyMap<string, string>,
  scales: string[],
  width: number,
  unitless: boolean,
): boolean {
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
