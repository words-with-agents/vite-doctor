import { dirname, join, relative } from "pathe";
import {
  scopeNode,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../core/ast.js";
import { createRule, type RuleContext } from "../../../core/index.js";
import {
  analyzeScript,
  scopeDialect,
  type ScriptScope,
} from "../../../core/internal/script-scope.js";
import { walkScriptLocal } from "../../../core/rule-authoring.js";
import { diagnostics } from "../../../diagnostics.js";
import { isLiteralPrimitive, memberPath, readProjectSources } from "./shared.js";
import { objectProperties, staticConfig } from "./static-config.js";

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
        const sources = (await readProjectSources(ctx)).filter(
          (source) =>
            !source.file.endsWith(".vue") &&
            !TEST_FILE_RE.test(relative(ctx.project.root, source.file)),
        );
        let importedFrom: Map<string, string[]> | undefined;
        for (const config of configs) {
          const root = dirname(config);
          if (!CONFIG_RE.test(config.slice(root.length + 1)) || !isApplication(ctx, root)) continue;
          const keys = inertDefineKeys(ctx, config);
          if (!keys.size) continue;
          const files = sources.filter(
            (source) =>
              source.file.startsWith(`${root}/`) && projectOwner(ctx, source.file, owners) === root,
          );
          if (!files.length) continue;
          importedFrom ??= await importersByFile(ctx);
          for (const { file, text } of files) {
            if (importedFrom.get(file)?.some((importer) => !importer.startsWith(`${root}/`)))
              continue;
            if (![...keys].some((key) => text.includes(key))) continue;
            reportGuards(ctx, file, text, keys);
          }
        }
      },
    };
  },
});

async function importersByFile(ctx: RuleContext) {
  const importers = new Map<string, string[]>();
  for (const edge of (await ctx.inventory.importGraph()).edges) {
    if (!edge.to) continue;
    const list = importers.get(edge.to);
    if (list) list.push(edge.from);
    else importers.set(edge.to, [edge.from]);
  }
  return importers;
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
  // `root` moves the project, and `environments` can give each environment another define.
  if (!scope || !config || config.has("root") || config.has("environments")) return keys;
  const define = objectProperties(scope, config.get("define"));
  for (const [key, value] of define ?? [])
    if (/^[A-Za-z_$][\w$]*$/.test(key) && isInertValue(value)) keys.add(key);
  return keys;
}

// Vite splices a define value into the code as written, so only a literal is safe to read.
function isInertValue(node: Node): boolean {
  const value = unwrapExpression(node, TYPE_AND_PARENS);
  if (value.type === "Literal")
    return typeof value.value === "string" ? isLiteralPrimitive(value.value) : true;
  if (value.type === "TemplateLiteral")
    return (
      value.expressions.length === 0 && isLiteralPrimitive(value.quasis[0]?.value.cooked ?? "")
    );
  return value.type === "CallExpression" && memberPath(value.callee) === "JSON.stringify";
}

function reportGuards(ctx: RuleContext, file: string, text: string, keys: ReadonlySet<string>) {
  const scope = analyzeScript(text, scopeDialect(file));
  if (!scope) return;
  walkScriptLocal(scope.ast, (node) => {
    if (node.type !== "TryStatement" || !node.handler) return;
    const name = readsOnlyDefine(scope, node.block.body, keys);
    if (!name) return;
    ctx.report(
      diagnostics.VITE0034({
        why: `${name} is a define constant of the Vite config that transforms this file, so Vite replaces it with a literal before the code runs. Reading a literal cannot throw, so the catch never runs.`,
        fix: `Read ${name} directly and delete the try/catch. If this file also runs where the config does not define ${name}, such as a library that other projects bundle, declare the fallback as a define default in the consumer instead.`,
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
): string | undefined {
  if (body.length !== 1) return;
  const [statement] = body;
  let read: Node | null | undefined;
  if (statement.type === "ReturnStatement") read = statement.argument;
  else if (statement.type === "ExpressionStatement") {
    const expression = statement.expression;
    read = expression.type === "AssignmentExpression" ? expression.right : expression;
  } else if (statement.type === "VariableDeclaration" && statement.declarations.length === 1)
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
