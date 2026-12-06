import { isUndefined } from "../../../../core/ast.js";
import type { RuleContext } from "../../../../core/index.js";
import { createRule, report } from "./shared.js";
import { defaultEntries, typedProps, typeKinds } from "./prop-declarations.js";
import { indexedScript } from "./vue-api.js";

const RULE_ID = "vue/props/no-undefined-prop-default";

/** A `withDefaults` entry set to `undefined` gives the prop the value it has without one. */
export const noUndefinedPropDefault = createRule({
  meta: {
    id: RULE_ID,
    title: "Remove withDefaults entries set to undefined",
    category: "props",
    severity: "info",
    confidence: "proven",
    fixable: false,
    docsUrl: "https://vuejs.org/guide/typescript/composition-api.html#props-default-values",
    requires: { script: true, vue: true },
    prefilter: { calls: ["withDefaults"] },
  },
  create(ctx) {
    let found: Map<number, string> | undefined;
    return {
      Property(node) {
        const prop = (found ??= undefinedDefaults(ctx)).get(node.start);
        if (prop === undefined) return;
        report(
          ctx,
          node,
          RULE_ID,
          ctx.severity,
          "props",
          `withDefaults sets "${prop}" to undefined, which is what Vue passes for an absent "${prop}" without an entry. The entry declares no default and hides that the prop has none.`,
          `Delete the "${prop}" entry from withDefaults. If "${prop}" is a Boolean prop, the entry is not a no-op: an explicit undefined default turns off Boolean casting.`,
        );
      },
    };
  },
});

function undefinedDefaults(ctx: RuleContext): Map<number, string> {
  const result = new Map<number, string>();
  const script = indexedScript(ctx);
  if (!script) return result;
  for (const props of typedProps(script)) {
    for (const [prop, entry] of defaultEntries(props) ?? []) {
      const signature = props.members.get(prop);
      if (
        !signature ||
        entry.value.type !== "Identifier" ||
        !isUndefined(entry.value, (id) => !script.references.get(id)?.resolved)
      )
        continue;
      const kinds = typeKinds(signature.typeAnnotation?.typeAnnotation, props.types);
      if (kinds && !kinds.boolean) result.set(entry.start, prop);
    }
  }
  return result;
}
