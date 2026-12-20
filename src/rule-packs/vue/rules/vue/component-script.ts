import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { RuleContext } from "../../../../core/index.js";
import { scopeNode, type FunctionNode, type Node, type NodeOf } from "../../../../core/ast.js";
import { lineColumnAt } from "../../../../core/internal/line-index.js";
import { perFile } from "../../../../core/internal/script-scope.js";
import { findVariable, staticName } from "./composition-tracking.js";
import type { IndexedScript } from "./vue-api.js";

type ObjectNode = NodeOf<"ObjectExpression">;
export type FunctionValue = NodeOf<"FunctionExpression" | "ArrowFunctionExpression">;

const VUE_LIKE_PACKAGES = new Set(["vue", "@vue/composition-api", "@nuxtjs/composition-api"]);

/**
 * The code in an SFC that eslint-plugin-vue's component rules look at: the `<script setup>`
 * block, or else the objects that define a component (`export default {}`, `defineComponent({})`).
 */
export interface ComponentScript {
  /** The `<script setup>` block's range, which replaces the Vue objects when it exists. */
  setup: readonly [number, number] | undefined;
  /** The `setup` methods of the Vue objects. */
  setups: readonly FunctionValue[];
  /** The innermost Vue object that holds `node`. */
  objectOf(node: Node): ObjectNode | undefined;
  /** Whether `node` is in the code the component rules look at. */
  inRegion(node: Node): boolean;
  /** The function that directly holds `node`, when it is in the code the component rules look at. */
  ownerOf(node: Node): FunctionNode | undefined;
  /** The bodies of the getters in `object`'s Options API `computed` property. */
  getterBodies(object: ObjectNode): readonly Node[];
}

export function componentScript(ctx: RuleContext, script: IndexedScript): ComponentScript {
  return perFile(ctx, "vue-component-script", () => buildComponentScript(ctx, script));
}

function buildComponentScript(ctx: RuleContext, script: IndexedScript): ComponentScript {
  // The Rule API leaves the descriptor `unknown`; for a Vue SFC it is the parsed SFCDescriptor.
  const block = (ctx.file.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
  const setup = block ? ([block.loc.start.offset, block.loc.end.offset] as const) : undefined;
  const within = (range: readonly [number, number], node: Node) =>
    range[0] <= node.start && node.end <= range[1];

  let markLines: Set<number> | undefined;
  const isMarked = (object: ObjectNode) => {
    markLines ??= new Set(
      (ctx.file.scriptAst?.comments ?? [])
        .filter((comment) => /@vue\/component/.test(comment.value))
        .map((comment) => lineColumnAt(ctx.file.text, comment.end).line),
    );
    return markLines.has(lineColumnAt(ctx.file.text, object.start).line - 1);
  };

  const isGlobalOrImportedFromVue = (callee: NodeOf<"Identifier">) => {
    const variable = findVariable(script, callee);
    const defs = variable?.defs ?? [];
    if (defs.length !== 1) return true;
    const def = defs[0];
    const node = scopeNode(def.node);
    if (def.type === "ImportBinding") {
      const declaration = scopeNode(def.parent);
      if (
        node.type === "ImportSpecifier" &&
        node.imported.type === "Identifier" &&
        declaration.type === "ImportDeclaration"
      ) {
        const source = declaration.source.value;
        return (
          VUE_LIKE_PACKAGES.has(source) ||
          (source === "#imports" && node.imported.name === callee.name)
        );
      }
      return true;
    }
    if (def.type === "Variable" && node.type === "VariableDeclarator") {
      const init = node.init;
      if (
        node.id.type === "ObjectPattern" &&
        init?.type === "CallExpression" &&
        init.callee.type === "Identifier" &&
        init.callee.name === "require"
      ) {
        const source = init.arguments.at(0);
        return source?.type === "Literal" && VUE_LIKE_PACKAGES.has(String(source.value));
      }
    }
    return !["CatchClause", "ClassName", "FunctionName", "TDZ"].includes(def.type);
  };

  const definesComponent = (call: NodeOf<"CallExpression">): boolean => {
    const callee = call.callee;
    if (callee.type === "MemberExpression") {
      const object = skipTsAs(callee.object);
      if (object.type !== "Identifier") return false;
      const name = staticName(callee);
      if (!name || skipTsAs(call.arguments.at(-1))?.type !== "ObjectExpression") return false;
      return object.name === "Vue"
        ? name === "component" || name === "mixin" || name === "extend"
        : name === "component" || name === "mixin";
    }
    if (callee.type !== "Identifier") return false;
    if (skipTsAs(call.arguments.at(-1))?.type !== "ObjectExpression") return false;
    if (callee.name === "defineNuxtComponent") return true;
    return (
      (callee.name === "component" ||
        callee.name === "createApp" ||
        callee.name === "defineComponent") &&
      isGlobalOrImportedFromVue(callee)
    );
  };

  const isVueObject = (object: ObjectNode): boolean => {
    let parent = script.parent(object);
    while (parent?.type === "TSAsExpression") parent = script.parent(parent);
    switch (parent?.type) {
      case "ExportDefaultDeclaration":
        if (parent.declaration === object)
          return !(setup && setup[0] <= parent.start && parent.end <= setup[1]);
        break;
      case "CallExpression":
        if (definesComponent(parent) && skipTsAs(parent.arguments.at(-1)) === object) return true;
        break;
      case "NewExpression":
        if (
          parent.callee.type === "Identifier" &&
          parent.callee.name === "Vue" &&
          skipTsAs(parent.arguments[0]) === object
        )
          return true;
        break;
    }
    return isMarked(object);
  };

  const objects = script.nodes("ObjectExpression").filter(isVueObject);
  const objectOf = (node: Node) =>
    objects.findLast(
      (object) => object !== node && object.start <= node.start && node.end <= object.end,
    );
  const inRegion = (node: Node) => (setup ? within(setup, node) : objectOf(node) !== undefined);

  const setups: FunctionValue[] = [];
  for (const object of objects)
    for (const property of object.properties)
      if (
        property.type === "Property" &&
        staticName(property) === "setup" &&
        isFunctionValue(property.value)
      )
        setups.push(property.value);

  const getters = new Map<ObjectNode, Node[]>();
  return {
    setup,
    setups,
    objectOf,
    inRegion,
    ownerOf(node) {
      const owner = script.owner(node);
      return owner && inRegion(owner) ? owner : undefined;
    },
    getterBodies(object) {
      let bodies = getters.get(object);
      if (!bodies) getters.set(object, (bodies = computedGetterBodies(object)));
      return bodies;
    },
  };
}

function skipTsAs<T extends Node | null | undefined>(node: T): T | Node {
  return node?.type === "TSAsExpression" ? skipTsAs(node.expression) : node;
}

function isFunctionValue(node: Node): node is FunctionValue {
  return node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
}

/** The `name` property of `object` whose value `accepts`. */
function findProperty(
  object: ObjectNode,
  name: string,
  accepts: (value: Node) => boolean = () => true,
): NodeOf<"Property"> | undefined {
  for (const property of object.properties)
    if (property.type === "Property" && staticName(property) === name && accepts(property.value))
      return property;
  return undefined;
}

function computedGetterBodies(object: ObjectNode): Node[] {
  const computed = findProperty(object, "computed", (value) => value.type === "ObjectExpression");
  if (computed?.value.type !== "ObjectExpression") return [];
  const bodies: Node[] = [];
  for (const property of computed.value.properties) {
    if (property.type !== "Property") continue;
    const value = skipTsAs(property.value);
    const getter =
      value.type === "ObjectExpression"
        ? findProperty(value, "get", (item) => item.type === "FunctionExpression")?.value
        : value;
    if (getter?.type === "FunctionExpression" && getter.body) bodies.push(getter.body);
  }
  return bodies;
}

/** Whether `node` is `this`, or a `const` that holds it. */
export function isThis(script: IndexedScript, node: Node): boolean {
  if (node.type === "ThisExpression") return true;
  if (node.type !== "Identifier") return false;
  const parent = script.parent(node);
  if (
    (parent?.type === "MemberExpression" && parent.property === node) ||
    (parent?.type === "Property" && parent.key === node && !parent.computed)
  )
    return false;
  const defs = findVariable(script, node)?.defs;
  if (defs?.length !== 1 || defs[0].type !== "Variable") return false;
  const declaration = scopeNode(defs[0].parent);
  const declarator = scopeNode(defs[0].node);
  return (
    declaration.type === "VariableDeclaration" &&
    declaration.kind === "const" &&
    declarator.type === "VariableDeclarator" &&
    declarator.id.type === "Identifier" &&
    declarator.init?.type === "ThisExpression"
  );
}
