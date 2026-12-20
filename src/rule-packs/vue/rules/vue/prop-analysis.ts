import type { SFCDescriptor } from "@vue/compiler-sfc";
import type { RuleContext } from "../../../../core/index.js";
import {
  coercedPropertyKey,
  scopeNode,
  staticString,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import { lineColumnAt } from "../../../../core/internal/line-index.js";
import { perFile, type ScopeVariable } from "../../../../core/internal/script-scope.js";
import type { IndexedScript } from "./vue-api.js";

type ObjectNode = NodeOf<"ObjectExpression">;
type CallNode = NodeOf<"CallExpression">;
type Scope = IndexedScript["scopeManager"]["scopes"][number];
type Range = readonly [number, number];

const VUE_LIKE_PACKAGES = new Set(["vue", "@vue/composition-api", "@nuxtjs/composition-api"]);

/** The static name of an object property or member access, such as `a` for `{ a: 1 }` and `x["a"]`. */
export function staticName(node: Node): string | undefined {
  if (node.type === "Property") return coercedPropertyKey(node.key, node.computed);
  if (node.type === "MemberExpression") return coercedPropertyKey(node.property, node.computed);
  return undefined;
}

function contains(range: Range, offset: number): boolean {
  return range[0] <= offset && offset < range[1];
}

/** The scope that most tightly holds `offset`. */
function scopeAt(script: IndexedScript, offset: number): Scope | null {
  let scope: Scope | null = script.scopeManager.globalScope;
  for (
    let inner = scope?.childScopes.find((child) => contains(child.block.range, offset));
    inner;
    inner = scope.childScopes.find((child) => contains(child.block.range, offset))
  )
    scope = inner;
  return scope;
}

/** The variable called `name` as seen from `scope`. */
export function lookupVariable(scope: Scope | null, name: string): ScopeVariable | undefined {
  for (; scope; scope = scope.upper) {
    const variable = scope.set.get(name);
    if (variable) return variable;
  }
  return undefined;
}

/** The variable `identifier` refers to, found from the innermost scope that holds it. */
export function findVariable(
  script: IndexedScript,
  identifier: { name: string; start: number },
): ScopeVariable | undefined {
  return lookupVariable(scopeAt(script, identifier.start), identifier.name);
}

function skipTsAs<T extends Node | null | undefined>(node: T): T | Node {
  return node?.type === "TSAsExpression" ? skipTsAs(node.expression) : node;
}

export type VueObjectKind = "export" | "definition" | "instance" | "mark";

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

export function vueObjects(ctx: RuleContext, script: IndexedScript): VueObjects {
  return perFile(ctx, "vue-prop-objects", () => findVueObjects(ctx, script));
}

function findVueObjects(ctx: RuleContext, script: IndexedScript): VueObjects {
  // The Rule API leaves the descriptor `unknown`; for a Vue SFC it is the parsed SFCDescriptor.
  const block = (ctx.file.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
  const setup = block ? ([block.loc.start.offset, block.loc.end.offset] as const) : undefined;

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
    const defs = findVariable(script, callee)?.defs ?? [];
    if (defs.length !== 1) return true;
    const [def] = defs;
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

  const definesComponent = (call: CallNode): boolean => {
    const { callee } = call;
    if (skipTsAs(call.arguments.at(-1))?.type !== "ObjectExpression") return false;
    if (callee.type === "MemberExpression") {
      const object = skipTsAs(callee.object);
      const name = staticName(callee);
      if (object.type !== "Identifier" || !name) return false;
      return object.name === "Vue"
        ? name === "component" || name === "mixin" || name === "extend"
        : name === "component" || name === "mixin";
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
    while (parent?.type === "TSAsExpression") parent = script.parent(parent);
    switch (parent?.type) {
      case "ExportDefaultDeclaration":
        if (skipTsAs(parent.declaration) === object)
          return setup && setup[0] <= parent.start && parent.end <= setup[1] ? undefined : "export";
        break;
      case "CallExpression":
        if (definesComponent(parent) && skipTsAs(parent.arguments.at(-1)) === object)
          return "definition";
        break;
      case "NewExpression":
        if (
          parent.callee.type === "Identifier" &&
          parent.callee.name === "Vue" &&
          skipTsAs(parent.arguments[0]) === object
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

/** A `defineProps()` or `defineModel()` call that `<script setup>` compiles as a macro. */
export interface SetupMacro {
  call: CallNode;
  /** The call, or the `withDefaults()` call around it. */
  outer: CallNode;
  /** The declarator that stores the macro's result. */
  declarator: NodeOf<"VariableDeclarator"> | undefined;
}

function isNamedCall(node: Node | null | undefined, name: string): node is CallNode {
  return (
    node?.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === name
  );
}

/** The top-level macro calls in the `<script setup>` block, which are the only ones Vue compiles. */
export function setupMacros(
  script: IndexedScript,
  setup: Range | undefined,
  name: "defineProps" | "defineModel",
): SetupMacro[] {
  const found: SetupMacro[] = [];
  if (!setup) return found;
  for (const statement of script.ast.body) {
    if (statement.start < setup[0] || statement.end > setup[1]) continue;
    const candidates =
      statement.type === "VariableDeclaration"
        ? statement.declarations.map((declarator) => [declarator.init, declarator] as const)
        : statement.type === "ExpressionStatement"
          ? ([[statement.expression, undefined]] as const)
          : [];
    for (const [outer, declarator] of candidates) {
      if (outer?.type !== "CallExpression") continue;
      const wrapped = name === "defineProps" && isNamedCall(outer, "withDefaults");
      const call = wrapped ? outer.arguments[0] : outer;
      if (isNamedCall(call, name)) found.push({ call, outer, declarator });
    }
  }
  return found;
}

/** A prop a component declares, with the node that names it. */
export interface DeclaredProp {
  name: string;
  key: Node;
  /** A `never` type: the prop is declared so that nobody passes it. */
  never: boolean;
}

/** The props `defineProps()` declares, at runtime or by type. Props it cannot name are left out. */
export function macroProps(script: IndexedScript, call: CallNode): DeclaredProp[] {
  if (call.arguments.length > 0) {
    const declared = objectOrArray(script, call.arguments[0]);
    return declared ? runtimeProps(declared) : [];
  }
  const type = call.typeArguments?.params.at(0);
  return type ? typeProps(script, type) : [];
}

/** The props an Options API `props` option declares. */
export function optionProps(object: ObjectNode): DeclaredProp[] {
  return object.properties.flatMap((property) => {
    if (property.type !== "Property" || staticName(property) !== "props") return [];
    const { value } = property;
    return value.type === "ObjectExpression" || value.type === "ArrayExpression"
      ? runtimeProps(value)
      : [];
  });
}

function objectOrArray(
  script: IndexedScript,
  node: Node,
): ObjectNode | NodeOf<"ArrayExpression"> | undefined {
  if (node.type === "ObjectExpression" || node.type === "ArrayExpression") return node;
  if (node.type !== "Identifier") return undefined;
  const defs = findVariable(script, node)?.defs;
  if (defs?.length !== 1 || defs[0].type !== "Variable") return undefined;
  const declaration = scopeNode(defs[0].parent);
  const declarator = scopeNode(defs[0].node);
  if (
    declaration.type !== "VariableDeclaration" ||
    declaration.kind !== "const" ||
    declarator.type !== "VariableDeclarator" ||
    declarator.id.type !== "Identifier" ||
    !declarator.init
  )
    return undefined;
  return objectOrArray(script, declarator.init);
}

function runtimeProps(node: ObjectNode | NodeOf<"ArrayExpression">): DeclaredProp[] {
  const props: DeclaredProp[] = [];
  if (node.type === "ArrayExpression") {
    for (const element of node.elements) {
      if (element?.type !== "Literal" && element?.type !== "TemplateLiteral") continue;
      const name = staticString(element);
      if (name) props.push({ name, key: element, never: false });
    }
    return props;
  }
  for (const property of node.properties) {
    if (property.type !== "Property") continue;
    const name = staticName(property);
    if (name) props.push({ name, key: property.key, never: false });
  }
  return props;
}

function typeProps(script: IndexedScript, type: Node): DeclaredProp[] {
  const seen = new Set<Node>();
  const flatten = (node: Node): Node[] => {
    if (node.type === "TSUnionType" || node.type === "TSIntersectionType")
      return node.types.flatMap(flatten);
    if (node.type === "TSTypeReference" && node.typeName.type === "Identifier") {
      const defs = findVariable(script, node.typeName)?.defs;
      const target = defs?.length === 1 ? scopeNode(defs[0].node) : undefined;
      if (target?.type === "TSInterfaceDeclaration") return [target.body];
      if (target?.type === "TSTypeAliasDeclaration" && !seen.has(target)) {
        seen.add(target);
        return flatten(target.typeAnnotation);
      }
    }
    return [node];
  };
  const props: DeclaredProp[] = [];
  for (const node of flatten(type)) {
    const members =
      node.type === "TSInterfaceBody"
        ? node.body
        : node.type === "TSTypeLiteral"
          ? node.members
          : [];
    for (const member of members) {
      if (member.type !== "TSPropertySignature" && member.type !== "TSMethodSignature") continue;
      const { key } = member;
      const name =
        key.type === "Identifier"
          ? key.name
          : key.type === "Literal"
            ? String(key.value)
            : undefined;
      if (!name) continue;
      props.push({
        name,
        key,
        never:
          member.type === "TSPropertySignature" &&
          member.typeAnnotation?.typeAnnotation.type === "TSNeverKeyword",
      });
    }
  }
  return props;
}
