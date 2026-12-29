import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { Comment, Program } from "oxc-parser";
import {
  analyzeScriptProgram,
  firstError,
  parseEstree,
  scopeDialect,
  type ScopeManager,
} from "../../../core/internal/script-scope.js";
import {
  decorate,
  LineTable,
  lintVisitorKeys,
  type Located,
  type Node,
  type Range,
  type SourceLocation,
  type VDocumentFragment,
  type VElement,
} from "./lint-ast.js";
import { adaptTemplate, parseVueScript } from "./vue-template-adapter.js";

// Runs the upstream @shadcn/lint Rules without ESLint: oxc parses the script, scope-manager analyzes
// it, and `@vue/compiler-sfc`'s template AST stands in for vue-eslint-parser's. The shapes handed to
// a Rule, and the messages it produces, are the ones ESLint's `Linter.verify` would give.

interface Fix {
  range: Range;
  text: string;
}

export interface LintMessage {
  ruleId: string | null;
  severity: 1 | 2;
  message: string;
  messageId?: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  fatal?: boolean;
  fix?: Fix;
  suggestions?: Array<{
    desc: string;
    messageId?: string;
    data?: Record<string, unknown>;
    fix: Fix;
  }>;
}

export type RuleEntry = "error" | ["error", ...unknown[]];

type Visitor = Record<string, ((node: never) => void) | undefined>;

interface ReportDescriptor {
  node?: { loc: SourceLocation };
  loc?: SourceLocation | SourceLocation["start"];
  message?: string;
  messageId?: string;
  data?: Record<string, unknown>;
  fix?: (fixer: Fixer) => Fix | null;
  suggest?: Array<{
    desc?: string;
    messageId?: string;
    data?: Record<string, unknown>;
    fix: (fixer: Fixer) => Fix | null;
  }>;
}

interface Fixer {
  replaceText(node: { range: Range }, text: string): Fix;
}

interface RuleContext {
  id: string;
  options: unknown[];
  settings: unknown;
  filename: string;
  physicalFilename: string;
  cwd: string;
  sourceCode: SourceCode;
  getFilename(): string;
  getPhysicalFilename(): string;
  getCwd(): string;
  report(descriptor: ReportDescriptor): void;
}

interface PluginRule {
  meta: { messages: Record<string, string>; schema?: unknown };
  create(context: RuleContext): Visitor;
}

export interface ShadcnPlugin {
  rules: Record<string, PluginRule>;
}

export interface LintConfig {
  plugin: ShadcnPlugin;
  settings: unknown;
  /** Rule ids such as `shadcn/no-restyle`. */
  rules: Record<string, RuleEntry>;
}

export interface LintInput {
  filename: string;
  physicalFilename: string;
  cwd: string;
  /** The SFC descriptor of a `.vue` file. */
  descriptor?: SFCDescriptor;
}

interface ParsedComment {
  type: "Line" | "Block";
  value: string;
  range: Range;
  loc: SourceLocation;
}

type TemplateVisitorDefiner = (templateVisitor: Visitor, scriptVisitor?: Visitor) => Visitor;

type ParserServices = { defineTemplateBodyVisitor?: TemplateVisitorDefiner };

export class SourceCode {
  readonly parserServices: ParserServices = {};
  readonly visitorKeys = lintVisitorKeys();
  readonly directives: DirectiveAction[];
  readonly configs: InlineConfig[];
  /** What ESLint reports about the comments themselves, such as a config it cannot parse. */
  readonly problems: LintMessage[];
  // The template listeners of the Rules in the current `verify`, which one traversal serves.
  templateListeners: Visitor[] | undefined;
  private scopes: ScopeManager | undefined;

  constructor(
    readonly text: string,
    readonly ast: Program & { templateBody?: VElement | null },
    comments: ParsedComment[],
    /** The template's comments, which take eslint-disable directives but no config. */
    templateComments: ParsedComment[],
    readonly fragment: VDocumentFragment | null,
    /** The length of a byte order mark kept in `text`, which ESLint's offsets do not count. */
    readonly bom: number,
    /** The nodes of `ast` and of its template, in the order ESLint visits them. */
    readonly nodes: readonly Located[],
    readonly templateNodes: readonly Located[],
  ) {
    this.directives = directiveActions([...comments, ...templateComments]);
    const inline = comments.map(inlineComment);
    this.configs = inline.flatMap((entry) => entry.configs);
    this.problems = inline.flatMap((entry) => entry.problems);
    if (ast.templateBody) {
      this.parserServices.defineTemplateBodyVisitor = (template, script) =>
        this.defineTemplateBodyVisitor(template, script);
    }
  }

  get scopeManager(): ScopeManager {
    return (this.scopes ??= analyzeScriptProgram(this.ast, "module", true));
  }

  getText(node?: { range: Range }): string {
    return node ? this.text.slice(node.range[0], node.range[1]) : this.text;
  }

  getScope(node: Node): ScopeManager["scopes"][number] {
    const inner = node.type !== "Program";
    for (
      let current: Node | null | undefined = node;
      current;
      current = Reflect.get(current, "parent")
    ) {
      // Boundary: scope-manager types its nodes as TS-ESTree; the nodes here are oxc's, plus template nodes it does not know.
      const scope = this.scopeManager.acquire(current as never, inner);
      if (scope) return scope.type === "function-expression-name" ? scope.childScopes[0] : scope;
    }
    return this.scopeManager.scopes[0];
  }

  private defineTemplateBodyVisitor(template: Visitor, script: Visitor = {}): Visitor {
    this.templateListeners?.push(template);
    return script;
  }
}

/** The files ESLint's flat config matched upstream: scripts and Vue SFCs. */
const LINTED_FILE = /\.(?:[cm]?[jt]s|[jt]sx|vue)$/u;

export class ShadcnLinter {
  private last: SourceCode | null = null;

  /** The SourceCode of the last `verify`, or null when that file did not parse. */
  getSourceCode(): SourceCode | null {
    return this.last;
  }

  /** Lints a file's text, or a SourceCode a previous `verify` returned. */
  verify(source: string | SourceCode, config: LintConfig, input: LintInput): LintMessage[] {
    if (!LINTED_FILE.test(input.filename)) {
      this.last = null;
      return [
        {
          ruleId: null,
          severity: 1,
          message: `No matching configuration found for ${input.filename}.`,
          line: 0,
          column: 0,
        },
      ];
    }
    const rules = new Map<string, ConfiguredRule>();
    for (const [id, entry] of Object.entries(config.rules)) {
      const options = Array.isArray(entry) ? entry.slice(1) : [];
      const rule = ruleFor(config.plugin, id);
      if (!rule)
        throw new Error(
          `Key "rules": Key "${id}": Could not find "${id.slice(id.indexOf("/") + 1)}" in plugin.`,
        );
      const problem = optionsProblem(rule, options);
      if (problem) throw new Error(`Key "rules": Key "${id}":\n${problem}`);
      rules.set(id, { rule, options, severity: 2 });
    }
    let code: SourceCode;
    if (typeof source === "string") {
      const parsed = parseSource(source, input);
      if ("fatal" in parsed) {
        this.last = null;
        return [parsed.fatal];
      }
      code = parsed;
    } else code = source;
    this.last = code;
    const messages: LintMessage[] = [
      ...code.problems,
      ...applyInlineConfig(code, config.plugin, rules),
    ];
    const visitors: Visitor[] = [];
    const templateListeners: Visitor[] = [];
    code.templateListeners = templateListeners;
    try {
      for (const [id, { rule, options, severity }] of rules) {
        const earlier = templateListeners.length;
        const visitor = rule.create({
          id,
          options,
          settings: config.settings,
          filename: input.filename,
          physicalFilename: input.physicalFilename,
          cwd: input.cwd,
          sourceCode: code,
          getFilename: () => input.filename,
          getPhysicalFilename: () => input.physicalFilename,
          getCwd: () => input.cwd,
          report: (descriptor) => messages.push(toMessage(code, id, rule, severity, descriptor)),
        });
        const unsupported = [visitor, ...templateListeners.slice(earlier)]
          .flatMap((listeners) => Object.keys(listeners))
          .find((selector) => !/^[A-Za-z]+$/.test(selector));
        if (unsupported)
          throw new Error(`Selector ${unsupported} of ${id} is not supported by the Doctor runner`);
        visitors.push(visitor);
      }
      visit(code.nodes, visitors);
      visit(code.templateNodes, templateListeners);
    } finally {
      code.templateListeners = undefined;
    }
    return messages
      .filter((message) => !isDisabled(code.directives, message))
      .sort((left, right) => left.line - right.line || left.column - right.column);
  }
}

function parseSource(text: string, input: LintInput): SourceCode | { fatal: LintMessage } {
  const bom = text.charCodeAt(0) === 0xfeff;
  const isVue = input.filename.endsWith(".vue");
  // ESLint lints the text without its byte order mark. A `.vue` file keeps it, so the offsets of
  // the SFC descriptor stay valid, and the line table leaves it out of line 1.
  const source = bom && !isVue ? text.slice(1) : text;
  const lines = new LineTable(source, bom && isVue ? 1 : 0);
  const fatal = (message: string, offset: number): { fatal: LintMessage } => {
    const { line, column } = lines.positionAt(offset);
    return {
      fatal: {
        ruleId: null,
        fatal: true,
        severity: 2,
        message: `Parsing error: ${message}`,
        line,
        column: column + 1,
      },
    };
  };
  let program: Program;
  let comments: Comment[];
  let templateBody: VElement | null = null;
  let fragment: VDocumentFragment | null = null;
  let templateComments: ParsedComment[] = [];
  if (isVue) {
    if (!input.descriptor) return fatal("The SFC descriptor is missing", 0);
    const script = parseVueScript(source, input.descriptor);
    if ("error" in script) return fatal(script.error.message, script.error.offset);
    ({ program, comments } = script);
    const template = adaptTemplate(source, input.descriptor, script.dialect);
    ({ templateBody, fragment } = template);
    templateComments = template.comments.map(({ value, range }) => ({
      type: "Block",
      value,
      range,
      loc: { start: lines.positionAt(range[0]), end: lines.positionAt(range[1]) },
    }));
  } else {
    const dialect = scopeDialect(input.filename);
    let result = parseEstree(source, dialect);
    // TypeScript reads type syntax in JavaScript files without a parse error, so typescript-estree
    // accepted it there.
    if (dialect === "jsx" && firstError(result)) result = parseEstree(source, "tsx");
    const error = firstError(result);
    if (error) return fatal(error.message, error.labels[0]?.start ?? 0);
    ({ program, comments } = result);
  }
  program.sourceType = "module";
  const nodes = decorate(program, null, lines);
  // ESLint walks the root `<template>`, not the fragment that holds it.
  const templateNodes = fragment ? decorate(fragment, null, lines).slice(1) : [];
  const ast = Object.assign(program, { templateBody });
  return new SourceCode(
    source,
    ast,
    comments.map((comment) => {
      const range: Range = [comment.start, comment.end];
      return {
        type: comment.type,
        value: comment.value,
        range,
        loc: { start: lines.positionAt(range[0]), end: lines.positionAt(range[1]) },
      };
    }),
    templateComments,
    fragment,
    bom && isVue ? 1 : 0,
    nodes,
    templateNodes,
  );
}

/** Calls each visitor's listener for the type of each node, node by node. */
function visit(nodes: readonly Located[], visitors: readonly Visitor[]) {
  type Listener = (node: Located) => void;
  const listeners = new Map<string, Listener[]>();
  for (const visitor of visitors) {
    for (const [type, listener] of Object.entries(visitor)) {
      if (!listener) continue;
      // SAFETY: Dispatch below only passes nodes whose type matches this visitor key.
      const callback = listener as Listener;
      const existing = listeners.get(type);
      if (existing) existing.push(callback);
      else listeners.set(type, [callback]);
    }
  }
  for (const node of nodes) {
    for (const listener of listeners.get(node.type) ?? []) listener(node);
  }
}

// ---- Rule options -------------------------------------------------------------------------------

function ruleFor(plugin: ShadcnPlugin, id: string): PluginRule | undefined {
  const name = id.slice("shadcn/".length);
  return id.startsWith("shadcn/") && Object.hasOwn(plugin.rules, name)
    ? plugin.rules[name]
    : undefined;
}

interface SchemaError {
  data: unknown;
  message: string;
  /** Set for an unknown property, with the properties the schema lists. */
  unexpected?: { property: string; expected: string[] };
}

/**
 * The text ESLint gives for options that break a Rule's `meta.schema`, or undefined when they fit.
 * ESLint validates the options array against `{ type: "array", items: [...meta.schema], maxItems }`
 * with Ajv 6, which stops at the first failing keyword.
 */
function optionsProblem(rule: PluginRule, options: unknown[]): string | undefined {
  const schemas: unknown[] = Array.isArray(rule.meta.schema) ? rule.meta.schema : [];
  const errors = validateSchema(
    { type: "array", items: schemas, maxItems: schemas.length },
    options,
  );
  if (!errors.length) return undefined;
  return errors
    .map(({ data, message, unexpected }) => {
      const value = `\tValue ${JSON.stringify(data)} ${message}.\n`;
      if (!unexpected) return value;
      const expected = unexpected.expected.map((property) => `"${property}"`).join(", ");
      return `${value}\t\tUnexpected property "${unexpected.property}". Expected properties: ${expected}.\n`;
    })
    .join("");
}

/** The JSON Schema keywords the @shadcn/lint Rules' `meta.schema` uses, in Ajv 6's evaluation order. */
function validateSchema(schema: unknown, data: unknown): SchemaError[] {
  if (typeof schema !== "object" || schema === null) return [];
  const keyword = (name: string): unknown => Reflect.get(schema, name);
  const type = keyword("type");
  if (typeof type === "string" && !hasType(type, data))
    return [{ data, message: `should be ${type}` }];
  const maxLength = keyword("maxLength");
  if (
    typeof data === "string" &&
    typeof maxLength === "number" &&
    Array.from(data).length > maxLength
  )
    return [{ data, message: `should NOT be longer than ${maxLength} characters` }];
  if (Array.isArray(data)) {
    const maxItems = keyword("maxItems");
    if (typeof maxItems === "number" && data.length > maxItems)
      return [{ data, message: `should NOT have more than ${maxItems} items` }];
    const items = keyword("items");
    for (const [index, item] of data.entries()) {
      const itemSchema: unknown = Array.isArray(items) ? items[index] : items;
      const errors = validateSchema(itemSchema, item);
      if (errors.length) return errors;
    }
  } else if (typeof data === "object" && data !== null) {
    const required = keyword("required");
    for (const name of Array.isArray(required) ? required : []) {
      if (Reflect.get(data, name) === undefined)
        return [{ data, message: `should have required property '${name}'` }];
    }
    const properties = keyword("properties");
    const known: object = typeof properties === "object" && properties ? properties : {};
    if (keyword("additionalProperties") === false) {
      const property = Object.keys(data).find((name) => !Object.hasOwn(known, name));
      if (property !== undefined)
        return [
          {
            data,
            message: "should NOT have additional properties",
            unexpected: { property, expected: Object.keys(known) },
          },
        ];
    }
    for (const [name, propertySchema] of Object.entries(known)) {
      const value: unknown = Reflect.get(data, name);
      if (value === undefined) continue;
      const errors = validateSchema(propertySchema, value);
      if (errors.length) return errors;
    }
  }
  const anyOf = keyword("anyOf");
  if (Array.isArray(anyOf)) {
    const errors: SchemaError[] = [];
    for (const option of anyOf) {
      const optionErrors = validateSchema(option, data);
      if (!optionErrors.length) return [];
      errors.push(...optionErrors);
    }
    return [...errors, { data, message: "should match some schema in anyOf" }];
  }
  return [];
}

function hasType(type: string, value: unknown): boolean {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return typeof value === type;
  }
}

// ---- Inline comments ----------------------------------------------------------------------------

interface DirectiveAction {
  line: number;
  column: number;
  disable: boolean | "line";
  /** Null for every Rule. */
  ruleIds: string[] | null;
}

const DIRECTIVE_LABEL = /^([a-z]+(?:-[a-z]+)*)(?:\s|$)/u;

function parseDirective(comment: ParsedComment): { label: string; value: string } | null {
  const [text = ""] = comment.value.trim().split(/\s-{2,}\s/u, 1);
  const match = DIRECTIVE_LABEL.exec(text);
  return match?.[1] ? { label: match[1], value: text.slice(match[0].length).trim() } : null;
}

function ruleList(value: string): string[] | null {
  const ids = value
    .split(",")
    .map((name) => name.trim().replace(/^(['"]?)(.*)\1$/su, "$2"))
    .filter(Boolean);
  return ids.length ? ids : null;
}

function directiveActions(comments: ParsedComment[]): DirectiveAction[] {
  const actions: DirectiveAction[] = [];
  for (const comment of comments) {
    const directive = parseDirective(comment);
    if (!directive) continue;
    const ruleIds = ruleList(directive.value);
    const { start, end } = comment.loc;
    const at = (line: number, column: number, disable: DirectiveAction["disable"]) =>
      actions.push({ line, column, disable, ruleIds });
    switch (directive.label) {
      case "eslint-disable-line":
        if (start.line !== end.line) break;
        at(start.line, 0, "line");
        break;
      case "eslint-disable-next-line":
        at(end.line + 1, 0, "line");
        break;
      case "eslint-disable":
      case "eslint-enable":
        // A line comment cannot open or close a range.
        if (comment.type === "Line") break;
        at(start.line, start.column + 1, directive.label === "eslint-disable");
        break;
    }
  }
  return actions.sort((left, right) => left.line - right.line || left.column - right.column);
}

function isDisabled(actions: DirectiveAction[], message: LintMessage): boolean {
  let disabled = false;
  for (const action of actions) {
    if (
      action.line > message.line ||
      (action.line === message.line && action.column > message.column)
    )
      break;
    if (action.ruleIds && (!message.ruleId || !action.ruleIds.includes(message.ruleId))) continue;
    if (action.disable === "line") {
      if (action.line === message.line) return true;
    } else {
      disabled = action.disable;
    }
  }
  return disabled;
}

const SEVERITIES = new Map<unknown, 1 | 2 | 0>([
  [0, 0],
  ["off", 0],
  [1, 1],
  ["warn", 1],
  [2, 2],
  ["error", 2],
]);

interface InlineConfig {
  ruleId: string;
  config: unknown;
  loc: SourceLocation;
}

/** What `/* eslint rule: config *\/` and `/* eslint-env *\/` comments say, or why ESLint refuses them. */
function inlineComment(comment: ParsedComment): {
  configs: InlineConfig[];
  problems: LintMessage[];
} {
  const none = { configs: [], problems: [] };
  if (comment.type !== "Block") return none;
  const directive = parseDirective(comment);
  if (directive?.label === "eslint-env")
    return {
      configs: [],
      problems: [
        problem(null, "/* eslint-env */ comments are no longer supported.", comment.loc, true),
      ],
    };
  if (directive?.label !== "eslint") return none;
  const parsed = parseConfigText(directive.value);
  if ("error" in parsed)
    return { configs: [], problems: [problem(null, parsed.error, comment.loc, true)] };
  return {
    configs: Object.entries(parsed.config).map(([ruleId, config]) => ({
      ruleId,
      config,
      loc: comment.loc,
    })),
    problems: [],
  };
}

function problem(
  ruleId: string | null,
  message: string,
  loc: SourceLocation,
  fatal = false,
): LintMessage {
  return {
    ruleId,
    severity: 2,
    message,
    line: loc.start.line,
    column: loc.start.column + 1,
    endLine: loc.end.line,
    endColumn: loc.end.column + 1,
    ...(fatal ? { fatal } : {}),
  };
}

function parseConfigText(text: string): { config: Record<string, unknown> } | { error: string } {
  // Consume strings as whole tokens so key and separator rewrites skip their contents.
  const normalized = text.replace(
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?<![-a-zA-Z0-9/])([-a-zA-Z0-9/]+)\s*:|([\]0-9])\s+(?=")|\b(off|warn|error)\b/gu,
    (token, key, separator, severity) => {
      if (key) return `"${key}":`;
      if (separator) return `${separator},`;
      if (severity) return JSON.stringify(severity);
      return token.startsWith("'") ? JSON.stringify(token.slice(1, -1)) : token;
    },
  );
  try {
    return { config: Object.fromEntries(Object.entries(JSON.parse(`{${normalized}}`))) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `Failed to parse JSON from '${normalized}': ${detail}` };
  }
}

interface ConfiguredRule {
  rule: PluginRule;
  options: unknown[];
  severity: 1 | 2;
}

/**
 * Applies `/* eslint shadcn/rule: config *\/` comments to `rules`, as ESLint does: the first comment
 * for a Rule wins, a severity alone keeps the options of the configuration, and a comment that
 * ESLint refuses is reported and ignored. Comments about other plugins' Rules are left alone.
 */
function applyInlineConfig(
  code: SourceCode,
  plugin: ShadcnPlugin,
  rules: Map<string, ConfiguredRule>,
): LintMessage[] {
  const problems: LintMessage[] = [];
  const configured = new Set<string>();
  for (const { ruleId, config, loc } of code.configs) {
    if (!ruleId.startsWith("shadcn/")) continue;
    const rule = ruleFor(plugin, ruleId);
    if (!rule) {
      problems.push(problem(ruleId, `Definition for rule '${ruleId}' was not found.`, loc));
      continue;
    }
    if (configured.has(ruleId)) {
      problems.push(
        problem(
          null,
          `Rule "${ruleId}" is already configured by another configuration comment in the preceding code. This configuration is ignored.`,
          loc,
        ),
      );
      continue;
    }
    const [level, ...inline] = Array.isArray(config) ? config : [config];
    const invalid = (detail: string) =>
      problems.push(
        problem(
          ruleId,
          `Inline configuration for rule "${ruleId}" is invalid:\n\t${detail}\n`,
          loc,
        ),
      );
    const severity = SEVERITIES.get(level);
    if (severity === undefined) {
      invalid(
        `Expected severity of "off", 0, "warn", 1, "error", or 2. You passed "${String(config)}".`,
      );
      continue;
    }
    const base = rules.get(ruleId);
    const options = inline.length || !base ? inline : base.options;
    if (severity === 0) {
      rules.delete(ruleId);
      configured.add(ruleId);
      continue;
    }
    // The options of the configuration were validated when it was read.
    const issue = inline.length || !base ? optionsProblem(rule, options) : undefined;
    if (issue) {
      invalid(issue.trim());
      continue;
    }
    rules.set(ruleId, { rule, options, severity });
    configured.add(ruleId);
  }
  return problems;
}

// ---- Reports ------------------------------------------------------------------------------------

function interpolate(text: string, data: Record<string, unknown> = {}): string {
  return text.replace(/\{\{([^{}]+?)\}\}/gu, (match, term: string) =>
    term.trim() in data ? String(data[term.trim()]) : match,
  );
}

const fixer: Fixer = {
  replaceText: (node, text) => ({ range: node.range, text }),
};

function toMessage(
  code: SourceCode,
  ruleId: string,
  rule: PluginRule,
  severity: 1 | 2,
  descriptor: ReportDescriptor,
): LintMessage {
  const template = descriptor.messageId
    ? rule.meta.messages[descriptor.messageId]
    : descriptor.message;
  if (template === undefined)
    throw new Error(`Rule ${ruleId} reported a message that does not exist`);
  const where = descriptor.loc ?? descriptor.node?.loc;
  if (!where) throw new Error(`Rule ${ruleId} reported without a location`);
  const { start, end } = "start" in where ? where : { start: where, end: undefined };
  const withoutBom = (edit: Fix): Fix => ({
    range: [edit.range[0] - code.bom, edit.range[1] - code.bom],
    text: edit.text,
  });
  const fix = descriptor.fix?.(fixer);
  const suggestions = descriptor.suggest
    ?.map((suggestion) => {
      const suggested = suggestion.fix(fixer);
      const desc = suggestion.messageId
        ? rule.meta.messages[suggestion.messageId]
        : suggestion.desc;
      if (!suggested || desc === undefined) return null;
      return {
        ...(suggestion.messageId === undefined ? {} : { messageId: suggestion.messageId }),
        ...(suggestion.data === undefined ? {} : { data: suggestion.data }),
        desc: interpolate(desc, suggestion.data),
        fix: withoutBom(suggested),
      };
    })
    .filter((suggestion) => suggestion !== null);
  return {
    ruleId,
    severity,
    message: interpolate(template, descriptor.data),
    ...(descriptor.messageId === undefined ? {} : { messageId: descriptor.messageId }),
    line: start.line,
    column: start.column + 1,
    ...(end ? { endLine: end.line, endColumn: end.column + 1 } : {}),
    ...(fix ? { fix: withoutBom(fix) } : {}),
    ...(suggestions?.length ? { suggestions } : {}),
  };
}
