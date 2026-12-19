import type { SFCDescriptor } from "@vue/compiler-sfc";
import { coercedPropertyKey, memberName, scopeNode, type NodeOf } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import { perFile } from "../../../../core/internal/script-scope.js";
import { lineColumnAt } from "../../../../core/internal/line-index.js";
import { unwrapTs, valueParent, type IndexedScript, type ScopeAstNode } from "./vue-api.js";

export type ObjectNode = ScopeAstNode<NodeOf<"ObjectExpression">>;
export type CallNode = ScopeAstNode<NodeOf<"CallExpression">>;

const VUE_PACKAGES: ReadonlySet<string> = new Set([
  "vue",
  "@vue/composition-api",
  "@nuxtjs/composition-api",
]);
const COMPONENT_MARK = /@vue\/component/;

function setupBlockRange(ctx: RuleContext) {
  // Boundary: the SFC handle types its descriptor `unknown`; it is the compiler-sfc descriptor.
  const block = (ctx.file.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
  return block && { start: block.loc.start.offset, end: block.loc.end.offset };
}

/** The first property of `object` whose static name is `name`. */
export function findProperty(object: NodeOf<"ObjectExpression">, name: string) {
  for (const property of object.properties)
    if (
      property.type === "Property" &&
      coercedPropertyKey(property.key, property.computed) === name
    )
      return property;
  return undefined;
}

/**
 * The object literals Vue reads as component options: `export default {}`, the last argument of
 * `defineComponent()`, `Vue.component()` and the like, `new Vue({})`, and an object that follows
 * an `@vue/component` comment line.
 */
export function vueObjects(ctx: RuleContext, script: IndexedScript): ObjectNode[] {
  return perFile(ctx, "vue-component-objects", () => {
    const markedLines = componentMarkLines(ctx);
    return script
      .nodes("ObjectExpression")
      .filter(
        (node) =>
          isVueObject(ctx, script, node) ||
          markedLines.has(lineColumnAt(ctx.file.text, node.start).line - 1),
      );
  });
}

function componentMarkLines(ctx: RuleContext): Set<number> {
  const lines = new Set<number>();
  if (!ctx.file.text.includes("@vue/component")) return lines;
  for (const comment of ctx.file.sfc?.getScriptAst("merged")?.comments ?? [])
    if (COMPONENT_MARK.test(comment.value))
      lines.add(lineColumnAt(ctx.file.text, comment.end).line);
  return lines;
}

function isVueObject(ctx: RuleContext, script: IndexedScript, node: ObjectNode): boolean {
  const [parent] = valueParent(script, node);
  if (parent?.type === "ExportDefaultDeclaration") {
    const block = setupBlockRange(ctx);
    return !block || parent.start < block.start || block.end < parent.end;
  }
  if (parent?.type === "CallExpression")
    return (
      unwrapTs(parent.arguments.at(-1)) === node && isComponentDefinition(script, parent.callee)
    );
  if (parent?.type === "NewExpression") {
    const { callee } = parent;
    return (
      callee.type === "Identifier" &&
      callee.name === "Vue" &&
      unwrapTs(parent.arguments[0]) === node
    );
  }
  return false;
}

function isComponentDefinition(
  script: IndexedScript,
  callee: NodeOf<"CallExpression">["callee"],
): boolean {
  if (callee.type === "MemberExpression") {
    const object = unwrapTs(callee.object);
    if (object.type !== "Identifier") return false;
    const name = memberName(callee);
    return name === "component" || name === "mixin" || (object.name === "Vue" && name === "extend");
  }
  if (callee.type !== "Identifier") return false;
  if (callee.name === "defineNuxtComponent") return true;
  return (
    (callee.name === "component" ||
      callee.name === "createApp" ||
      callee.name === "defineComponent") &&
    isGlobalOrImportedFromVue(script, callee)
  );
}

function isGlobalOrImportedFromVue(script: IndexedScript, callee: NodeOf<"Identifier">): boolean {
  const variable = script.references.get(callee)?.resolved;
  if (variable?.defs.length !== 1) return true;
  const [def] = variable.defs;
  switch (def.type) {
    case "ImportBinding": {
      const specifier = scopeNode(def.node);
      const declaration = scopeNode(def.parent);
      if (specifier.type !== "ImportSpecifier" || declaration.type !== "ImportDeclaration")
        return true;
      const source = declaration.source.value;
      return (
        VUE_PACKAGES.has(source) ||
        (source === "#imports" &&
          specifier.imported.type === "Identifier" &&
          specifier.imported.name === callee.name)
      );
    }
    case "Variable": {
      const declarator = scopeNode(def.node);
      const init = declarator.type === "VariableDeclarator" ? declarator.init : undefined;
      if (
        declarator.type !== "VariableDeclarator" ||
        declarator.id.type !== "ObjectPattern" ||
        init?.type !== "CallExpression" ||
        init.callee.type !== "Identifier" ||
        init.callee.name !== "require"
      )
        return true;
      const source = init.arguments.at(0);
      return (
        source?.type === "Literal" &&
        typeof source.value === "string" &&
        VUE_PACKAGES.has(source.value)
      );
    }
    case "CatchClause":
    case "ClassName":
    case "FunctionName":
      return false;
    default:
      return true;
  }
}

/** `withDefaults(call, defaults)` when `call` is the first argument of a `withDefaults` call. */
export function withDefaultsOf(script: IndexedScript, call: CallNode): CallNode | undefined {
  const parent = script.parent(call);
  return parent?.type === "CallExpression" &&
    parent.arguments[0] === call &&
    parent.callee.type === "Identifier" &&
    parent.callee.name === "withDefaults"
    ? parent
    : undefined;
}

/**
 * The `name(...)` macro calls Vue compiles in `<script setup>`: a top-level statement that is the
 * call, or declares a variable initialized with it. `defineProps` may be wrapped in `withDefaults`.
 */
export function setupMacroCalls(ctx: RuleContext, script: IndexedScript, name: string): CallNode[] {
  const block = setupBlockRange(ctx);
  if (!block) return [];
  return script.nodes("CallExpression").filter((call) => {
    if (call.callee.type !== "Identifier" || call.callee.name !== name) return false;
    if (call.start < block.start || block.end < call.end) return false;
    const outer = name === "defineProps" ? (withDefaultsOf(script, call) ?? call) : call;
    const holder = script.parent(outer);
    const statement =
      holder?.type === "VariableDeclarator" && holder.init === outer
        ? script.parent(holder)
        : holder;
    if (statement?.type !== "ExpressionStatement" && statement?.type !== "VariableDeclaration")
      return false;
    const container = script.parent(statement);
    if (container?.type === "Program") return true;
    // With both a `<script>` and a `<script setup>`, the setup body is one function spanning its block.
    const wrapper = container?.type === "BlockStatement" ? script.parent(container) : undefined;
    return (
      wrapper?.type === "FunctionExpression" &&
      wrapper.start === block.start &&
      wrapper.end === block.end
    );
  });
}
