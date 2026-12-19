import type { Linter } from "eslint";
import type { RuleContext } from "../../../core/index.js";
import { lineColumnAt } from "../../../core/internal/line-index.js";
import { isRecord } from "../../../core/internal/utils.js";
import { nativeSitesFor, type NativeSettings, type NativeSites } from "./native-sites.js";
import { nativeThemeFor, type NativeTheme } from "./native-theme.js";
import { recordedReports, type RecordedReport } from "./report-recording.js";
import { unwrapRuleOptions } from "./shadcn-lint.js";

/** A finding a native Rule reports: the same fields an upstream ESLint report carries. */
export interface NativeFinding {
  messageId: string;
  /** Fills the `{{name}}` placeholders of the Rule's message template. */
  data?: Record<string, unknown>;
  /** File offsets of the reported site. */
  start: number;
  end: number;
  /** Suggestions `copy.ts` turns into a Diagnostic's suggestion, keyed like an ESLint suggestion. */
  suggestions?: Array<{ messageId: string; data?: Record<string, unknown> }>;
  /** Evidence `shared.ts` reads beside the finding, such as `classList` or `svgPaints`. */
  report?: Partial<RecordedReport>;
}

export interface NativeHost {
  ctx: RuleContext;
  /** The Rule's options, without the `{ options, settings }` wrapper Doctor config may add. */
  options: unknown;
  settings: NativeSettings;
  sites: NativeSites;
  theme: NativeTheme;
}

/** A Rule written against the host, which U9 and U10 register in place of an upstream Rule. */
export interface NativeDesignSystemRule {
  /** The upstream Rule name, such as `no-raw-colors`. */
  name: string;
  /** Message templates by `messageId`, with `{{name}}` placeholders. */
  messages: Readonly<Record<string, string>>;
  check(host: NativeHost): NativeFinding[];
}

function nativeHostFor(ctx: RuleContext): NativeHost {
  const { ruleOptions, settings } = unwrapRuleOptions(ctx.options);
  const merged = { ...asRecord(settings), ...asRecord(ruleOptions) };
  const nativeSettings = {
    mergeFunctions: stringList(merged.mergeFunctions),
    variantFunctions: stringList(merged.variantFunctions),
  };
  return {
    ctx,
    options: ruleOptions,
    settings: nativeSettings,
    sites: nativeSitesFor(ctx, nativeSettings),
    theme: nativeThemeFor(ctx, ctx.file.path),
  };
}

/**
 * Runs a native Rule on the file and returns its findings as the ESLint messages `shared.ts` reads,
 * minus the ones an `eslint-disable` comment turns off. Each message is recorded with its evidence.
 */
export function runNativeDesignSystemRule(
  ctx: RuleContext,
  rule: NativeDesignSystemRule,
): Linter.LintMessage[] {
  const host = nativeHostFor(ctx);
  const bom = ctx.file.text.startsWith("﻿") ? 1 : 0;
  return rule
    .check(host)
    .filter((finding) => !host.sites.suppressions.isSuppressed(rule.name, finding.start))
    .toSorted((left, right) => left.start - right.start || left.end - right.end)
    .map((finding) => lintMessage(ctx, rule, finding, bom));
}

function lintMessage(
  ctx: RuleContext,
  rule: NativeDesignSystemRule,
  finding: NativeFinding,
  bom: number,
): Linter.LintMessage {
  const source = ctx.file.text;
  const start = lineColumnAt(source, finding.start);
  const end = lineColumnAt(source, finding.end);
  const message: Linter.LintMessage = {
    ruleId: rule.name,
    severity: 2,
    messageId: finding.messageId,
    message: interpolate(rule.messages[finding.messageId] ?? finding.messageId, finding.data),
    line: start.line,
    column: start.column - (start.line === 1 ? bom : 0),
    endLine: end.line,
    endColumn: end.column - (end.line === 1 ? bom : 0),
    suggestions: finding.suggestions?.map((suggestion) => ({
      messageId: suggestion.messageId,
      desc: interpolate(
        rule.messages[suggestion.messageId] ?? suggestion.messageId,
        suggestion.data,
      ),
      data: suggestion.data,
      fix: { range: [finding.start, finding.end], text: "" },
    })),
  };
  recordedReports.set(message, {
    data: finding.data ?? {},
    defaultArbitraryPolicy: false,
    defaultRawColorPolicy: false,
    exemptInlineStyle: false,
    themePreview: false,
    ...finding.report,
  });
  return message;
}

function interpolate(template: string, data: Record<string, unknown> | undefined): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, name: string) =>
    data && name in data ? String(data[name]) : match,
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function stringList(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((item): item is string => typeof item === "string");
}
