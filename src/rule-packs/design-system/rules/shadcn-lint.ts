import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { Node } from "../../../core/ast.js";
import type { ProjectInfo, RuleContext } from "../../../core/index.js";
import { parseSfcFile } from "../../../core/internal/sfc.js";
import type * as AST from "./lint-ast.js";
import { recordingReportData, recordingReports } from "./report-recording.js";
import {
  ShadcnLinter,
  type LintMessage,
  type RuleEntry,
  type ShadcnPlugin,
  type SourceCode,
} from "./shadcn-runner.js";

/**
 * A node the upstream Rules see: a TS-ESTree node, whose shapes oxc's node types mirror, or a
 * vue-eslint-parser node in a `.vue` file. Unlike oxc nodes they carry `range` and `loc` besides
 * `start` and `end`.
 */
export type LintNode = Node | AST.Node;

export interface ShadcnLint {
  plugin: ShadcnPlugin;
  colorTokensFor(file: string): Set<string> | null;
  /** The stylesheet that holds the file's Tailwind theme. */
  themeFileFor(file: string): string | null;
  /** Each upstream Rule's `meta.messages`, keyed by Rule name. */
  templates: Record<string, Record<string, string>>;
}

interface ShadcnRuleConfig {
  key: string;
  name: string;
  entry: RuleEntry;
  settings: unknown;
  settingsKey: string;
  /** Names of the class helpers the Rule reads calls to, or undefined when every file is linted. */
  helpers?: RegExp;
}

interface FileLint {
  // undefined: not parsed yet; null: the file did not parse.
  sourceCode?: SourceCode | null;
  messages: Map<string, LintMessage[]>;
}

interface RunLint {
  linter?: ShadcnLinter;
  rules: Map<string, ShadcnRuleConfig>;
  activeFileKey?: string;
  activeFile?: FileLint;
}

let shadcnLint: Promise<ShadcnLint> | undefined;

export function loadShadcnLint(): Promise<ShadcnLint> {
  shadcnLint ??= import("@shadcn/lint").then((shadcn) => ({
    // Boundary: the plugin's Rules are typed by the ESLint contexts they were written against.
    plugin: recordingReportData(shadcn.plugin as unknown as ShadcnPlugin),
    colorTokensFor: shadcn.project.colorTokensFor,
    themeFileFor: shadcn.project.themeFileFor,
    templates: Object.fromEntries(
      Object.entries(shadcn.plugin.rules).map(([name, rule]) => [name, rule.meta.messages]),
    ),
  }));
  return shadcnLint;
}

// Project Inventory lives as long as one Doctor Run; only the active file and workspace view keep
// their Linter and SourceCode alive so memory stays bounded across monorepo packages.
const runs = new WeakMap<ProjectInfo, RunLint>();
let activeRun: WeakRef<RunLint> | undefined;

export async function lintShadcnRule(ctx: RuleContext, name: string): Promise<LintMessage[]> {
  const lint = await loadShadcnLint();
  let run = runs.get(ctx.project);
  if (!run) {
    run = {
      rules: new Map(),
    };
    runs.set(ctx.project, run);
  }
  const previous = activeRun?.deref();
  if (previous && previous !== run) {
    previous.activeFileKey = undefined;
    previous.activeFile = undefined;
    previous.linter = undefined;
  }
  activeRun = new WeakRef(run);
  const linter = (run.linter ??= new ShadcnLinter());
  const config = shadcnRuleConfig(name, ctx.options);
  run.rules.set(config.key, config);

  const fileKey = `${ctx.file.path}\0${ctx.file.hash}`;
  let file = run.activeFileKey === fileKey ? run.activeFile : undefined;
  if (!file) {
    run.activeFileKey = fileKey;
    run.activeFile = file = { messages: new Map() };
  }
  const cached = file.messages.get(config.key);
  if (cached) return cached;
  if (file.sourceCode === null) return [];
  if (!mayHaveFindings(ctx.file.path, ctx.file.text, config)) {
    file.messages.set(config.key, []);
    return [];
  }

  // Every design-system Rule already seen in this run joins one verify, so a file is linted once per
  // batch of Rules instead of once per Rule. Later Rules on the same file reuse the parse.
  const batch = [config];
  const names = new Set([config.name]);
  for (const other of run.rules.values()) {
    if (other.settingsKey !== config.settingsKey || names.has(other.name)) continue;
    if (file.messages.has(other.key)) continue;
    batch.push(other);
    names.add(other.name);
  }

  // Boundary: `SfcHandle.descriptor` is `unknown`; `parseSfcFile` builds it with compiler-sfc.
  const sfc = ctx.file.path.endsWith(".vue")
    ? (ctx.file.sfc ?? (await parseSfcFile(ctx.file.path, ctx.file.text)))
    : undefined;
  let messages: LintMessage[];
  try {
    messages = verify(lint, linter, file, ctx, batch, config, sfc?.descriptor);
  } catch (error) {
    // Another Rule's invalid options must not fail this Rule.
    if (batch.length === 1) throw error;
    batch.length = 1;
    messages = verify(lint, linter, file, ctx, batch, config, sfc?.descriptor);
  }
  const fatal = messages.find((message) => message.fatal);
  if (fatal)
    addEvidenceGap(
      ctx,
      `Design-system Rules could not parse ${ctx.file.relativePath}: ${fatal.message}`,
    );
  if (file.sourceCode === undefined) file.sourceCode = linter.getSourceCode();
  const ruleMessages = (rule: ShadcnRuleConfig) =>
    messages.filter((message) => message.ruleId === rule.name && !message.fatal);
  for (const rule of batch) file.messages.set(rule.key, ruleMessages(rule));
  return ruleMessages(config);
}

function verify(
  lint: ShadcnLint,
  linter: ShadcnLinter,
  file: FileLint,
  ctx: RuleContext,
  batch: ShadcnRuleConfig[],
  config: ShadcnRuleConfig,
  descriptor: unknown,
): LintMessage[] {
  return recordingReports(() =>
    linter.verify(
      file.sourceCode ?? ctx.file.text,
      {
        plugin: lint.plugin,
        settings: { shadcn: config.settings },
        rules: Object.fromEntries(batch.map((rule) => [rule.name, rule.entry])),
      },
      {
        filename: ctx.file.relativePath,
        physicalFilename: ctx.file.path,
        cwd: ctx.project.root,
        // Boundary: the SFC handle types its descriptor as unknown; it is @vue/compiler-sfc's descriptor.
        descriptor: descriptor as SFCDescriptor | undefined,
      },
    ),
  );
}

// One gap per file is enough to mark its evidence partial, including one Doctor's parser added.
export function addEvidenceGap(ctx: RuleContext, message: string): void {
  const { path, relativePath } = ctx.file;
  if (
    ctx.project.evidenceGaps?.some(
      ({ files }) => files.includes(path) || files.includes(relativePath),
    )
  )
    return;
  ctx.project.evidenceGaps = [
    ...(ctx.project.evidenceGaps ?? []),
    { source: "vite-doctor/design-system", message, files: [relativePath] },
  ];
}

function unwrapRuleOptions(options: unknown): { ruleOptions: unknown; settings: unknown } {
  // Doctor config may wrap the upstream options as `{ options, settings }`, or pass them directly.
  if (
    typeof options !== "object" ||
    options === null ||
    !("options" in options || "settings" in options)
  )
    return { ruleOptions: options, settings: undefined };
  return {
    ruleOptions: "options" in options ? options.options : undefined,
    settings: "settings" in options ? options.settings : undefined,
  };
}

function shadcnRuleConfig(name: string, options: unknown): ShadcnRuleConfig {
  const { ruleOptions, settings } = unwrapRuleOptions(options);
  const entry: RuleEntry = ruleOptions === undefined ? "error" : ["error", ruleOptions];
  const settingsKey = stableKey(settings);
  return {
    key: `${name}\0${stableKey(entry)}\0${settingsKey}`,
    name,
    entry,
    settings,
    settingsKey,
    // Rule options can scan every string or report a policy error on every file.
    helpers: ruleOptions === undefined ? helperPattern(settings) : undefined,
  };
}

// @shadcn/lint's defaults, plus the helpers `settings.shadcn` adds.
const defaultHelpers = ["cn", "cx", "clsx", "cva", "tv", "twMerge", "twJoin", "classNames"];

function helperPattern(settings: unknown): RegExp {
  const configured = (key: string): string[] => {
    const value: unknown =
      typeof settings === "object" && settings !== null ? Reflect.get(settings, key) : undefined;
    const list = Array.isArray(value) ? value : [value];
    return list.every((item) => typeof item === "string") ? list : [];
  };
  const names = [
    ...defaultHelpers,
    ...configured("mergeFunctions"),
    ...configured("variantFunctions"),
  ].map((name) => name.slice(name.lastIndexOf(".") + 1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\w$])(?:${names.join("|")})(?![\\w$])`);
}

// Every @shadcn/lint finding starts at a class, style, or color attribute (fill, stroke, stop-color,
// ...), an object key spread into one, a `<style>` element, or a call to a class helper.
const markupWords = /class|style|fill|stroke|color/i;
// Escapes and character references decode to names the raw text does not spell, such as
// `c\u006e(...)` or Vue's `['st&#121;le']`.
const encodedName = /\\(?:u|x|[0-7])|&(?:#|[a-z][a-z\d]*;)/i;
// TypeScript parses these without JSX, so only helper calls can hold classes.
const plainTypeScript = /\.[cm]?ts$/;

/**
 * False when the file cannot hold anything the Rule reads, so the ESLint parse can be skipped.
 * Inline `eslint` comments can change a Rule's options, so files with them are always linted.
 */
function mayHaveFindings(path: string, text: string, config: ShadcnRuleConfig): boolean {
  if (!config.helpers || text.includes("eslint") || encodedName.test(text)) return true;
  if (config.helpers.test(text)) return true;
  return !plainTypeScript.test(path) && markupWords.test(text);
}

let unserializableKeys = 0;

function stableKey(value: unknown): string {
  try {
    return json(value) ?? "undefined";
  } catch {
    return `unserializable:${++unserializableKeys}`;
  }
}

// `JSON.stringify(undefined)` is undefined, which its types leave out.
function json(value: unknown): string | undefined {
  return JSON.stringify(value);
}

export function lintRange(source: string, message: LintMessage, bomOffset: number) {
  const start = Math.max(0, offsetAt(source, message.line, message.column, bomOffset));
  const end =
    message.endLine && message.endColumn
      ? offsetAt(source, message.endLine, message.endColumn, bomOffset)
      : start;
  return {
    start,
    end,
    line: message.line,
    column: message.column + (message.line === 1 ? bomOffset : 0),
  };
}

/** The offset of a 1-based line and column, counting from `bomOffset`. */
function offsetAt(source: string, line: number, column: number, bomOffset: number): number {
  let offset = bomOffset;
  for (let current = 1; current < line; current++) offset = source.indexOf("\n", offset) + 1;
  return offset + column - 1;
}
