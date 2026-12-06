import { dirname, join, relative } from "pathe";
import {
  scopeNode,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { createRule, type RuleContext } from "../../../core/index.js";
import type { ImportGraph } from "../../../core/file-facts.js";
import { parseScriptSync } from "../../../core/internal/script.js";
import {
  analyzeScript,
  scopeDialect,
  type ScriptScope,
} from "../../../core/internal/script-scope.js";
import { walkScriptLocal } from "../../../core/rule-authoring.js";
import { diagnostics } from "../../../diagnostics.js";
import { htmlModuleScripts } from "./html-module-scripts.js";
import { readProjectSources } from "./shared.js";
import { objectProperties, resolveConst, staticConfig } from "./static-config.js";

const RULE_ID = "vite/define/no-dead-define-guard";
const CONFIG_RE = /^vite\.config\.[cm]?[jt]s$/;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:tests?|__tests__)\//;
const PUBLISHED_ENTRY_FIELDS = ["exports", "main", "module", "browser", "bin", "types"];

export const noDeadDefineGuard = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not guard Vite define constants with try/catch",
    description:
      "Reports try/catch around a bare read of a Vite define constant in files the declaring config transforms.",
    category: "configuration",
    severity: "info",
    confidence: "heuristic-high",
    execution: "workspace",
    docsUrl: "https://vite.dev/config/shared-options.html#define",
    requires: { crossFile: true },
    requiresContext: ["cross-file"],
    consumesEvidence: ["graph"],
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const configs = ctx.fs.glob("**/vite.config.*", { exclude: ["**/node_modules/**"] });
        const owners = new Set(configs.map((file) => dirname(file)));
        const sources = new Map(
          (await readProjectSources(ctx)).map(({ file, text }) => [file, text]),
        );
        let graph: ImportGraph | undefined;
        for (const config of configs) {
          const root = dirname(config);
          if (!CONFIG_RE.test(config.slice(root.length + 1)) || !isApplication(ctx, root)) continue;
          if (configs.some((other) => other !== config && dirname(other) === root)) continue;
          const keys = inertDefineKeys(ctx, config);
          if (!keys.size) continue;
          const index = join(root, "index.html");
          const html = ctx.fs.readText(index);
          if (!html) continue;
          const entries = new Set<string>();
          for (const script of await htmlModuleScripts(index, html)) {
            if (!("src" in script) || !/^(?!\/\/)[\w./-]+$/.test(script.src)) continue;
            if (ctx.fs.exists(join(root, "public", script.src))) continue;
            entries.add(join(root, script.src));
          }
          if (!entries.size) continue;
          graph ??= await ctx.inventory.importGraph();
          const files = appModules(graph, entries, (file) => {
            const path = relative(root, file);
            return (
              sources.has(file) &&
              file.startsWith(`${root}/`) &&
              !path.startsWith("public/") &&
              !TEST_FILE_RE.test(path) &&
              !ctx.fs.exists(join(root, "public", path)) &&
              projectOwner(ctx, file, owners) === root
            );
          });
          for (const [file, text] of sources) {
            if (!files.has(file) || file.endsWith(".vue")) continue;
            if (![...keys].some((key) => text.includes(key))) continue;
            reportGuards(ctx, file, text, keys);
          }
        }
      },
    };
  },
});

function appModules(graph: ImportGraph, entries: Set<string>, owned: (file: string) => boolean) {
  const dependencies = (file: string) => graph.importsOf(file).filter((edge) => !edge.typeOnly);
  const reachable = new Set([...entries].filter(owned));
  for (const file of reachable) {
    for (const edge of dependencies(file)) {
      if (
        edge.to &&
        !reachable.has(edge.to) &&
        edge.kind !== "auto-import" &&
        /^\.{1,2}\/[\w./-]+$/.test(edge.specifier) &&
        owned(edge.to)
      )
        reachable.add(edge.to);
    }
  }

  // An importer outside the app entry graph can also run its dependencies without this config.
  const shared = new Set(
    [...reachable].filter((file) =>
      graph.importersOf(file).some((edge) => !edge.typeOnly && !reachable.has(edge.from)),
    ),
  );
  for (const file of shared) {
    for (const edge of dependencies(file)) {
      if (edge.to && reachable.has(edge.to)) shared.add(edge.to);
    }
  }
  for (const file of shared) reachable.delete(file);
  return reachable;
}

/** The nearest directory above `file` with its own package.json or Vite config. */
function projectOwner(ctx: RuleContext, file: string, configDirs: ReadonlySet<string>): string {
  let dir = dirname(file);
  while (dir !== ctx.project.root && dir !== dirname(dir)) {
    if (configDirs.has(dir) || ctx.fs.exists(join(dir, "package.json"))) return dir;
    dir = dirname(dir);
  }
  return dir;
}

/** A package that publishes an entry is built into other projects, which may not define the key. */
function isApplication(ctx: RuleContext, root: string): boolean {
  const manifest = ctx.fs.readJson(join(root, "package.json"));
  return (
    typeof manifest !== "object" ||
    manifest === null ||
    PUBLISHED_ENTRY_FIELDS.every((field) => !(field in manifest))
  );
}

/** The define keys whose replacement is a literal, so reading them cannot throw. */
function inertDefineKeys(ctx: RuleContext, configFile: string): Set<string> {
  const keys = new Set<string>();
  const text = ctx.fs.readText(configFile);
  if (text === undefined || !text.includes("define")) return keys;
  const scope = analyzeScript(text, scopeDialect(configFile));
  const config = scope && staticConfig(scope);
  if (!scope || !config) return keys;
  if (
    ["root", "publicDir", "environments", "build", "builder", "resolve", "esbuild", "oxc"].some(
      (option) => config.has(option),
    )
  )
    return keys;
  if (config.has("plugins")) {
    const plugins = resolveConst(scope, config.get("plugins"));
    if (plugins?.type !== "ArrayExpression" || plugins.elements.length) return keys;
  }
  const define = objectProperties(scope, config.get("define"));
  for (const [key, value] of define ?? [])
    if (/^[A-Za-z_$][\w$]*$/.test(key) && isInertValue(value)) keys.add(key);
  return keys;
}

// Vite splices a define value into the code as written, so only a literal is safe to read.
function isInertValue(node: Node): boolean {
  const value = unwrapExpression(node, TYPE_AND_PARENS);
  if (value.type === "Literal" && typeof value.value !== "string") return isPrimitiveLiteral(value);
  const text =
    value.type === "Literal"
      ? value.value
      : value.type === "TemplateLiteral" && value.expressions.length === 0
        ? value.quasis[0]?.value.cooked
        : undefined;
  if (typeof text !== "string") return false;
  const parsed = parseScriptSync("define.js", `(${text}\n)`, { sourceType: "module" });
  const [statement] = parsed.program.body;
  if (
    parsed.errors.length ||
    parsed.comments.length ||
    parsed.program.body.length !== 1 ||
    statement.type !== "ExpressionStatement"
  )
    return false;
  const replacement = unwrapExpression(statement.expression, TYPE_AND_PARENS);
  return (
    isPrimitiveLiteral(replacement) ||
    (replacement.type === "TemplateLiteral" && replacement.expressions.length === 0)
  );
}

function isPrimitiveLiteral(value: Node): boolean {
  return (
    value.type === "Literal" &&
    !("regex" in value) &&
    !("bigint" in value) &&
    (value.value === null ||
      typeof value.value === "string" ||
      typeof value.value === "boolean" ||
      (typeof value.value === "number" && Number.isFinite(value.value)))
  );
}

function reportGuards(ctx: RuleContext, file: string, text: string, keys: ReadonlySet<string>) {
  const scope = analyzeScript(text, scopeDialect(file));
  if (!scope) return;
  const precedingLet = new Map<Node, NodeOf<"VariableDeclaration">>();
  walkScriptLocal(scope.ast, (node) => {
    if (node.type === "Program" || node.type === "BlockStatement") {
      for (let index = 1; index < node.body.length; index++) {
        const previous = node.body[index - 1];
        const current = node.body[index];
        if (
          previous.type === "VariableDeclaration" &&
          previous.kind === "let" &&
          current.type === "TryStatement"
        )
          precedingLet.set(current, previous);
      }
    }
    if (node.type !== "TryStatement" || !node.handler) return;
    const name = readsOnlyDefine(scope, node.block.body, keys, precedingLet.get(node));
    if (!name) return;
    ctx.report(
      diagnostics.VITE0034({
        why: `${name} is a define constant of the Vite config that transforms this file, so Vite replaces it with a literal before the code runs. Reading a literal cannot throw, so the catch never runs.`,
        fix: `Read ${name} directly and delete the catch, preserving any finally block. Keep the guard if this file also runs where the config does not define ${name}.`,
      }),
      {
        ruleId: RULE_ID,
        severity: ctx.severity,
        category: "configuration",
        file,
        range: ctx.helpers.rangeFromOffsets(file, text, node.start, node.start + "try".length),
      },
    );
  });
}

/** The define constant a try block reads and does nothing else with, such as `return __X__`. */
function readsOnlyDefine(
  scope: ScriptScope,
  body: readonly Node[],
  keys: ReadonlySet<string>,
  precedingLet: NodeOf<"VariableDeclaration"> | undefined,
): string | undefined {
  if (body.length !== 1) return;
  const [statement] = body;
  let read: Node | null | undefined;
  if (statement.type === "ReturnStatement") read = statement.argument;
  else if (statement.type === "ExpressionStatement") {
    const expression = statement.expression;
    if (expression.type === "AssignmentExpression") {
      if (!precedingLet || expression.operator !== "=" || expression.left.type !== "Identifier")
        return;
      const definition = scope.references.get(expression.left)?.resolved?.defs[0];
      if (definition?.type !== "Variable" || scopeNode(definition.parent) !== precedingLet) return;
      read = expression.right;
    } else read = expression;
  } else if (
    statement.type === "VariableDeclaration" &&
    (statement.kind === "const" || statement.kind === "let" || statement.kind === "var") &&
    statement.declarations.length === 1 &&
    statement.declarations[0].id.type === "Identifier"
  )
    read = statement.declarations[0].init;
  const identifier = unwrapExpression(read, TYPE_AND_PARENS);
  if (identifier?.type !== "Identifier" || !keys.has(identifier.name)) return;
  return isGlobalRead(scope, identifier) ? identifier.name : undefined;
}

/** Whether the name is the global the define replaces: unbound, or only declared for the types. */
function isGlobalRead(scope: ScriptScope, identifier: NodeOf<"Identifier">): boolean {
  const resolved = scope.references.get(identifier)?.resolved;
  return (
    !resolved ||
    resolved.defs.every((definition) => {
      const declaration = scopeNode(definition.parent);
      return !!declaration && "declare" in declaration && !!declaration.declare;
    })
  );
}
