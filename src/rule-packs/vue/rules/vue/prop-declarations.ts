import type { TSSignature } from "oxc-parser";
import {
  declaredVariables,
  propertyName,
  scopeNode,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";
import type { ScopeVariable } from "../../../../core/internal/script-scope.js";
import { localTypes, typeMembers, type LocalTypes } from "./macro-types.js";
import { constBinding, type IndexedScript, type ScopeAstNode } from "./vue-api.js";

type PropSignature = NodeOf<"TSPropertySignature">;

/** A `defineProps<Type>()` call whose type Doctor resolves to its own members. */
export interface TypedProps {
  /** The prop signatures by name; a name declared twice is left out. */
  members: Map<string, PropSignature>;
  types: LocalTypes;
  /** The `withDefaults` defaults, or `undefined` when the call is not wrapped. */
  defaults?: Node;
  /** What the declaration binds: `props` in `const props = defineProps()` or a destructuring pattern. */
  declarator?: NodeOf<"VariableDeclarator">;
}

export function typedProps(script: IndexedScript): TypedProps[] {
  const types = localTypes(script.ast.body);
  if (!types) return [];
  const result: TypedProps[] = [];
  for (const call of script.nodes("CallExpression")) {
    if (!isMacro(script, call, "defineProps")) continue;
    const signatures = typeMembers(call.typeArguments?.params.at(0), types, new Set());
    if (!signatures) continue;
    const wrapper = script.parent(call);
    const wrapped =
      wrapper?.type === "CallExpression" &&
      isMacro(script, wrapper, "withDefaults") &&
      wrapper.arguments[0] === call;
    const holder = script.parent(wrapped ? wrapper : call);
    result.push({
      members: propSignatures(signatures),
      types,
      defaults: wrapped ? wrapper.arguments[1] : undefined,
      declarator: holder?.type === "VariableDeclarator" ? holder : undefined,
    });
  }
  return result;
}

function isMacro(script: IndexedScript, call: NodeOf<"CallExpression">, name: string): boolean {
  return (
    call.callee.type === "Identifier" &&
    call.callee.name === name &&
    !script.references.get(call.callee)?.resolved
  );
}

function propSignatures(signatures: TSSignature[]): Map<string, PropSignature> {
  const members = new Map<string, PropSignature>();
  const repeated = new Set<string>();
  for (const signature of signatures) {
    const name = propertyName(signature);
    if (name === undefined || signature.type !== "TSPropertySignature") continue;
    if (members.has(name)) repeated.add(name);
    members.set(name, signature);
  }
  for (const name of repeated) members.delete(name);
  return members;
}

/** The `withDefaults` entries by prop name, or `undefined` when a key is dynamic or spread. */
export function defaultEntries(
  props: TypedProps,
): Map<string, ScopeAstNode<NodeOf<"Property">>> | undefined {
  const entries = new Map<string, ScopeAstNode<NodeOf<"Property">>>();
  if (!props.defaults) return entries;
  if (props.defaults.type !== "ObjectExpression") return undefined;
  for (const property of props.defaults.properties) {
    const name = propertyName(property);
    if (property.type !== "Property" || name === undefined) return undefined;
    entries.set(name, property as ScopeAstNode<NodeOf<"Property">>);
  }
  return entries;
}

export interface TypeKinds {
  /** Whether the type admits `null`. */
  nullable: boolean;
  /** Whether Vue casts an absent prop of this type to `false`. */
  boolean: boolean;
}

/**
 * What a prop type admits, or `undefined` when any part of it is something Doctor does not
 * resolve: an imported name, a generic, `typeof`, an indexed access, `any`.
 */
export function typeKinds(
  type: Node | null | undefined,
  types: LocalTypes,
  seen = new Set<string>(),
): TypeKinds | undefined {
  switch (type?.type) {
    case "TSParenthesizedType":
      return typeKinds(type.typeAnnotation, types, seen);
    case "TSUnionType": {
      let kinds: TypeKinds = { nullable: false, boolean: false };
      for (const member of type.types) {
        const part = typeKinds(member, types, seen);
        if (!part) return undefined;
        kinds = {
          nullable: kinds.nullable || part.nullable,
          boolean: kinds.boolean || part.boolean,
        };
      }
      return kinds;
    }
    case "TSNullKeyword":
      return { nullable: true, boolean: false };
    case "TSBooleanKeyword":
      return { nullable: false, boolean: true };
    case "TSLiteralType":
      return {
        nullable: false,
        boolean: type.literal.type === "Literal" && typeof type.literal.value === "boolean",
      };
    case "TSStringKeyword":
    case "TSNumberKeyword":
    case "TSBigIntKeyword":
    case "TSSymbolKeyword":
    case "TSUndefinedKeyword":
    case "TSObjectKeyword":
    case "TSArrayType":
    case "TSTupleType":
    case "TSTypeLiteral":
    case "TSFunctionType":
    case "TSTemplateLiteralType":
      return { nullable: false, boolean: false };
    case "TSTypeReference": {
      if (type.typeName.type !== "Identifier" || type.typeArguments) return undefined;
      const name = type.typeName.name;
      const declarations = types.get(name);
      if (!declarations || seen.has(name)) return undefined;
      const declaration = declarations[0];
      if (declaration.type === "TSInterfaceDeclaration") return { nullable: false, boolean: false };
      if (declarations.length !== 1 || declaration.typeParameters) return undefined;
      return typeKinds(declaration.typeAnnotation, types, new Set(seen).add(name));
    }
    default:
      return undefined;
  }
}

/** The variables a declaration binds to each prop it reads: `props`, or the names of a destructuring. */
export function propReaders(
  script: IndexedScript,
  props: TypedProps,
): { whole?: ScopeVariable; named: Map<string, ScopeVariable[]> } {
  const named = new Map<string, ScopeVariable[]>();
  const { declarator } = props;
  if (declarator?.id.type === "Identifier")
    return { whole: constBinding(script, declarator), named };
  if (declarator?.id.type !== "ObjectPattern") return { named };
  for (const property of declarator.id.properties) {
    const name = propertyName(property);
    if (property.type !== "Property" || name === undefined) continue;
    const { value } = property;
    if (value.type !== "Identifier") continue;
    named.set(
      name,
      declaredVariables(script, declarator).filter((variable) =>
        variable.identifiers.some((identifier) => scopeNode(identifier) === value),
      ),
    );
  }
  return { named };
}
