import {
  propertyKeyOrIndex,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
} from "../../../core/ast.js";
import { createRule, type RuleContext } from "../../../core/index.js";
import {
  analyzeScript,
  analyzeVueScriptBlocks,
  scopeDialect,
  type ScriptScope,
} from "../../../core/internal/script-scope.js";
import { parseSfcFile } from "../../../core/internal/sfc.js";
import { walkScriptLocal } from "../../../core/rule-authoring.js";
import { diagnostics } from "../../../diagnostics.js";
import { isFunction, readProjectSources } from "./shared.js";

const RULE_ID = "vite/plugin/no-dead-resolved-config-guard";
const HOOK = "configResolved";

// Fields Vite's resolveConfig always sets to a non-nullish value on the config it hands to hooks.
const ALWAYS_RESOLVED = new Set([
  "appType",
  "base",
  "build",
  "cacheDir",
  "command",
  "env",
  "isProduction",
  "logger",
  "mode",
  "plugins",
  "preview",
  "resolve",
  "root",
  "server",
]);

type Guard = { name: string; start: number; end: number };

export const noDeadResolvedConfigGuard = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not guard fields of the resolved Vite config",
    description:
      "Reports a fallback or optional chain on a field Vite always sets in the config passed to configResolved.",
    category: "plugins",
    severity: "info",
    confidence: "heuristic-high",
    execution: "workspace",
    docsUrl: "https://vite.dev/guide/api-plugin.html#configResolved",
    requires: { crossFile: true },
  },
  create(ctx) {
    return {
      async onWorkspaceEnd() {
        const guards = new Map<string, { text: string; found: Guard[] }>();
        for (const { file, text } of await readProjectSources(ctx)) {
          if (!text.includes(HOOK)) continue;
          const vue = file.endsWith(".vue");
          const scope = vue
            ? analyzeVueScriptBlocks((await parseSfcFile(file, text)).descriptor, text)
            : analyzeScript(text, scopeDialect(file));
          if (!scope) continue;
          const { found, calledByHand } = readHooks(scope);
          // Code that calls the hook itself, such as a test or a host replaying plugins, may pass a
          // partial config, so the guard can be live.
          if (calledByHand) return;
          if (!vue && found.length) guards.set(file, { text, found });
        }
        for (const [file, { text, found }] of guards) reportGuards(ctx, file, text, found);
      },
    };
  },
});

function reportGuards(ctx: RuleContext, file: string, text: string, found: readonly Guard[]) {
  for (const { name, start, end } of found)
    ctx.report(
      diagnostics.VITE0035({
        why: `Vite passes configResolved a fully resolved config, and config.${name} is always set there, so this fallback never applies.`,
        fix: `Read config.${name} directly and remove the fallback.`,
      }),
      {
        ruleId: RULE_ID,
        severity: ctx.severity,
        category: "plugins",
        file,
        range: ctx.helpers.rangeFromOffsets(file, text, start, end),
      },
    );
}

function readHooks(scope: ScriptScope): { found: Guard[]; calledByHand: boolean } {
  const found: Guard[] = [];
  const definitionKeys = new Set<Node>();
  const hooks: Array<{ hook: Node; plugin: Node }> = [];
  const mentions: Node[] = [];
  walkScriptLocal(scope.ast, (node) => {
    if (node.type === "ObjectExpression") {
      const isPlugin = node.properties.some(
        (property) =>
          property.type === "Property" &&
          propertyKeyOrIndex(property.key, property.computed, TYPE_AND_PARENS) === "name",
      );
      for (const property of node.properties) {
        if (
          property.type !== "Property" ||
          property.computed ||
          propertyKeyOrIndex(property.key, false, TYPE_AND_PARENS) !== HOOK
        )
          continue;
        definitionKeys.add(property.key);
        if (isPlugin) hooks.push({ hook: property.value, plugin: node });
      }
    } else if (
      (node.type === "Identifier" && node.name === HOOK) ||
      (node.type === "Literal" && node.value === HOOK)
    )
      mentions.push(node);
  });
  for (const { hook } of hooks) {
    const fn = hookFunction(hook);
    if (fn) found.push(...guardsIn(scope, fn));
  }
  return { found, calledByHand: mentions.some((node) => !definitionKeys.has(node)) };
}

function hookFunction(value: Node): Node | undefined {
  if (isFunction(value)) return value;
  if (value.type !== "ObjectExpression") return;
  for (const property of value.properties) {
    if (
      property.type === "Property" &&
      !property.computed &&
      propertyKeyOrIndex(property.key, false, TYPE_AND_PARENS) === "handler" &&
      isFunction(property.value)
    )
      return property.value;
  }
}

function guardsIn(scope: ScriptScope, fn: Node): Guard[] {
  if (!isFunction(fn)) return [];
  const param = fn.params.at(0);
  if (param?.type !== "Identifier") return [];
  const variable = scope.scopeManager
    .getDeclaredVariables(fn as never)
    .find((candidate) => candidate.name === param.name);
  if (!variable || variable.references.some((reference) => reference.isWrite())) return [];
  const memberObjects = new Set<unknown>();
  const readsConfig = (node: Node) =>
    node.type === "Identifier" && scope.references.get(node)?.resolved === variable;
  const writeUses = new Set<Node>();
  const found: Guard[] = [];
  const field = (node: Node): string | undefined => {
    const member = unwrapExpression(node, TYPE_AND_PARENS);
    if (member.type !== "MemberExpression" || member.optional || member.computed) return;
    const object = unwrapExpression(member.object, TYPE_AND_PARENS);
    if (!readsConfig(object)) return;
    const name = propertyKeyOrIndex(member.property, false, TYPE_AND_PARENS);
    return name !== undefined && ALWAYS_RESOLVED.has(name) ? name : undefined;
  };
  walkScriptLocal(fn.body, (node) => {
    if (node.type === "MemberExpression") {
      const object = unwrapExpression(node.object, TYPE_AND_PARENS);
      if (readsConfig(object)) memberObjects.add(object);
    }
    const target =
      node.type === "AssignmentExpression" ||
      node.type === "ForInStatement" ||
      node.type === "ForOfStatement"
        ? node.left
        : node.type === "UpdateExpression" ||
            (node.type === "UnaryExpression" && node.operator === "delete")
          ? node.argument
          : undefined;
    walkScriptLocal(target, (part) => {
      if (readsConfig(part)) writeUses.add(part);
    });
    if (node.type === "LogicalExpression" && node.operator === "??") {
      const name = field(node.left);
      if (name) found.push({ name, start: node.start, end: node.end });
    } else if (node.type === "MemberExpression" && node.optional) {
      const name = field(node.object);
      if (name) found.push({ name, start: node.object.start, end: node.property.end });
    }
  });
  return writeUses.size ||
    variable.references.some((reference) => !memberObjects.has(reference.identifier))
    ? []
    : found;
}
