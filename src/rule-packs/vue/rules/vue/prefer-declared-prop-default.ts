import { memberName, type Node, type NodeOf } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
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
        if (!fallback) return;
        const { prop, literal } = fallback;
        report(
          ctx,
          node,
          RULE_ID,
          ctx.severity,
          "props",
          `The prop "${prop}" is optional and its type excludes null, so \`?? ${literal}\` only fills in undefined, which a declared default covers. Written here, the fallback applies in script only: the template reads the bare prop and a reader of the type sees no default.`,
          `Declare the default with the prop: withDefaults(defineProps<...>(), { ${prop}: ${literal} }) or const { ${prop} = ${literal} } = defineProps<...>() on Vue 3.5. Keep \`??\` if a caller can pass null at runtime, because a default does not replace null. Doctor reads the declared type, not the callers.`,
        );
      },
    };
  },
});

interface Fallback {
  prop: string;
  literal: string;
}

function fallbacks(ctx: RuleContext): Map<number, Fallback> {
  const result = new Map<number, Fallback>();
  const script = indexedScript(ctx);
  if (!script) return result;
  for (const props of typedProps(script)) {
    const defaults = defaultEntries(props);
    if (!defaults) continue;
    for (const [prop, signature] of props.members) {
      if (!signature.optional || defaults.has(prop)) continue;
      const kinds = typeKinds(signature.typeAnnotation?.typeAnnotation, props.types);
      if (!kinds || kinds.nullable || kinds.boolean) continue;
      for (const expression of fallbackReads(script, props, prop)) {
        const { start, end } = expression.right;
        result.set(expression.start, { prop, literal: ctx.file.text.slice(start, end) });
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
    if (
      parent?.type === "LogicalExpression" &&
      parent.operator === "??" &&
      parent.left === read &&
      isStaticDefault(parent.right)
    )
      expressions.push(parent);
  }
  return expressions;
}

/** Strings and numbers, which a default can hold without a factory. */
function isStaticDefault(node: Node): boolean {
  if (node.type === "Literal")
    return typeof node.value === "string" || typeof node.value === "number";
  if (node.type === "TemplateLiteral") return node.expressions.length === 0;
  return (
    node.type === "UnaryExpression" &&
    node.operator === "-" &&
    node.argument.type === "Literal" &&
    typeof node.argument.value === "number"
  );
}
