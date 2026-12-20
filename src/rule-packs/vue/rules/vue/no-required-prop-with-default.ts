import { coercedPropertyKey, scopeNode, type Node, type NodeOf } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import { diagnostics } from "../../diagnostics.js";
import {
  findProperty,
  setupMacroCalls,
  vueObjects,
  withDefaultsOf,
  type CallNode,
} from "./component-objects.js";
import { createRule } from "./shared.js";
import { objectProperty } from "./ssr-values/bindings.js";
import { indexedScript, unwrapTs, type IndexedScript } from "./vue-api.js";

const RULE_ID = "vue/props/no-required-prop-with-default";

type TypeMembers = NodeOf<"TSTypeLiteral">["members"];

export const noRequiredPropWithDefault = createRule({
  meta: {
    id: RULE_ID,
    title: "Do not give required props a default",
    category: "props",
    severity: "warn",
    confidence: "proven",
    docsUrl: "https://vuejs.org/guide/components/props.html#prop-validation",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    return {
      Program() {
        const script = indexedScript(ctx);
        if (!script) return;
        for (const object of vueObjects(ctx, script)) {
          const props = findProperty(object, "props")?.value;
          if (props?.type !== "ObjectExpression") continue;
          for (const prop of props.properties) checkObjectProp(ctx, prop, undefined);
        }
        for (const call of setupMacroCalls(ctx, script, "defineProps"))
          checkDefineProps(ctx, script, call);
      },
    };
  },
});

function checkDefineProps(ctx: RuleContext, script: IndexedScript, call: CallNode) {
  const defaults = defaultNames(script, call);
  const runtime = call.arguments.at(0);
  if (runtime) {
    const props = objectOrArray(script, runtime, new Set());
    if (props?.type === "ObjectExpression")
      for (const prop of props.properties) checkObjectProp(ctx, prop, defaults);
    return;
  }
  const type = call.typeArguments?.params[0];
  if (!type) return;
  for (const members of typeMembers(script, type, new Set()))
    for (const member of members) checkTypeMember(ctx, member, defaults);
}

function checkObjectProp(ctx: RuleContext, prop: Node, defaults: ReadonlySet<string> | undefined) {
  if (prop.type !== "Property") return;
  const name = coercedPropertyKey(prop.key, prop.computed);
  const value = unwrapTs(prop.value);
  if (!name || value.type !== "ObjectExpression") return;
  if (!findProperty(value, "default") && !defaults?.has(name)) return;
  const required = objectProperty(value, "required");
  if (required?.type === "Literal" && required.value) report(ctx, prop);
}

function checkTypeMember(ctx: RuleContext, member: Node, defaults: ReadonlySet<string>) {
  if (member.type !== "TSPropertySignature" && member.type !== "TSMethodSignature") return;
  const { key } = member;
  if (key.type !== "Identifier" && key.type !== "Literal") return;
  const name = key.type === "Identifier" ? key.name : String(key.value);
  if (
    !defaults.has(name) ||
    member.optional ||
    member.computed ||
    (member.type === "TSMethodSignature" && member.kind !== "method")
  )
    return;
  report(ctx, member);
}

function report(ctx: RuleContext, node: Node) {
  ctx.report(
    diagnostics.VUE0031({
      why: 'A prop that is required and also has a default contradicts itself. Parents that omit it get a type error with type-based props and Vue\'s "Missing required prop" warning in development, yet the default still fills the value at runtime, so the declared contract and the actual behavior disagree.',
      fix: "Make the prop optional (`title?: string`, or `required: false`) when the default is the intended fallback, or remove the default when every parent must pass the prop.",
    }),
    { ruleId: RULE_ID, file: ctx.file.path, range: ctx.range(node), fix: null },
  );
}

/** Props with a default: `withDefaults` entries and destructured props written `{ a = 1 }`. */
function defaultNames(script: IndexedScript, call: CallNode): Set<string> {
  const names = new Set<string>();
  const withDefaults = withDefaultsOf(script, call);
  const defaults = withDefaults?.arguments.at(1);
  if (defaults) collectKeys(script, defaults, names, new Set());
  const target = withDefaults ?? call;
  const declarator = script.parent(target);
  if (
    declarator?.type === "VariableDeclarator" &&
    declarator.init === target &&
    declarator.id.type === "ObjectPattern"
  ) {
    for (const prop of declarator.id.properties) {
      if (prop.type !== "Property" || prop.value.type !== "AssignmentPattern") continue;
      const name = coercedPropertyKey(prop.key, prop.computed);
      if (name !== undefined) names.add(name);
    }
  }
  return names;
}

function collectKeys(script: IndexedScript, node: Node, names: Set<string>, visited: Set<Node>) {
  const object = objectOrArray(script, node, new Set());
  if (object?.type !== "ObjectExpression" || visited.has(object)) return;
  visited.add(object);
  for (const property of object.properties) {
    if (property.type === "SpreadElement") collectKeys(script, property.argument, names, visited);
    else {
      const name = coercedPropertyKey(property.key, property.computed);
      if (name !== undefined) names.add(name);
    }
  }
}

/** The object or array literal `node` is, or that the `const` it names holds. */
function objectOrArray(
  script: IndexedScript,
  node: Node,
  seen: Set<Node>,
): NodeOf<"ObjectExpression" | "ArrayExpression"> | undefined {
  if (node.type === "ObjectExpression" || node.type === "ArrayExpression") return node;
  if (node.type !== "Identifier" || seen.has(node)) return undefined;
  seen.add(node);
  const variable = script.references.get(node)?.resolved;
  if (variable?.defs.length !== 1) return undefined;
  const [def] = variable.defs;
  if (def.type !== "Variable") return undefined;
  const declarator = scopeNode(def.node);
  const declaration = scopeNode(def.parent);
  return declarator.type === "VariableDeclarator" &&
    declaration.type === "VariableDeclaration" &&
    declaration.kind === "const" &&
    declarator.id.type === "Identifier" &&
    declarator.init
    ? objectOrArray(script, declarator.init, seen)
    : undefined;
}

/** The members of the object types `node` spells, through unions, intersections and local aliases. */
function typeMembers(script: IndexedScript, node: Node, aliases: Set<Node>): TypeMembers[] {
  switch (node.type) {
    case "TSUnionType":
    case "TSIntersectionType":
      return node.types.flatMap((type) => typeMembers(script, type, aliases));
    case "TSTypeLiteral":
      return [node.members];
    case "TSTypeReference": {
      if (node.typeName.type !== "Identifier") return [];
      const variable = script.references.get(node.typeName)?.resolved;
      if (variable?.defs.length !== 1) return [];
      const declaration = scopeNode(variable.defs[0].node);
      if (declaration.type === "TSInterfaceDeclaration") return [declaration.body.body];
      if (declaration.type !== "TSTypeAliasDeclaration" || aliases.has(declaration)) return [];
      aliases.add(declaration);
      return typeMembers(script, declaration.typeAnnotation, aliases);
    }
    default:
      return [];
  }
}
