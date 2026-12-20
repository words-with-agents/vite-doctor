import { scopeNode, staticString, type Node, type NodeOf } from "../../../../core/ast.js";
import { findVariable, staticName, type IndexedScript, type VariableResolver } from "./vue-api.js";

type ObjectNode = NodeOf<"ObjectExpression">;
type CallNode = NodeOf<"CallExpression">;
type TypeMembers = NodeOf<"TSTypeLiteral">["members"];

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

/** The object or array literal `node` is, or that the `const` it names holds. */
export function objectOrArray(
  script: IndexedScript,
  node: Node,
  resolve: VariableResolver = findVariable,
  seen = new Set<Node>(),
): ObjectNode | NodeOf<"ArrayExpression"> | undefined {
  if (node.type === "ObjectExpression" || node.type === "ArrayExpression") return node;
  if (node.type !== "Identifier" || seen.has(node)) return undefined;
  seen.add(node);
  const defs = resolve(script, node)?.defs;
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
  return objectOrArray(script, declarator.init, resolve, seen);
}

/** The members of the object types `node` spells, through unions, intersections and local aliases. */
export function typeMembers(
  script: IndexedScript,
  node: Node,
  resolve: VariableResolver = findVariable,
  aliases = new Set<Node>(),
): TypeMembers[] {
  switch (node.type) {
    case "TSUnionType":
    case "TSIntersectionType":
      return node.types.flatMap((type) => typeMembers(script, type, resolve, aliases));
    case "TSTypeLiteral":
      return [node.members];
    case "TSTypeReference": {
      if (node.typeName.type !== "Identifier") return [];
      const defs = resolve(script, node.typeName)?.defs;
      if (defs?.length !== 1) return [];
      const declaration = scopeNode(defs[0].node);
      if (declaration.type === "TSInterfaceDeclaration") return [declaration.body.body];
      if (declaration.type !== "TSTypeAliasDeclaration" || aliases.has(declaration)) return [];
      aliases.add(declaration);
      return typeMembers(script, declaration.typeAnnotation, resolve, aliases);
    }
    default:
      return [];
  }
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
  const props: DeclaredProp[] = [];
  for (const members of typeMembers(script, type)) {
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
