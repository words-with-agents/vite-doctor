import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { Comment } from "oxc-parser";
import {
  memberName,
  scopeNode,
  unwrapExpression,
  type FunctionNode,
  type Node,
  type NodeOf,
  type WrapperSet,
} from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import { lineColumnAt } from "../../../../core/internal/line-index.js";
import { perFile } from "../../../../core/internal/script-scope.js";
import {
  findVariable,
  resolvedVariable,
  staticName,
  TS_WRAPPERS,
  unwrapTs,
  type IndexedScript,
  type ScopeAstNode,
  type VariableResolver,
} from "./vue-api.js";

export type ObjectNode = ScopeAstNode<NodeOf<"ObjectExpression">>;
export type CallNode = ScopeAstNode<NodeOf<"CallExpression">>;
export type FunctionValue = NodeOf<"FunctionExpression" | "ArrowFunctionExpression">;
export type VueObjectKind = "export" | "definition" | "instance" | "mark";
type Range = readonly [number, number];

/** An object that defines a component, as eslint-plugin-vue's `getVueObjectType` finds it. */
interface VueObject {
  node: ObjectNode;
  kind: VueObjectKind;
}

export interface VueObjects {
  /** The `<script setup>` block's range, where `export default` is not a component. */
  setup: Range | undefined;
  /** In source order, so an outer object precedes the ones inside it. */
  objects: readonly VueObject[];
  /** The innermost Vue object that holds `node`. */
  innermost: (node: Node) => VueObject | undefined;
}

/**
 * The code in an SFC that eslint-plugin-vue's component rules look at: the `<script setup>`
 * block, or else the objects that define a component (`export default {}`, `defineComponent({})`).
 */
export interface ComponentScript {
  /** The `<script setup>` block's range, which replaces the Vue objects when it exists. */
  setup: Range | undefined;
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

/** A `defineProps()`, `defineModel()` or `defineOptions()` call that `<script setup>` compiles. */
export interface SetupMacro {
  call: CallNode;
  /** The call, or the `withDefaults()` call around it. */
  outer: CallNode;
  /** The declarator that stores the macro's result. */
  declarator: NodeOf<"VariableDeclarator"> | undefined;
}

interface VueObjectPolicy {
  wrappers: WrapperSet;
  exportTarget(declaration: Node): Node;
  memberProperty(member: NodeOf<"MemberExpression">): string | undefined;
  markComments(ctx: RuleContext): readonly Comment[];
  resolveCallee: VariableResolver;
  importBindingFromVue(specifier: Node, declaration: Node, calleeName: string): boolean;
  rejectedDefs: ReadonlySet<string>;
  /** Whether `export default` inside `<script setup>` stops or falls through to `@vue/component`. */
  exportInSetup: "stop" | "fallthrough";
}

const VUE_PACKAGES: ReadonlySet<string> = new Set([
  "vue",
  "@vue/composition-api",
  "@nuxtjs/composition-api",
]);
const COMPONENT_MARK = /@vue\/component/;
const TS_AS: WrapperSet = new Set(["TSAsExpression"]);

const VUE_OBJECTS_POLICY: VueObjectPolicy = {
  wrappers: TS_WRAPPERS,
  exportTarget: unwrapTs,
  memberProperty: memberName,
  markComments: (ctx) =>
    ctx.file.text.includes("@vue/component")
      ? (ctx.file.sfc?.getScriptAst("merged")?.comments ?? [])
      : [],
  resolveCallee: resolvedVariable,
  importBindingFromVue(specifier, declaration, calleeName) {
    if (specifier.type !== "ImportSpecifier" || declaration.type !== "ImportDeclaration")
      return true;
    const source = declaration.source.value;
    return (
      VUE_PACKAGES.has(source) ||
      (source === "#imports" &&
        specifier.imported.type === "Identifier" &&
        specifier.imported.name === calleeName)
    );
  },
  rejectedDefs: new Set(["CatchClause", "ClassName", "FunctionName"]),
  exportInSetup: "fallthrough",
};

const ESLINT_VUE_POLICY: VueObjectPolicy = {
  wrappers: TS_AS,
  exportTarget: (declaration) => unwrapExpression(declaration, TS_AS),
  memberProperty: staticName,
  markComments: (ctx) => ctx.file.scriptAst?.comments ?? [],
  resolveCallee: findVariable,
  importBindingFromVue(specifier, declaration, calleeName) {
    if (
      specifier.type === "ImportSpecifier" &&
      specifier.imported.type === "Identifier" &&
      declaration.type === "ImportDeclaration"
    ) {
      const source = declaration.source.value;
      return (
        VUE_PACKAGES.has(source) ||
        (source === "#imports" && specifier.imported.name === calleeName)
      );
    }
    return true;
  },
  rejectedDefs: new Set(["CatchClause", "ClassName", "FunctionName", "TDZ"]),
  exportInSetup: "stop",
};

const COMPONENT_SCRIPT_POLICY: VueObjectPolicy = {
  ...ESLINT_VUE_POLICY,
  exportTarget: (declaration) => declaration,
};

function setupBlockRange(ctx: RuleContext): Range | undefined {
  // Boundary: the SFC handle types its descriptor `unknown`; it is the compiler-sfc descriptor.
  const block = (ctx.file.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
  return block ? [block.loc.start.offset, block.loc.end.offset] : undefined;
}

/** The first property of `object` whose static name is `name` and whose value `accepts`. */
export function findProperty(
  object: NodeOf<"ObjectExpression">,
  name: string,
  accepts?: (value: Node) => boolean,
): NodeOf<"Property"> | undefined {
  for (const property of object.properties)
    if (
      property.type === "Property" &&
      staticName(property) === name &&
      (!accepts || accepts(property.value))
    )
      return property;
  return undefined;
}

/**
 * The object literals Vue reads as component options: `export default {}`, the last argument of
 * `defineComponent()`, `Vue.component()` and the like, `new Vue({})`, and an object that follows
 * an `@vue/component` comment line. Looks through all TypeScript wrappers (`TS_WRAPPERS`) and
 * resolves `defineComponent`-like callees as value references.
 */
export function vueObjects(ctx: RuleContext, script: IndexedScript): ObjectNode[] {
  return perFile(ctx, "vue-component-objects", () =>
    discoverVueObjects(ctx, script, VUE_OBJECTS_POLICY).objects.map((entry) => entry.node),
  );
}

/**
 * Component objects as eslint-plugin-vue's `getVueObjectType` finds them: unwraps only
 * `TSAsExpression` and resolves `defineComponent`-like callees through lexical scope lookup.
 */
export function componentObjects(ctx: RuleContext, script: IndexedScript): VueObjects {
  return perFile(ctx, "vue-prop-objects", () => discoverVueObjects(ctx, script, ESLINT_VUE_POLICY));
}

export function componentScript(ctx: RuleContext, script: IndexedScript): ComponentScript {
  return perFile(ctx, "vue-component-script", () => {
    const { setup, objects } = discoverVueObjects(ctx, script, COMPONENT_SCRIPT_POLICY);
    const nodes = objects.map((entry) => entry.node);
    const objectOf = (node: Node) =>
      nodes.findLast(
        (object) => object !== node && object.start <= node.start && node.end <= object.end,
      );
    const inRegion = (node: Node) =>
      setup ? setup[0] <= node.start && node.end <= setup[1] : objectOf(node) !== undefined;
    const setups: FunctionValue[] = [];
    for (const object of nodes)
      for (const property of object.properties)
        if (
          property.type === "Property" &&
          staticName(property) === "setup" &&
          (property.value.type === "FunctionExpression" ||
            property.value.type === "ArrowFunctionExpression")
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
  });
}

function isRequireFromVue(node: Node): boolean {
  if (node.type !== "VariableDeclarator") return true;
  const { init } = node;
  if (
    node.id.type !== "ObjectPattern" ||
    init?.type !== "CallExpression" ||
    init.callee.type !== "Identifier" ||
    init.callee.name !== "require"
  )
    return true;
  const source = init.arguments.at(0);
  return (
    source?.type === "Literal" && typeof source.value === "string" && VUE_PACKAGES.has(source.value)
  );
}

function discoverVueObjects(
  ctx: RuleContext,
  script: IndexedScript,
  policy: VueObjectPolicy,
): VueObjects {
  const setup = setupBlockRange(ctx);
  const wrapperTypes: ReadonlySet<string> = policy.wrappers;

  let markLines: Set<number> | undefined;
  const isMarked = (object: ObjectNode): boolean => {
    if (!markLines) {
      markLines = new Set();
      for (const comment of policy.markComments(ctx))
        if (COMPONENT_MARK.test(comment.value))
          markLines.add(lineColumnAt(ctx.file.text, comment.end).line);
    }
    return markLines.has(lineColumnAt(ctx.file.text, object.start).line - 1);
  };

  const isGlobalOrImportedFromVue = (callee: NodeOf<"Identifier">): boolean => {
    const defs = policy.resolveCallee(script, callee)?.defs ?? [];
    if (defs.length !== 1) return true;
    const [def] = defs;
    switch (def.type) {
      case "ImportBinding":
        return policy.importBindingFromVue(scopeNode(def.node), scopeNode(def.parent), callee.name);
      case "Variable":
        return isRequireFromVue(scopeNode(def.node));
      default:
        return !policy.rejectedDefs.has(def.type);
    }
  };

  const definesComponent = (callee: NodeOf<"CallExpression">["callee"]): boolean => {
    if (callee.type === "MemberExpression") {
      const target = unwrapExpression(callee.object, policy.wrappers);
      if (target.type !== "Identifier") return false;
      const name = policy.memberProperty(callee);
      return (
        name === "component" || name === "mixin" || (target.name === "Vue" && name === "extend")
      );
    }
    if (callee.type !== "Identifier") return false;
    if (callee.name === "defineNuxtComponent") return true;
    return (
      (callee.name === "component" ||
        callee.name === "createApp" ||
        callee.name === "defineComponent") &&
      isGlobalOrImportedFromVue(callee)
    );
  };

  const kindOf = (object: ObjectNode): VueObjectKind | undefined => {
    let parent = script.parent(object);
    while (parent && wrapperTypes.has(parent.type)) parent = script.parent(parent);
    switch (parent?.type) {
      case "ExportDefaultDeclaration":
        if (policy.exportTarget(parent.declaration) === object) {
          if (setup && setup[0] <= parent.start && parent.end <= setup[1]) {
            if (policy.exportInSetup === "stop") return undefined;
            break;
          }
          return "export";
        }
        break;
      case "CallExpression":
        if (
          unwrapExpression(parent.arguments.at(-1), policy.wrappers) === object &&
          definesComponent(parent.callee)
        )
          return "definition";
        break;
      case "NewExpression":
        if (
          parent.callee.type === "Identifier" &&
          parent.callee.name === "Vue" &&
          unwrapExpression(parent.arguments.at(0), policy.wrappers) === object
        )
          return "instance";
        break;
    }
    return isMarked(object) ? "mark" : undefined;
  };

  const objects: VueObject[] = [];
  for (const node of script.nodes("ObjectExpression")) {
    const kind = kindOf(node);
    if (kind) objects.push({ node, kind });
  }
  return {
    setup,
    objects,
    innermost: (node) =>
      objects.findLast(({ node: object }) => object.start <= node.start && node.end <= object.end),
  };
}

function computedGetterBodies(object: ObjectNode): Node[] {
  const computed = findProperty(object, "computed", (value) => value.type === "ObjectExpression");
  if (computed?.value.type !== "ObjectExpression") return [];
  const bodies: Node[] = [];
  for (const property of computed.value.properties) {
    if (property.type !== "Property") continue;
    const value = unwrapExpression(property.value, TS_AS);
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
export function setupMacros(
  ctx: RuleContext,
  script: IndexedScript,
  name: string,
  boundary: "call" | "statement" = "call",
): SetupMacro[] {
  const setup = setupBlockRange(ctx);
  if (!setup) return [];
  const found: SetupMacro[] = [];
  for (const call of script.nodes("CallExpression")) {
    if (call.callee.type !== "Identifier" || call.callee.name !== name) continue;
    if (call.start < setup[0] || setup[1] < call.end) continue;
    const outer = name === "defineProps" ? (withDefaultsOf(script, call) ?? call) : call;
    const holder = script.parent(outer);
    const declarator =
      holder?.type === "VariableDeclarator" && holder.init === outer ? holder : undefined;
    const statement = declarator ? script.parent(declarator) : holder;
    if (statement?.type !== "ExpressionStatement" && statement?.type !== "VariableDeclaration")
      continue;
    const container = script.parent(statement);
    if (boundary === "statement") {
      // A semicolon in the next script block can terminate a setup statement.
      if (container?.type !== "Program" || statement.start < setup[0] || setup[1] < statement.end)
        continue;
    } else if (container?.type !== "Program") {
      // With both a `<script>` and a `<script setup>`, the setup body is one function spanning its block.
      const wrapper = container?.type === "BlockStatement" ? script.parent(container) : undefined;
      if (
        wrapper?.type !== "FunctionExpression" ||
        wrapper.start !== setup[0] ||
        wrapper.end !== setup[1]
      )
        continue;
    }
    found.push({ call, outer, declarator });
  }
  return found;
}
