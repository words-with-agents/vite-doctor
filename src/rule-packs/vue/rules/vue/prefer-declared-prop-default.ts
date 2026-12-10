import { memberName, staticString, type Node, type NodeOf } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import type { LocalTypes } from "./macro-types.js";
import { createRule, report } from "./shared.js";
import {
  defaultEntries,
  propReaders,
  typedProps,
  typeKinds,
  type TypedProps,
} from "./prop-declarations.js";
import { indexedScript, scopeAstNode, type IndexedScript } from "./vue-api.js";

const RULE_ID = "vue/props/prefer-declared-prop-default";

/** A prop read with `?? literal` in script, though Vue applies a default declared with the prop. */
export const preferDeclaredPropDefault = createRule({
  meta: {
    id: RULE_ID,
    title: "Declare a prop's default with the prop",
    category: "props",
    severity: "info",
    confidence: "heuristic-high",
    fixable: false,
    docsUrl: "https://vuejs.org/guide/components/props.html#prop-default-values",
    requires: { script: true, vue: true },
    prefilter: { calls: ["defineProps"] },
  },
  create(ctx) {
    let found: Map<number, Fallback> | undefined;
    return {
      LogicalExpression(node) {
        const fallback = (found ??= fallbacks(ctx)).get(node.start);
        if (fallback?.end !== node.end) return;
        const { prop, literal } = fallback;
        report(
          ctx,
          node,
          RULE_ID,
          ctx.severity,
          "props",
          `The prop "${prop}" is optional and its type excludes null, so \`?? ${literal}\` only fills in undefined, which a declared default covers. Written here, the fallback applies in script only: a template read of the prop gets no fallback and a reader of the type sees no default.`,
          `Declare the default with the prop: add ${JSON.stringify(prop)}: ${literal} to the withDefaults object, or set a default in the props destructuring on Vue 3.5. Keep \`??\` if a caller can pass null at runtime, because a default does not replace null. Doctor reads the declared type, not the callers.`,
        );
      },
    };
  },
});

interface Fallback {
  prop: string;
  literal: string;
  end: number;
}

type DefaultValue = string | number;

function fallbacks(ctx: RuleContext): Map<number, Fallback> {
  const result = new Map<number, Fallback>();
  const script = indexedScript(ctx);
  if (!script) return result;
  for (const props of typedProps(script)) {
    const defaults = defaultEntries(props);
    if (!defaults) continue;
    for (const [prop, signature] of props.members) {
      if (!signature.optional || defaults.has(prop)) continue;
      const type = signature.typeAnnotation?.typeAnnotation;
      const kinds = typeKinds(type, props.types);
      if (!kinds || kinds.nullable || kinds.boolean) continue;
      const reads = fallbackReads(script, props, prop);
      const value = staticDefault(reads[0]?.right);
      if (value === undefined || !acceptsDefault(type, props.types, value)) continue;
      if (!reads.every(({ right }) => Object.is(value, staticDefault(right)))) continue;
      for (const expression of reads) {
        const { start, end } = expression.right;
        result.set(expression.start, {
          prop,
          literal: ctx.file.text.slice(start, end),
          end: expression.end,
        });
      }
    }
  }
  return result;
}

function fallbackReads(
  script: IndexedScript,
  props: TypedProps,
  prop: string,
): NodeOf<"LogicalExpression">[] {
  const readers = propReaders(script, props);
  const reads: Node[] = [];
  for (const reference of readers.whole?.references ?? []) {
    const identifier = scopeAstNode(reference.identifier);
    const member = script.parent(identifier);
    if (member?.type === "MemberExpression" && member.object === identifier)
      if (memberName(member) === prop) reads.push(member);
  }
  for (const variable of readers.named.get(prop) ?? [])
    for (const reference of variable.references) reads.push(scopeAstNode(reference.identifier));
  const expressions: NodeOf<"LogicalExpression">[] = [];
  for (const read of reads) {
    const parent = script.parent(read);
    if (parent?.type === "LogicalExpression" && parent.operator === "??" && parent.left === read)
      expressions.push(parent);
  }
  return expressions;
}

/** Strings and numbers, which a default can hold without a factory. */
function staticDefault(node: Node | undefined): DefaultValue | undefined {
  if (node?.type === "Literal" && typeof node.value === "number") return node.value;
  if (
    node?.type === "UnaryExpression" &&
    node.operator === "-" &&
    node.argument.type === "Literal" &&
    typeof node.argument.value === "number"
  )
    return -node.argument.value;
  return staticString(node);
}

function acceptsDefault(
  type: Node | undefined,
  types: LocalTypes,
  value: DefaultValue,
  seen = new Set<string>(),
): boolean {
  switch (type?.type) {
    case "TSStringKeyword":
      return typeof value === "string";
    case "TSNumberKeyword":
      return typeof value === "number";
    case "TSLiteralType":
      return staticDefault(type.literal) === value;
    case "TSParenthesizedType":
      return acceptsDefault(type.typeAnnotation, types, value, seen);
    case "TSUnionType":
      return type.types.some((member) => acceptsDefault(member, types, value, seen));
    case "TSTypeReference": {
      if (type.typeName.type !== "Identifier" || type.typeArguments) return false;
      const name = type.typeName.name;
      const declarations = types.get(name);
      const declaration = declarations?.[0];
      if (
        declarations?.length !== 1 ||
        declaration?.type !== "TSTypeAliasDeclaration" ||
        declaration.typeParameters ||
        seen.has(name)
      )
        return false;
      return acceptsDefault(declaration.typeAnnotation, types, value, new Set(seen).add(name));
    }
    default:
      return false;
  }
}
