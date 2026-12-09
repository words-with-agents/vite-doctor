import {
  codeForRuleId,
  type ComponentUsageGraph,
  type Confidence,
  createRule,
  diagnosticForCode,
  type DoctorRule,
  type RuleContext,
} from "../../../core/index.js";
import type { Linter } from "eslint";
import { basename, relative } from "pathe";
import { hasOgImageTemplateRegistration } from "../../nuxt/rules/nuxt/og-image-template.js";
import type { DoctorDiagnosticHandle } from "../../../core/diagnostics.js";
import { doctorInternalDiagnostics } from "../../../core/internal-diagnostic-handles.js";
import { diagnosticCodesByRuleId, diagnostics } from "../diagnostics.js";
import {
  designSystemCopy,
  findingData,
  fixedColorConsequence,
  suggestsZeroLineHeight,
} from "./copy.js";
import { projectClassEvidence } from "./class-evidence.js";
import { projectAppliesDarkClass } from "./dark-class.js";
import { ownerUses } from "./inventory.js";
import {
  hasNoThemeNamespace,
  isUnscaledWidth,
  isUnthemedStrokeWidth,
  readEmScale,
  readScale,
  tailwindVersion,
  v4CandidateEvidence,
  v4ScaleTheme,
  type CandidateEvidence,
} from "./scale.js";
import { isUiKitFile, pascalCase } from "../contracts.js";
import { arbitraryClassKey, designDoc, type DesignDoc } from "../design-doc.js";
import {
  isNuxtUiColorClass,
  isNuxtUiStyle,
  nuxtUiColors,
  nuxtUiColorUtility,
  usesNuxtUiGrayAlias,
} from "./nuxt-ui.js";
import { packageLayers, type PackageLayers } from "./layers.js";
import {
  hasLiteralColor,
  hasRainbowHues,
  hexColor,
  isDarkFill,
  literalColors,
  namedColorHex,
  parseRgb,
  samePaint,
  themeCompositePaint,
  type Rgb,
  tailwindPaletteName,
} from "./paint.js";
import { projectPaletteColor } from "./palette-theme.js";
import { pluginThemeColors } from "./plugin-theme.js";
import { recordedReports, type RecordedReport } from "./report-recording.js";
import { addEvidenceGap, lintRange, lintShadcnRule, loadShadcnLint } from "./shadcn-lint.js";
import { styleBlockColors, type StyleColor } from "./style-blocks.js";
import {
  configClass,
  tailwindConfigClasses,
  type TailwindConfigClasses,
} from "./tailwind-config.js";
import {
  arbitraryUtility,
  baseUtility,
  colorUtility,
  plainUtility,
  splitVariants,
} from "./tailwind.js";
import {
  attributeFix,
  isSvgArtwork,
  opacityPercent,
  svgMasks,
  type SourceSpan,
} from "./svg-paint.js";

// Upstream ESLint rule names keep the `shadcn/` plugin key, so `eslint-disable shadcn/...` comments still apply.
const ruleName = (rule: string) => `shadcn/${rule}`;

// Nuxt UI tokens are real classes, so only Rules about unknown or undeclared tokens accept them.
const nuxtUiTokenRules = new Set(["no-raw-colors", "no-unknown-classes"]);

interface DesignSystemRuleOptions {
  id: string;
  title: string;
  description: string;
  rule: string;
  docsUrl: string;
  severity?: "error" | "warn" | "info";
  confidence: Confidence;
  /** Keeps only the upstream messages this Rule owns when it shares an upstream Rule with another. */
  ownsMessage?: (messageId: string | undefined) => boolean;
  examples?: DoctorRule["meta"]["examples"];
  /** Which no-raw-colors findings this Rule reports, when the upstream Rule's findings are split. */
  colors?: RawColorKind;
  /** Also reports color literals in Vue SFC `<style>` blocks. */
  styleBlocks?: boolean;
}

/** What one file's run of a design-system Rule reads to filter and report its findings. */
interface FileRun {
  ctx: RuleContext;
  options: DesignSystemRuleOptions;
  diagnostic: DoctorDiagnosticHandle;
  templates: Record<string, string>;
  bomOffset: number;
  nuxtUi: ReturnType<typeof nuxtUiColors>;
  classEvidence: ReadonlySet<string> | null | undefined;
  tailwindConfig: TailwindConfigClasses | undefined;
  /** A mask's colors set its luminance, which is never painted. */
  masks: SourceSpan[];
  layers: PackageLayers | undefined;
  /** Colors the theme stylesheet declares in `@plugin` blocks, which @shadcn/lint does not read. */
  pluginColors: ReadonlySet<string>;
  semanticColors: ReadonlySet<string>;
  colorTokens: ReadonlySet<string> | null;
  /** Colors a `dark:` class may name to count as a dark counterpart: the theme's, plus a plugin's own. */
  darkPairColors: ReadonlySet<string>;
  candidateEvidence: ReadonlyMap<string, CandidateEvidence>;
  compiledCandidate: Awaited<ReturnType<typeof v4CandidateEvidence>>;
  designDoc: DesignDoc | undefined;
  /** DESIGN.md color names for v4 palette findings. */
  designTokens: DesignDoc["named"] | undefined;
  version: ReturnType<typeof tailwindVersion>;
  themeFile: string | null;
  scaleTheme: Awaited<ReturnType<typeof v4ScaleTheme>> | undefined;
  /** Nuxt UI 2 points `gray-*` at the configured `ui.gray` palette. */
  grayAlias: boolean;
}

export function createDesignSystemRule(options: DesignSystemRuleOptions): DoctorRule {
  return createRule({
    meta: {
      id: options.id,
      title: options.title,
      description: options.description,
      category: "ui",
      severity: options.severity ?? "warn",
      confidence: options.confidence,
      fixable: "suggestion",
      docsUrl: options.docsUrl,
      examples: options.examples,
      sourceKinds: ["app", "layer"],
      execution: "file",
      cost: "medium",
      cacheScope: "none",
      requires: { crossFile: true },
      determinism: "env-dependent",
    },
    async create(ctx: RuleContext) {
      const sfc = ctx.file.path.endsWith(".vue") ? ctx.file.sfc : undefined;
      if (!sfc && ctx.file.scriptAst?.type !== "Program") return;
      if (await isOgImageTemplate(ctx)) return;
      const nuxtUi = nuxtUiColors(ctx);
      const styles =
        options.styleBlocks && sfc && !isUiKitFile(ctx.file.relativePath)
          ? await styleBlockColors(sfc.descriptor)
          : undefined;
      if (styles?.unparsed)
        addEvidenceGap(
          ctx,
          `Design-system Rules could not parse a <style> block in ${ctx.file.relativePath}, so its colors were not checked.`,
        );
      const styleColors = styles?.colors ?? [];
      // Linting in create() instead of node visitors avoids a full Doctor AST walk per file.
      const linted = (await lintShadcnRule(ctx, ruleName(options.rule))).filter(
        (message) =>
          options.ownsMessage?.(message.messageId ?? recordedReports.get(message)?.messageKind) ??
          true,
      );
      if (!linted.length && !styleColors.length) return;
      const run = await fileRun(ctx, options, nuxtUi, linted);
      if (run.classEvidence === null) {
        addEvidenceGap(
          ctx,
          "Doctor could not confirm the Slidev deck entrypoints from package scripts, so it did not check for unknown classes.",
        );
        return;
      }
      const read =
        options.rule === "no-arbitrary-values"
          ? linted.map((message) => rescaled(run, message)).filter((message) => message !== null)
          : linted;
      const messages = read.filter(
        (message) => ownsFinding(run, message) && keepsFinding(run, message),
      );
      const darkClass =
        styleColors.some((color) => color.darkOverride) && projectAppliesDarkClass(ctx);
      const reportableColors = styleColors.filter(
        (color) => !isDeclaredTint(run, color) && !(color.darkOverride && darkClass),
      );
      for (const color of reportableColors) reportStyleColor(run, color, reportableColors);
      for (const message of messages) reportFinding(run, message);
    },
  });
}

async function fileRun(
  ctx: RuleContext,
  options: DesignSystemRuleOptions,
  nuxtUi: ReturnType<typeof nuxtUiColors>,
  linted: readonly Linter.LintMessage[],
): Promise<FileRun> {
  const unknownClasses = options.rule === "no-unknown-classes" && linted.length > 0;
  const classEvidence = unknownClasses ? await projectClassEvidence(ctx) : undefined;
  const tailwindConfig =
    unknownClasses && tailwindVersion(ctx)?.major === 3
      ? await tailwindConfigClasses(ctx)
      : undefined;
  const code = codeForRuleId(diagnosticCodesByRuleId, options.id);
  const diagnostic = diagnosticForCode(diagnostics, code);
  if (!code || !diagnostic) throw doctorInternalDiagnostics.DOC0013({ ruleId: options.id });
  const lint = await loadShadcnLint();
  const rawColors = options.rule === "no-raw-colors";
  const arbitrary = options.rule === "no-arbitrary-values";
  const masks = rawColors ? svgMasks(ctx) : [];
  const layers = rawColors ? packageLayers(ctx) : undefined;
  const doc = rawColors || arbitrary ? designDoc(ctx) : undefined;
  const themeFile = rawColors || arbitrary ? lint.themeFileFor(ctx.file.path) : null;
  const colorTokens = rawColors || arbitrary ? lint.colorTokensFor(ctx.file.path) : null;
  const version = rawColors || arbitrary ? tailwindVersion(ctx) : undefined;
  const pluginColors =
    rawColors && themeFile ? pluginThemeColors(ctx, themeFile) : new Set<string>();
  const compiledCandidate =
    rawColors && linted.length && themeFile && version?.major === 4
      ? await v4CandidateEvidence(ctx, themeFile)
      : undefined;
  const candidateEvidence = new Map<string, CandidateEvidence>();
  if (rawColors) {
    for (const message of linted) {
      const data = recordedReports.get(message)?.data;
      const className = data?.className;
      if (typeof className !== "string") continue;
      const id = message.messageId ?? recordedReports.get(message)?.messageKind;
      if (!undeclaredIds.has(id ?? "") || !paletteColorClass.test(plainUtility(className)))
        continue;
      if (layers?.declares(className) || colorUtility(plainUtility(className), pluginColors))
        continue;
      if (nuxtUi && isNuxtUiColorClass(className, nuxtUi)) continue;
      const evidence = compiledCandidate?.(className).existence ?? "unknown";
      candidateEvidence.set(
        className,
        evidence === "missing" && layers?.unread.length ? "unknown" : evidence,
      );
    }
  }
  return {
    ctx,
    options,
    diagnostic,
    templates: lint.templates[options.rule] ?? {},
    bomOffset: ctx.file.text.startsWith("\uFEFF") ? 1 : 0,
    nuxtUi,
    classEvidence,
    tailwindConfig,
    masks,
    layers,
    pluginColors,
    semanticColors: rawColors
      ? new Set([...(colorTokens ?? []), ...(layers?.colors ?? [])])
      : new Set<string>(),
    colorTokens,
    darkPairColors: new Set([
      ...(lint.colorTokensFor(ctx.file.path) ?? []),
      ...(layers?.colors ?? []),
      ...pluginColors,
    ]),
    candidateEvidence,
    compiledCandidate,
    designDoc: doc,
    designTokens: rawColors && doc?.named.size && version?.major === 4 ? doc.named : undefined,
    version,
    themeFile,
    scaleTheme:
      arbitrary && themeFile && version?.major === 4
        ? await v4ScaleTheme(ctx, themeFile)
        : undefined,
    grayAlias: rawColors && usesNuxtUiGrayAlias(ctx),
  };
}

const statusHue = /^(?:red|amber|emerald)-\d+$/;

/**
 * - `status`: a red, amber or emerald palette class with a hand-written `dark:` pair.
 * - `fixed`: a color no theme or dark-mode change reaches: a palette class with no `dark:` pair or
 *   only a `dark:` variant, and a literal in an SVG paint attribute.
 * - `pair`: any other palette class with a hand-written `dark:` pair.
 * - `theme`: every other color the theme does not supply: a class the theme does not declare, and a
 *   palette color that differs from DESIGN.md.
 */
type RawColorKind = "status" | "fixed" | "pair" | "theme";

function rawColorKind(run: FileRun, message: Linter.LintMessage): RawColorKind {
  const report = recordedReports.get(message);
  // A custom `message` or `settings` option drops the messageId, so the report's data tells the kind.
  const id = message.messageId;
  const data = report?.data;
  if (id ? id.startsWith("rawColorAttribute") : typeof data?.attribute === "string") return "fixed";
  const className = data?.className;
  if (typeof className !== "string") return "theme";
  if (!isPaletteReport(id, className, data) || designToken(run, className)) return "theme";
  const darkMode = darkModeOf(report, run);
  if (darkMode !== "pair" && darkMode !== "possible-pair") return "fixed";
  const value = paletteColorClass.exec(plainUtility(className))?.[2];
  return value && statusHue.test(value) ? "status" : "pair";
}

function isPaletteReport(
  id: string | undefined,
  className: string,
  data: RecordedReport["data"] | undefined,
): boolean {
  if (id) return id.startsWith("paletteClass");
  if (!data || "suggestion" in data) return false;
  if ("suggestions" in data || !("tokens" in data)) return true;
  const match = paletteColorClass.exec(plainUtility(className).replace(/^-/, ""));
  return (
    !!match &&
    /^(?:text-shadow|inset-shadow|inset-ring|drop-shadow|scrollbar-(?:thumb|track)|ring-offset|border(?:-[trblxyse]|-[bi][se])?|divide(?:-[xy])?|mask-(?:linear|radial|conic|[trblxy])-(?:from|to)|bg|text|ring|outline|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow)$/.test(
      match[1],
    ) &&
    /(?:-\d{2,3}|^white|^black)$/.test(match[2])
  );
}

function ownsFinding(run: FileRun, message: Linter.LintMessage): boolean {
  const { colors } = run.options;
  return !colors || rawColorKind(run, message) === colors;
}

function keepsFinding(run: FileRun, message: Linter.LintMessage): boolean {
  const { ctx, options, layers, version } = run;
  if (run.masks.length) {
    const { start } = lintRange(ctx.file.text, message, run.bomOffset);
    if (run.masks.some((mask) => start >= mask.start && start < mask.end)) return false;
  }
  const report = recordedReports.get(message);
  if (report?.styleCall && isNuxtUiStyle(ctx, report.styleCall)) return false;
  if (report?.exemptInlineStyle) return false;
  if (report?.svgPaints && isSvgArtwork(report.svgPaints, ctx.file.relativePath)) return false;
  const className = (report?.data ?? findingData(message, run.templates)?.data)?.className;
  if (typeof className !== "string" || !className) return true;
  if (run.classEvidence?.has(className)) return false;
  if (
    options.rule === "no-raw-colors" &&
    isPaletteReport(message.messageId, className, report?.data) &&
    !layers?.unread.length &&
    !layers?.declares(className)
  ) {
    const compiled = run.compiledCandidate?.(className);
    if (compiled?.complete && compiled.existence === "present" && !compiled.colorProperties.size)
      return false;
  }
  const documentedColor = options.rule === "no-raw-colors" && designToken(run, className);
  if (message.messageId?.startsWith("paletteClass") && documentedColor && documentedColor.matches)
    return false;
  if (
    report?.defaultRawColorPolicy &&
    message.messageId?.startsWith("paletteClass") &&
    !documentedColor &&
    playsDocumentedRole(run.designDoc, className)
  )
    return false;
  if (
    report?.defaultRawColorPolicy &&
    !documentedColor &&
    isPaletteReport(message.messageId, className, report.data) &&
    (isOnFixedSurface(report, run) ||
      hasOwnFixedText(run, report) ||
      isOnFixedDarkPanel(run, report))
  )
    return false;
  if (isGrayAlias(run, message, className) && darkModeOf(report, run)) return false;
  if (message.messageId?.startsWith("paletteClass") && isRainbowStop(report)) return false;
  if (message.messageId?.startsWith("paletteClass") && paintsNoBorder(report, className))
    return false;
  if (run.tailwindConfig) {
    const read = configClass(run.tailwindConfig, className, message.messageId === "unknownVariant");
    if (typeof read === "object") addEvidenceGap(ctx, read.gap);
    if (read) return false;
  }
  const kind = message.messageId ?? report?.messageKind;
  if (undeclaredIds.has(kind ?? "") && run.candidateEvidence.get(className) === "present")
    return false;
  if (layers && undeclaredIds.has(message.messageId ?? "") && layers.declares(className))
    return false;
  if (
    run.pluginColors.size &&
    undeclaredIds.has(message.messageId ?? "") &&
    colorUtility(plainUtility(className), run.pluginColors)
  )
    return false;
  if (
    report?.defaultArbitraryPolicy &&
    ((report.themePreview && isPreviewColor(className, report.messageKind)) ||
      isCustomArbitraryUtility(className, version?.major) ||
      isThemeVariableUtility(className) ||
      (report.arbitraryValueKind !== "arbitraryValueWithScale" &&
        isThemeComposite(className, run.colorTokens)) ||
      (report.arbitraryValueKind !== "arbitraryValueWithScale" && isKeywordValue(className)) ||
      (report.arbitraryValueKind === "arbitraryValue" && isUnscaledUtility(className)) ||
      isKnownUnthemedProperty(className) ||
      isNeutralMask(className) ||
      isPrescribed(run.designDoc, className) ||
      (report.arbitraryValueKind !== "arbitraryValueWithScale" &&
        isDeclaredTintUtility(run.designDoc, className)))
  )
    return false;
  if (report?.defaultArbitraryPolicy) {
    const namespace =
      report.arbitraryValueKind !== "arbitraryValueWithScale" &&
      hasNoThemeNamespace(className, version, run.scaleTheme);
    if (namespace === "unknown")
      addEvidenceGap(
        ctx,
        "Doctor could not verify named steps for this utility because the active Tailwind theme was only partially readable without executing project code.",
      );
    if (namespace) return false;
    const widthTheme = run.scaleTheme?.widths;
    const width =
      isUnthemedStrokeWidth(ctx, className, run.themeFile, version, widthTheme) ||
      (report.arbitraryValueKind !== "arbitraryValueWithScale" &&
        isUnscaledWidth(ctx, className, run.themeFile, version, widthTheme));
    if (width === "unknown")
      addEvidenceGap(
        ctx,
        "Doctor could not read the active Tailwind theme without executing project code, so it did not check widths that may have a matching theme step.",
      );
    if (width) return false;
  }
  // Nuxt UI generates its color tokens at build time, where @shadcn/lint cannot read them.
  return (
    !run.nuxtUi || !nuxtUiTokenRules.has(options.rule) || !isNuxtUiColorClass(className, run.nuxtUi)
  );
}

function isPreviewColor(className: string, messageKind: string | undefined): boolean {
  if (messageKind?.startsWith("arbitraryColor")) return true;
  const parts = arbitraryUtility(className);
  return !!parts && (!parts.hint || parts.hint === "color") && arbitraryColor.test(parts.value);
}

// Shadows and borders tint with a token's color at an opacity no color utility names; when the design
// doc declares that color, the literal is the token, not a color off the design system.
const tintProperty =
  /^(?:(?:-webkit-)?box-shadow|text-shadow|border(?:-[a-z-]+)?|outline(?:-color)?)$/i;

// `bg-[#0d102c]/40` is the prescribed `bg-[#0d102c]` with an opacity, under any variant.
function isPrescribed(doc: DesignDoc | undefined, className: string): boolean {
  const base = baseUtility(className)
    .replace(/^!|!$/g, "")
    .replace(/(\])\/(?:[\w.%]+|\[[^\]]*\]|\([^)]*\))$/, "$1");
  return !!doc?.arbitraryClasses.includes(arbitraryClassKey(base));
}

function isDeclaredTint(run: FileRun, color: StyleColor): boolean {
  return (
    !color.nested && tintProperty.test(color.property) && isDeclaredColor(run.designDoc, color.text)
  );
}

function isDeclaredColor(doc: DesignDoc | undefined, text: string): boolean {
  const rgb = parseRgb(namedColorHex(text) ?? text);
  return !!rgb && !!doc?.colors.some((token) => samePaint(rgb, token));
}

const tintUtility =
  /^(?:inset-shadow|text-shadow|shadow|border(?:-(?:[xytrblse]|bs|be))?|outline)-\[(.+)\]$/;

// `shadow-[0_4px_12px_rgba(31,35,72,0.2)]` is the same declared tint as the box-shadow in a style block.
function isDeclaredTintUtility(doc: DesignDoc | undefined, className: string): boolean {
  const value = tintUtility.exec(plainUtility(className))?.[1];
  const colors = value ? literalColors(value) : [];
  return (
    colors.length > 0 && colors.every((color) => !color.nested && isDeclaredColor(doc, color.text))
  );
}

const focusRingUtility = /^(?:ring|ring-offset|outline|border|inset-ring)$/;

/** A palette class in the family DESIGN.md calls neutral, or in its focus ring hue under a focus variant. */
function playsDocumentedRole(doc: DesignDoc | undefined, className: string): boolean {
  const match = paletteColorClass.exec(plainUtility(className));
  const family = /^([a-z]+)-\d+$/.exec(match?.[2] ?? "")?.[1];
  if (!doc || !match || !family) return false;
  if (doc.neutralFamilies.has(family)) return true;
  return (
    doc.focusHues.has(family) &&
    focusRingUtility.test(match[1]) &&
    splitVariants(className)
      .slice(0, -1)
      .some((variant) => /^(?:group-|peer-)?focus(?:-visible|-within)?$/.test(variant))
  );
}

const borderColorUtility = /^border(?:-[xytrblse]|-b[se])?$/;
const otherBoxBorderWidth = /^border(?:-[xytrblse]|-b[se])?(?:-\d+)?$/;
const staysOnHost =
  /^(?:dark|hover|focus|focus-visible|focus-within|active|disabled|sm|md|lg|xl|2xl)$/;
const reachesOtherBox =
  /^(?:\*{1,2}|after|before|file|placeholder|marker|selection|first-line|first-letter|backdrop)$/;
const borderlessUtilities = new Set([
  "absolute",
  "block",
  "contents",
  "fixed",
  "flex",
  "grid",
  "grow",
  "group",
  "hidden",
  "inline",
  "invisible",
  "italic",
  "peer",
  "relative",
  "resize",
  "shrink",
  "static",
  "sticky",
  "table",
  "transform",
  "transition",
  "truncate",
  "underline",
  "uppercase",
  "visible",
]);

function isPaletteBorderColor(token: string): boolean {
  const match = paletteColorClass.exec(plainUtility(token));
  return !!match && borderColorUtility.test(match[1]) && !match[2].startsWith("[");
}

function paintsNoBorder(report: RecordedReport | undefined, className: string): boolean {
  if (!report?.elementClasses || !isPaletteBorderColor(className)) return false;
  if (
    !splitVariants(className)
      .slice(0, -1)
      .every((variant) => staysOnHost.test(variant))
  )
    return false;
  return report.elementClasses.every((token) => {
    const variants = splitVariants(token);
    const base = variants.pop()!.replace(/^!|!$/g, "");
    if (!variants.every((variant) => staysOnHost.test(variant) || reachesOtherBox.test(variant)))
      return false;
    return (
      borderlessUtilities.has(base) ||
      isPaletteBorderColor(token) ||
      (otherBoxBorderWidth.test(base) && variants.some((variant) => reachesOtherBox.test(variant)))
    );
  });
}

/** The DESIGN.md color token an arbitrary color class repeats, such as `bg-[#ff7211]` for `warning`. */
function declaredColorToken(run: FileRun, messageId: string | undefined, className: unknown) {
  if (!messageId?.startsWith("arbitraryColor") || typeof className !== "string") return undefined;
  const value = arbitraryUtility(className)?.value;
  const rgb = value ? parseRgb(value.replace(/(?<!\\)_/g, " ")) : undefined;
  const token =
    rgb && [...(run.designDoc?.named ?? [])].find(([, { rgb: named }]) => samePaint(rgb, named));
  if (!token || !run.designDoc) return undefined;
  return {
    name: token[0],
    declared: token[1].text,
    file: relative(run.ctx.project.root, run.designDoc.path),
  };
}

/** The default Tailwind palette entry an arbitrary color repeats, when the project's theme keeps it. */
function defaultPaletteColor(run: FileRun, messageId: string | undefined, className: unknown) {
  if (messageId !== "arbitraryColorFar" || typeof className !== "string" || !run.themeFile)
    return undefined;
  const parts = arbitraryUtility(className);
  if (!parts || parts.negative || (parts.hint && parts.hint !== "color")) return undefined;
  const rgb = parseRgb(parts.value.replace(/(?<!\\)_/g, " "));
  const name = rgb && tailwindPaletteName(rgb);
  const color =
    name && projectPaletteColor(run.ctx, run.themeFile, `${parts.utility}-${name}`, name);
  if (!rgb || !name || !color || color.rgb[3] !== rgb[3]) return undefined;
  if (
    !rgb
      .slice(0, 3)
      .every(
        (channel, index) =>
          Math.abs(channel - Math.max(0, Math.min(255, color.rgb[index]))) <= color.tolerance,
      )
  )
    return undefined;
  return {
    name,
    file: relative(run.ctx.project.root, run.themeFile),
  };
}

/** A `gray-*` palette class in a Nuxt UI 2 package, where `gray` follows the theme's `ui.gray`. */
function isGrayAlias(run: FileRun, message: Linter.LintMessage, className: unknown): boolean {
  return (
    run.grayAlias &&
    !!message.messageId?.startsWith("paletteClass") &&
    typeof className === "string" &&
    !!paletteColorClass.exec(plainUtility(className))?.[2].startsWith("gray-")
  );
}

/** The DESIGN.md color a palette class names, such as `slate-600` for `dark:bg-slate-600/50`. */
function designToken(run: FileRun, className: string) {
  if (!run.designDoc || !run.designTokens || !run.themeFile || run.layers?.unread.length)
    return undefined;
  const utility = plainUtility(className);
  const name = paletteColorClass.exec(utility)?.[2];
  const token = name && run.designTokens.get(name);
  if (!token) return undefined;
  const color = projectPaletteColor(run.ctx, run.themeFile, utility, name);
  if (!color) return undefined;
  const matches =
    Math.abs(color.rgb[3] - token.rgb[3]) <= 0.0001 &&
    [0, 1, 2].every((index) => Math.abs(color.rgb[index] - token.rgb[index]) <= color.tolerance);
  return {
    name,
    declarationPath: run.designDoc.path,
    declared: token.text,
    baseColor: color.text ?? hexColor(color.rgb),
    matches,
  };
}

function reportStyleColor(run: FileRun, color: StyleColor, styleColors: readonly StyleColor[]) {
  const { ctx } = run;
  const problem = `The <style> block hardcodes the color ${color.text} in "${color.property}".`;
  ctx.report(
    run.diagnostic({
      why: `${problem} ${fixedColorConsequence}`,
      fix: styleColorFix(color, styleColors),
    }),
    {
      ruleId: run.options.id,
      severity: ctx.severity,
      category: "ui",
      file: ctx.file.path,
      range: ctx.helpers.rangeFromOffsets(ctx.file.path, ctx.file.text, color.start, color.end),
      // A theme can also switch through selectors or variants this scan does not know.
      confidence: "heuristic-medium",
      fix: null,
      siteGroup: { key: `${ctx.file.path}\0style`, label: problem },
      tags: ["design-system", "vue-style-block"],
    },
  );
}

function reportFinding(run: FileRun, message: Linter.LintMessage) {
  const { ctx, options, templates, bomOffset } = run;
  const report = recordedReports.get(message);
  const partial =
    run.layers?.unread.length && undeclaredIds.has(message.messageId ?? "")
      ? run.layers.unread
      : undefined;
  const suggested =
    options.rule === "no-unknown-classes" &&
    suggestsZeroLineHeight(report?.data.className, report?.data.suggestion)
      ? undefined
      : message.suggestions?.[0];
  const className = report?.data.className;
  const unreadTheme =
    typeof className === "string" &&
    undeclaredIds.has(message.messageId ?? report?.messageKind ?? "") &&
    run.candidateEvidence.get(className) === "unknown";
  // The fix for a drifted DESIGN.md color is declaring it, not swapping in another token.
  const designDrift =
    options.rule === "no-raw-colors" && typeof className === "string"
      ? designToken(run, className)
      : undefined;
  const grayAlias = isGrayAlias(run, message, className);
  const declaredColor = declaredColorToken(run, message.messageId, className);
  const defaultPalette = declaredColor
    ? undefined
    : defaultPaletteColor(run, message.messageId, className);
  const editable =
    !partial &&
    !unreadTheme &&
    !designDrift &&
    !declaredColor &&
    !grayAlias &&
    suggested &&
    preservesSource(ctx, suggested.fix.range[0] + bomOffset, suggested.fix.range[1] + bomOffset);
  const darkMode = darkModeOf(report, run);
  const copy = designSystemCopy(options.rule, message, templates, options.docsUrl, report, {
    unreadLayers: partial,
    unreadTheme,
    darkMode,
    designDrift,
    declaredColor,
    defaultPalette,
    grayAlias,
    attributeFix:
      options.rule === "no-raw-colors" && message.messageId?.startsWith("rawColorAttribute")
        ? attributeFix(
            ctx,
            findingData(message, templates)?.data,
            report?.svgPaints,
            lintRange(ctx.file.text, message, bomOffset).start - bomOffset,
            bomOffset,
          )
        : undefined,
  });
  // A drifted DESIGN.md color is one cause however many classes use it; any other kind is reported
  // once per file.
  const siteGroup =
    options.rule !== "no-raw-colors"
      ? undefined
      : {
          key: designDrift
            ? `design-drift\0${run.themeFile}\0${designDrift.declarationPath}\0${designDrift.name}`
            : [ctx.file.path, message.messageId, darkMode, partial?.join(), unreadTheme].join("\0"),
          label: copy.problem,
        };
  ctx.report(run.diagnostic({ why: copy.why, fix: copy.fix }), {
    ruleId: options.id,
    severity: ctx.severity,
    category: "ui",
    file: ctx.file.path,
    range: lintRange(ctx.file.text, message, bomOffset),
    ...((partial || unreadTheme || darkMode === "possible-pair") && {
      confidence: "heuristic-low" as const,
    }),
    fix: editable
      ? {
          kind: "suggestion",
          message: suggested.desc,
          edits: [
            {
              range: {
                start: suggested.fix.range[0] + bomOffset,
                end: suggested.fix.range[1] + bomOffset,
              },
              text: suggested.fix.text,
            },
          ],
        }
      : null,
    siteGroup,
    tags: ["design-system", "@shadcn/lint"],
  });
}

/** The finding as Doctor reads the project's scale, which can differ from @shadcn/lint's reading. */
function rescaled(run: FileRun, message: Linter.LintMessage): Linter.LintMessage | null {
  const { ctx, version, templates } = run;
  const widthTheme = run.scaleTheme?.widths;
  const report = recordedReports.get(message);
  const proseOnly = () => {
    if (!message.suggestions?.some(({ messageId }) => messageId === "useScale")) return message;
    const read = { ...message, suggestions: undefined };
    if (report) recordedReports.set(read, report);
    return read;
  };
  if (!report) return proseOnly();
  const parts =
    report.defaultArbitraryPolicy &&
    report.arbitraryValueKind &&
    typeof report.data.className === "string"
      ? arbitraryUtility(report.data.className)
      : undefined;
  const emRelative =
    parts &&
    parts.utility !== "tracking" &&
    emValue.test(unquotedCss(parts.value)) &&
    !hasLiteralColor(parts.value);
  const reading = emRelative
    ? readEmScale(parts, widthTheme)
    : readScale(ctx, version, report.arbitraryValueKind, report.data);
  if (emRelative && !reading) return null;
  const template = reading && templates[reading.messageId];
  if (!reading || !template) return proseOnly();
  const { messageId, ...found } = reading;
  // Keep the scale decision independent of the project's wording.
  if (!findingData(message, templates)) {
    const read = proseOnly();
    recordedReports.set(read, { ...report, arbitraryValueKind: messageId });
    return read;
  }
  const data: Record<string, unknown> = { ...report.data, ...found };
  const read: Linter.LintMessage = {
    ...message,
    messageId,
    message: template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
      name in data ? String(data[name]) : match,
    ),
    suggestions: undefined,
  };
  recordedReports.set(read, { ...report, data, arbitraryValueKind: messageId });
  return read;
}

// vue-eslint-parser decodes template entities, so an edit over `&quot;` would write a raw quote
// into the attribute. Such findings keep their prose fix without an edit.
function preservesSource(ctx: RuleContext, start: number, end: number): boolean {
  return (
    !ctx.file.path.endsWith(".vue") ||
    !/&(?:#\d+|#x[\da-f]+|\w+);/i.test(ctx.file.text.slice(start, end))
  );
}

// Nuxt OG Image templates and Next.js image routes render to a PNG through Satori or Takumi, which
// read inline styles only and never see the theme. So do the components only they render.
async function isOgImageTemplate(ctx: RuleContext): Promise<boolean> {
  const path = ctx.file.relativePath;
  if (/(?:^|\/)app\/(?:.+\/)?(?:opengraph|twitter)-image\.[jt]sx$/.test(path))
    return ownerUses(ctx, ["next"]);
  if (
    !ctx.project.nuxt ||
    !path.endsWith(".vue") ||
    !ownerUses(ctx, ["nuxt-og-image", "@nuxtjs/seo"])
  )
    return false;
  return renderedOnlyByOgImages(
    ctx,
    await ctx.inventory.componentUsage(),
    ctx.file.path,
    new Set(),
  );
}

function renderedOnlyByOgImages(
  ctx: RuleContext,
  graph: ComponentUsageGraph,
  file: string,
  visiting: Set<string>,
): boolean {
  const node = graph.components.get(file);
  if (!node || node.indirectImporters.length || node.hasUntrackedImporter || visiting.has(file))
    return false;
  const tags = new Set(node.callers.map(({ usage }) => pascalCase(usage.tag)));
  tags.add(pascalCase(basename(file).replace(/(?:\.(?:satori|browser|takumi|server))?\.vue$/, "")));
  if (graph.unresolved.some(({ usage }) => tags.has(pascalCase(usage.tag)))) return false;
  if (!node.callers.length) return hasOgImageTemplateRegistration(ctx, file);
  visiting.add(file);
  const only = node.callers.every(({ from }) => renderedOnlyByOgImages(ctx, graph, from, visiting));
  visiting.delete(file);
  return only;
}

const undeclaredIds = new Set(["undeclaredToken", "undeclaredTokenTypo"]);

function styleColorFix(color: StyleColor, all: readonly StyleColor[]): string {
  const rgb = parseRgb(color.text);
  const variable = "var(--color-<name>)";
  const percent = opacityPercent(color.alpha);
  const value = percent ? `color-mix(in srgb, ${variable} ${percent}, transparent)` : variable;
  const why =
    "--color-<name> is a theme variable with the same color, declared in the theme stylesheet if none exists";
  const fix =
    color.alpha === undefined
      ? `Use a theme variable with the same color in place of ${color.text}, keeping its opacity.`
      : `Replace ${color.text} with ${value}, where ${why}${percent ? `, and the mix keeps its ${percent} opacity` : ""}.`;
  const twins = all.filter((other) => {
    if (other === color || other.rule !== color.rule) return false;
    const paint = parseRgb(other.text);
    return rgb && paint && samePaint(rgb, paint);
  });
  if (!twins.length) return fix;
  const places = twins.map((other) => `${other.text} in "${other.property}"`).join(", ");
  return `${fix} Use the same variable for ${places} in this rule, so the colors stay matched.`;
}

const paletteColorClass =
  /^(.+?)-((?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|mauve|olive|mist|taupe)-\d+|black|white|\[.+\])(?:\/[\w.%[\]]+)?$/;
const arbitraryColor =
  /^(?:color:|#[\da-f]+$|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\()/i;

// HSL hues of Tailwind's 500 shades, the comparison the <style> gradient check makes on literals.
const paletteHues = new Map(
  Object.entries({
    red: 0,
    orange: 25,
    amber: 38,
    yellow: 45,
    lime: 84,
    green: 142,
    emerald: 160,
    teal: 173,
    cyan: 189,
    sky: 199,
    blue: 217,
    indigo: 239,
    violet: 258,
    purple: 271,
    fuchsia: 292,
    pink: 330,
    rose: 350,
  }),
);
const gradientStop = /^(from|via|to)-(.+)$/;
const paletteStop = /^([a-z]+)-\d+(?:\/(\d+(?:\.\d+)?|\[[+-]?(?:\d*\.)?\d+%?\]))?$/;
const gradientPositionDimension =
  /^[+-]?\d*\.?\d+(?:[eE][+-]?\d+)?(?:%|cm|mm|Q|in|pc|pt|px|r?(?:em|ex|ch|cap|ic|lh)|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))$/;
const gradientPositionFunction =
  /^(?:--spacing|calc|min|max|clamp|mod|rem|sin|cos|tan|asin|acos|atan|atan2|pow|sqrt|hypot|log|exp|round)\(.+\)$/;

function isInferredGradientStopPosition(value: string): boolean {
  const arbitrary = /^\[(.+)\]$/.exec(value)?.[1];
  return (
    arbitrary !== undefined &&
    (gradientPositionDimension.test(arbitrary) || gradientPositionFunction.test(arbitrary))
  );
}

/** `from-pink-500 via-yellow-400 to-cyan-500`: a stop of a gradient through three or more hues. */
function isRainbowStop(report: RecordedReport | undefined): boolean {
  const className = report?.data.className;
  if (!report?.classList || typeof className !== "string") return false;
  const variants = splitVariants(className).slice(0, -1).join(":");
  if (!gradientStop.test(plainUtility(className))) return false;
  const stops = new Map<string, number>();
  for (const token of new Set(report.classList.split(/\s+/))) {
    const parts = splitVariants(token);
    const match = gradientStop.exec(parts.pop()!.replace(/^!|!$/g, ""));
    if (!match || parts.join(":") !== variants) continue;
    const [, role, value] = match;
    if (/^\d+(?:\.\d+)?%$/.test(value) || /^\[(?:length|percentage):.+\]$/.test(value)) continue;
    if (isInferredGradientStopPosition(value)) continue;
    const palette = paletteStop.exec(value);
    const hue = palette && paletteHues.get(palette[1]);
    const opacity = palette?.[2];
    if (
      hue == null ||
      stops.has(role) ||
      (opacity && Number.parseFloat(opacity.replace(/^\[/, "")) <= 0)
    )
      return false;
    stops.set(role, hue);
  }
  return hasRainbowHues([...stops.values()]);
}

function classColor(
  token: string,
  semanticColors: ReadonlySet<string>,
  nuxtUi: ReturnType<typeof nuxtUiColors>,
) {
  const variants = splitVariants(token);
  // splitVariants always ends with the base utility, so pop has a value.
  const base = variants.pop()!.replace(/^!|!$/g, "");
  const match = paletteColorClass.exec(base);
  const value = match?.[2];
  const semanticBase = base.replace(/\/[\w.%[\]]+$/, "");
  const raw = !!value && (!value.startsWith("[") || arbitraryColor.test(value.slice(1, -1)));
  const utility = raw
    ? match[1]
    : (colorUtility(semanticBase, semanticColors)?.utility ??
      (nuxtUi && nuxtUiColorUtility(semanticBase, nuxtUi)));
  if (!utility) return undefined;
  const dark = variants.includes("dark");
  const others = variants.filter((variant) => variant !== "dark").join(":");
  return {
    token,
    dark,
    raw,
    value,
    utility,
    variants: others,
    key: `${others}:${utility}`,
  };
}

/** A `border` width next to `dark:border-zinc-700` sets no color, so it is not a pair. */
function darkModeOf(
  report: RecordedReport | undefined,
  run: FileRun,
): "pair" | "possible-pair" | "dark-only" | undefined {
  const classList = report?.classArray ?? report?.classList;
  const className = report?.data.className;
  if (!classList || typeof className !== "string") return undefined;
  const flagged = classColor(className, run.darkPairColors, run.nuxtUi);
  if (!flagged) return undefined;
  const pair = darkPair(classList, flagged, run);
  if (pair) return pair;
  return flagged.dark ? "dark-only" : undefined;
}

function darkPair(
  classList: string,
  flagged: NonNullable<ReturnType<typeof classColor>>,
  run: FileRun,
) {
  let possible = false;
  for (const token of classList.split(/\s+/)) {
    const other = classColor(token, run.darkPairColors, run.nuxtUi);
    if (!other || other.dark === flagged.dark || other.key !== flagged.key) continue;
    const evidence = colorPairEvidence(run, flagged.token, token);
    if (evidence === "present") return "pair";
    if (evidence === "unknown") possible = true;
  }
  return possible ? "possible-pair" : undefined;
}

function colorPairEvidence(run: FileRun, left: string, right: string): CandidateEvidence {
  const { candidateEvidence, compiledCandidate, layers, nuxtUi, pluginColors, themeFile, version } =
    run;
  const tokens = [left, right];
  if (tokens.some((token) => candidateEvidence.get(token) === "missing")) return "missing";
  if (!compiledCandidate) {
    return (themeFile && version?.major === 4) ||
      tokens.some((token) => candidateEvidence.get(token) === "unknown")
      ? "unknown"
      : "present";
  }
  const base = compiledCandidate(left);
  const other = compiledCandidate(right);
  const integratedColor = (token: string) =>
    colorUtility(plainUtility(token), pluginColors) ||
    (nuxtUi && isNuxtUiColorClass(token, nuxtUi));
  if (base.complete && [...base.colorProperties].some((prop) => other.colorProperties.has(prop)))
    return "present";
  if (
    (base.colorProperties.size && other.existence !== "present" && integratedColor(right)) ||
    (other.colorProperties.size && base.existence !== "present" && integratedColor(left))
  )
    return "present";
  if (!base.complete || layers?.unread.length || tokens.some((token) => layers?.declares(token)))
    return "unknown";
  return "missing";
}

// Text drawn inside the element; borders, rings and shadows also meet the page around it.
const foregroundUtility = /^(?:text|placeholder|decoration|caret|fill|stroke|divide)$/;
const backgroundLayoutUtility =
  /^bg-(?:auto|cover|contain|(?:top|bottom)(?:-(?:left|right))?|(?:left|right)(?:-(?:top|bottom))?|center|repeat(?:-[xy]|-round|-space)?|no-repeat)$/;

function maySetBackgroundPaint(token: string, semanticColors: ReadonlySet<string>): boolean {
  const utility = baseUtility(token).replace(/^!|!$/g, "");
  if (backgroundLayoutUtility.test(utility) && !semanticColors.has(utility.slice(3))) return false;
  return /^(?:bg(?:-|$)|\[background(?:-[\w-]+)?:)/i.test(plainUtility(token));
}

function isOnFixedSurface(report: RecordedReport, run: FileRun): boolean {
  const { semanticColors, nuxtUi } = run;
  const className = report.data.className;
  const classList = report.classList;
  if (!classList || typeof className !== "string") return false;
  const flagged = classColor(className, semanticColors, nuxtUi);
  if (!flagged?.raw || flagged.dark) return false;
  if (!foregroundUtility.test(flagged.utility)) return false;
  if (darkPair(report.classArray ?? classList, flagged, run)) return false;
  const backgrounds = new Set(
    classList.split(/\s+/).filter((token) => maySetBackgroundPaint(token, semanticColors)),
  );
  if (backgrounds.size !== 1) return false;
  const [background] = backgrounds;
  const surface = classColor(background, semanticColors, nuxtUi);
  if (!surface?.raw || surface.dark || surface.utility !== "bg") return false;
  if (surface.variants && surface.variants !== flagged.variants) return false;
  if (baseUtility(background).replace(/^!|!$/g, "") !== `bg-${surface.value}`) return false;
  const value = surface.value;
  if (!value) return false;
  if (!value.startsWith("[")) return !semanticColors.has(value);
  const literal = /^\[(?:color:)?(#[\da-f]+)\]$/i.exec(value)?.[1];
  return literal !== undefined && parseRgb(literal)?.[3] === 1;
}

function fixedPaint(run: FileRun, token: string): Rgb | undefined {
  const utility = plainUtility(token);
  const value = paletteColorClass.exec(utility)?.[2];
  if (!value) return undefined;
  const rgb = value.startsWith("[")
    ? parseRgb(
        value
          .slice(1, -1)
          .replace(/(?<!\\)_/g, " ")
          .replace(/^color:/, ""),
      )
    : run.themeFile && !run.layers?.unread.length && !(run.grayAlias && value.startsWith("gray-"))
      ? projectPaletteColor(run.ctx, run.themeFile, utility, value)?.rgb
      : undefined;
  if (!rgb) return undefined;
  const base = baseUtility(token).replace(/^!|!$/g, "");
  if (base === utility) return rgb;
  const opacity = /^\/(\d+(?:\.\d+)?)$/.exec(base.slice(utility.length))?.[1];
  return opacity === undefined || Number(opacity) > 100
    ? undefined
    : [rgb[0], rgb[1], rgb[2], (rgb[3] * Number(opacity)) / 100];
}

/** `bg-blue-600 text-white`: the fill and its text are both fixed, so no mode changes the contrast between them. */
function hasOwnFixedText(run: FileRun, report: RecordedReport): boolean {
  const { darkPairColors, nuxtUi } = run;
  const {
    classList,
    paintClasses,
    data: { className },
  } = report;
  if (!classList || !paintClasses || typeof className !== "string") return false;
  const flagged = classColor(className, darkPairColors, nuxtUi);
  if (!flagged?.raw || flagged.dark || flagged.utility !== "bg") return false;
  for (const token of paintClasses) {
    const isBackground = maySetBackgroundPaint(token, darkPairColors);
    const color = classColor(token, darkPairColors, nuxtUi);
    const utility = plainUtility(token);
    if (!isBackground && color?.utility !== "text" && !/^(?:text-(?:\[|\()|\[color:)/.test(utility))
      continue;
    const paint = fixedPaint(run, token);
    if (
      !color?.raw ||
      color.dark ||
      !paint ||
      (isBackground && (color.utility !== "bg" || paint[3] !== 1))
    )
      return false;
  }
  return classList.split(/\s+/).some((token) => {
    const text = classColor(token, darkPairColors, nuxtUi);
    return text?.utility === "text" && (!text.variants || text.variants === flagged.variants);
  });
}

/** Whether the nearest opaque fill behind the element is a dark color that no mode changes. */
function isOnFixedDarkPanel(run: FileRun, report: RecordedReport): boolean {
  const { darkPairColors, nuxtUi } = run;
  const {
    paintClasses,
    ancestorClasses,
    data: { className },
  } = report;
  if (!paintClasses || !ancestorClasses || typeof className !== "string") return false;
  const flagged = classColor(className, darkPairColors, nuxtUi);
  const paint = fixedPaint(run, className);
  if (!flagged?.raw || flagged.dark || !paint || (flagged.utility === "bg" && paint[3] === 1))
    return false;
  if (
    paintClasses.some((token) => {
      const other = classColor(token, darkPairColors, nuxtUi);
      return other?.dark && other.utility === flagged.utility;
    })
  )
    return false;
  const tints: Rgb[] = [];
  for (const [index, tokens] of [paintClasses, ...ancestorClasses].entries()) {
    if (!tokens) return false;
    let hasBase = false;
    const fills: Rgb[] = [];
    for (const token of tokens) {
      if (!maySetBackgroundPaint(token, darkPairColors)) continue;
      if (paletteColorClass.exec(plainUtility(token))?.[1] !== "bg") return false;
      const fill = fixedPaint(run, token);
      if (!fill) return false;
      if (splitVariants(token).length === 1) hasBase = true;
      fills.push(fill);
    }
    if (!fills.length) continue;
    if (index === 0 && fills.every((fill) => fill[3] < 1)) {
      tints.push(...fills);
      continue;
    }
    return (
      hasBase &&
      fills.every(
        (fill) =>
          fill[3] === 1 &&
          isDarkFill(fill) &&
          tints.every((tint) =>
            isDarkFill([
              tint[0] * tint[3] + fill[0] * (1 - tint[3]),
              tint[1] * tint[3] + fill[1] * (1 - tint[3]),
              tint[2] * tint[3] + fill[2] * (1 - tint[3]),
              1,
            ]),
          ),
      )
    );
  }
  return false;
}

function isCustomArbitraryUtility(token: string, tailwindMajor: number | undefined): boolean {
  const match = /(?:^|:)!?(content|grid-cols|grid-rows|transition)-\[(.*)\]!?$/.exec(token);
  if (!match) return false;
  const [, utility, value = ""] = match;
  if (utility === "content") return true;
  if (utility === "transition") {
    const properties = value
      .split(",")
      .map((property) => property.replace(/^_+|_+$/g, ""))
      .map((property) => (property.startsWith("--") ? property : property.toLowerCase()));
    if (!properties.every((property) => /^(?:--[\w-]+|-?[a-z][\w-]*)$/i.test(property)))
      return false;
    // `transition-duration` and the other transition lists pair with these entries by index.
    const list = properties.join(" ");
    if (list === "transform") return tailwindMajor === 4;
    if (list === "none") return tailwindMajor !== 3;
    return !namedTransitionLists.includes(list);
  }
  let tracks = value;
  while (/\([^()]*\)/.test(tracks)) tracks = tracks.replace(/\([^()]*\)/g, "");
  return /^.+_.+$/.test(tracks) && !/^(?:subgrid|none)_/i.test(tracks) && !/[()[\]\\]/.test(tracks);
}

// `w-[--reka-popper-width]` is Tailwind 3's shorthand for a `var()`, and `oklch(var(--content1))` reads
// the lightness, chroma and hue triple a theme variable holds.
const variableReference =
  /\[(?:[\w-]+:)?(?:var\(--[\w-]+\)|--[\w-]+|(?:oklch|oklab|lch|lab)\(\s*var\(--[\w-]+\)\s*\))\]/g;

// `text-[var(--ui-text-muted)]` reads a theme variable, so nothing in it sits off the scale or palette.
function isThemeVariableUtility(token: string): boolean {
  const base = baseUtility(token);
  const withoutVariables = base.replace(variableReference, "");
  return withoutVariables !== base && !/[[\]]/.test(withoutVariables);
}

const paintUtility =
  /^(?:bg|text|shadow|inset-shadow|text-shadow|drop-shadow|border(?:-[xytrblse]|-b[se])?|ring|ring-offset|inset-ring|outline|divide|decoration|accent|caret|fill|stroke|from|via|to|placeholder)$/;
const paintProperty =
  /^(?:background(?:-image|-color)?|box-shadow|text-shadow|filter|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline(?:-color)?|(?:text-decoration-|accent-|caret-)?color|fill|stroke)$/;

// `shadow-[0_0_0_1px_var(--sidebar-border)]` and `bg-[oklch(from_var(--primary)_0.9_c_h)]` compose the
// theme's own colors into a value no named step holds. A literal color anywhere in them still reports.
function isThemeComposite(token: string, colorTokens: ReadonlySet<string> | null): boolean {
  const parts = arbitraryUtility(token);
  const base = baseUtility(token);
  const property = /^!?\[([a-z][a-z-]*):([^\]]+)\]!?$/.exec(base);
  if (
    parts &&
    !parts.negative &&
    !/^\/[[(]/.test(parts.modifier) &&
    paintUtility.test(parts.utility) &&
    /^(?:color|image|)$/.test(parts.hint)
  )
    return themeCompositePaint(parts.value, parts.utility, colorTokens);
  return (
    !!property &&
    paintProperty.test(property[1]) &&
    themeCompositePaint(property[2], property[1], colorTokens)
  );
}

const knownUnthemedProperties = new Set([
  "animation-delay",
  "animation-duration",
  "animation-iteration-count",
  "background-size",
  "clip-path",
  "contain-intrinsic-size",
  "content-visibility",
  "grid-area",
  "mask-clip",
  "mask-type",
  "overflow-anchor",
  "overflow-wrap",
  "scrollbar-gutter",
  "scrollbar-width",
  "transform-box",
  "view-transition-name",
]);

const maskProperty =
  /^!?\[(?:-webkit-)?mask(?:-(?:image|size|position|repeat|origin|mode|composite))?:/;
const maskUtility = /^(?:mask|mask-(?:image|size|position))$/;
const neutralPaint = /^(?:black|white|transparent)$/i;

// A mask only uses a color's alpha, so a gradient from black to transparent names no theme color.
function isNeutralMask(token: string): boolean {
  const base = baseUtility(token);
  const parts = arbitraryUtility(token);
  const value = maskProperty.test(base)
    ? /^!?\[[^:]+:([^\]]+)\]!?$/.exec(base)?.[1]
    : parts && !parts.negative && !parts.modifier && maskUtility.test(parts.utility)
      ? parts.value
      : undefined;
  return value !== undefined && literalColors(value).every(({ text }) => neutralPaint.test(text));
}

function isKnownUnthemedProperty(token: string): boolean {
  const property = /^!?\[(--[\w-]+|[a-z][a-z-]*):/.exec(baseUtility(token))?.[1];
  return (
    property !== undefined && (property.startsWith("--") || knownUnthemedProperties.has(property))
  );
}

// No token scale holds these: they have no theme namespace, or their value is relative to the
// viewport, the parent, the font, or the device, so only an arbitrary value can write them.
const unscaledUtilities = new Set([
  "aspect",
  "grid-cols",
  "grid-rows",
  "ease",
  "will-change",
  "z",
  "duration",
  "delay",
  "content",
]);
const relativeValue =
  /\b(?:calc|env|min|max|clamp|var)\(|%|(?:^|[\s_,(])[+-]?(?:\d*\.\d+|\d+)(?:[dsl]?v(?:w|h|i|b|min|max)|r?lh|cq(?:w|h|i|b|min|max)|ch)(?=$|[\s_,)])/i;

// An `em` follows the local font size, which no rem-based step does. The tracking scale uses `em`.
const emValue = /(?:^|[\s_,(])[+-]?(?:\d*\.\d+|\d+)em(?=$|[\s_,)])/i;

// CSS-wide keywords and system colors name no value a theme could hold: `rounded-[inherit]` says
// "use the parent's", and `bg-[Canvas]` is whatever the browser's color scheme paints.
const keywordValue =
  /^(?:inherit|initial|unset|revert(?:-layer)?|currentcolor|canvas(?:text)?|(?:link|visited|active|gray)text|button(?:face|text|border)|field(?:text)?|highlight(?:text)?|selecteditem(?:text)?|mark(?:text)?|accentcolor(?:text)?)$/i;

function isKeywordValue(token: string): boolean {
  const parts = arbitraryUtility(token);
  if (parts) return !parts.negative && keywordValue.test(parts.value);
  const value = /^!?\[[a-z][a-z-]*:([^\]]+)\]!?$/.exec(baseUtility(token))?.[1];
  return !!value && keywordValue.test(value);
}

function isUnscaledUtility(token: string): boolean {
  const parts = arbitraryUtility(token);
  if (!parts || parts.modifier) return false;
  const { utility, value } = parts;
  return (
    (unscaledUtilities.has(utility) || relativeValue.test(unquotedCss(value))) &&
    !hasLiteralColor(value)
  );
}

function unquotedCss(value: string): string {
  return value.replace(/\burl\((?:\\.|[^\\)])*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi, "");
}

const colorTransition =
  "color background-color border-color outline-color text-decoration-color fill stroke " +
  "--tw-gradient-from --tw-gradient-via --tw-gradient-to";
const transformTransition = "transform translate scale rotate";
// The property lists Tailwind's named `transition-*` utilities emit, in their order.
const namedTransitionLists = [
  "all",
  "opacity",
  "box-shadow",
  `${colorTransition} opacity box-shadow ${transformTransition} filter -webkit-backdrop-filter ` +
    "backdrop-filter display content-visibility overlay pointer-events",
  colorTransition,
  transformTransition,
];
