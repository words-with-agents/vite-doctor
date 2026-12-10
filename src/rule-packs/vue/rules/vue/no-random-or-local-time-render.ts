import { isPostMountBranch } from "./first-render.js";
import { hasNonForwardedTemplateUse, templateComponentBindings } from "./template-reads.js";
import { computedReachesRender, isInScriptSetup } from "./unrendered-computed.js";
import { constBinding, indexedScript, unwrapTs, valueParent, vueApiCall } from "./vue-api.js";
import type { RuleContext } from "../../../../core/index.js";
import { createRule, nearestFunctionAncestor, report } from "./shared.js";
import { vueSsrEvidence } from "./ssr-evidence.js";
import { createSsrValueTracer, type SsrValue } from "./ssr-values/index.js";
import { SSR_WRAPPERS } from "./ssr-values/syntax.js";

import {
  isFunctionNode,
  parentOf,
  propertyName,
  unwrapExpression,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../../../core/ast.js";

const RULE_ID = "vue/ssr/no-random-or-local-time-render";
const COMPUTED_API = new Set(["computed"]);
type Call = NodeOf<"CallExpression">;

/**
 * Render output that depends on the process that renders it: randomness, the current time, or the
 * default locale and time zone. In an SFC every script value is checked; in a `.ts` or `.tsx`
 * file only values inside render functions, `h()` arguments, and JSX.
 */
export const noRandomOrLocalTimeRender = createRule({
  meta: {
    id: RULE_ID,
    title: "Avoid random, current-time, or locale-dependent SSR render values",
    examples: [
      {
        title: "Render a value the server and client agree on",
        language: "vue",
        framework: "vue",
        dependencies: { "@vue/server-renderer": "^3.5.0" },
        filename: "app/components/Greeting.vue",
        invalid:
          '<script setup lang="ts">\nconst greeting = `Rendered at ${new Date().toLocaleTimeString()}`\n</script>\n\n<template>\n  <p>{{ greeting }}</p>\n</template>',
        valid:
          '<script setup lang="ts">\nimport { computed } from "vue"\n\nconst props = defineProps<{ renderedAt: string }>()\nconst greeting = computed(() => `Rendered at ${props.renderedAt}`)\n</script>\n\n<template>\n  <p>{{ greeting }}</p>\n</template>',
      },
    ],
    category: "ssr",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://vuejs.org/guide/scaling-up/ssr.html#hydration-mismatch",
    requires: { script: true, vue: true },
  },
  create(ctx) {
    if (ctx.helpers.isNuxtServerFile(ctx.file.relativePath)) return;
    if (/\.client\.[cm]?[jt]sx?$|\.client\.vue$/.test(ctx.file.relativePath)) return;
    if (!ctx.file.isVueSfc && !/\.[cm]?[jt]sx?$/.test(ctx.file.relativePath)) return;
    if (!vueSsrEvidence(ctx)) return;
    const tracer = createSsrValueTracer(ctx, "render");
    const visit = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      if (isPostMountBranch(ctx, node)) return;
      const rendered = isRenderContext(node);
      if (!ctx.file.isVueSfc && !rendered) return;
      if (!rendered && (isDeferredObjectCallback(ctx, node) || isUnrenderedComputed(ctx, node)))
        return;
      const label = tracer.direct(node);
      // Helpers count where their result reaches the template: render code, or SFC setup state.
      const value: SsrValue | undefined = label
        ? { label, node, via: [] }
        : node.type === "CallExpression" && (rendered || isSfcSetupValue(node))
          ? tracer.call(node)[0]
          : undefined;
      if (!value) return;
      if (ctx.helpers.isTypeOnlyContext(node)) return;
      if (ctx.helpers.isClientOnlyExecutionContext(node, ctx.file.text)) return;
      const read = value.via.length
        ? `${value.via.join(" → ")} reads ${value.label}`
        : `${value.label} runs`;
      report(
        ctx,
        node,
        RULE_ID,
        "warn",
        "ssr",
        `${read} during render. The server and the browser produce different output, from a different clock, random number, locale or time zone, so the first client render does not match the server HTML and Vue logs a hydration mismatch.`,
        "Render a value the server and client agree on, such as an ISO or UTC date with an explicit locale and timeZone, and switch to the local or relative value in onMounted(). Use useId() for ids, or isolate the node with data-allow-mismatch.",
      );
    };
    return { CallExpression: visit, NewExpression: visit };
  },
});

/** A value `<script setup>` computes at its top level or in a computed() getter. */
function isSfcSetupValue(node: Call): boolean {
  const fn = nearestFunctionAncestor(node);
  if (!fn) return true;
  const call = parentOf(fn);
  return (
    call?.type === "CallExpression" &&
    call.arguments[0] === fn &&
    calleeIdentifier(call) === "computed" &&
    !nearestFunctionAncestor(call)
  );
}

/** A callback in an object that setup never reads and the parent template at most forwards. */
function isDeferredObjectCallback(ctx: RuleContext, node: Node): boolean {
  if (!isInScriptSetup(ctx, node)) return false;
  for (let fn = nearestFunctionAncestor(node); fn; fn = nearestFunctionAncestor(fn)) {
    const property = parentOf(fn);
    const owner = parentOf(property);
    const declaration = parentOf(owner);
    if (
      property?.type !== "Property" ||
      property.kind !== "init" ||
      property.value !== fn ||
      owner?.type !== "ObjectExpression" ||
      declaration?.type !== "VariableDeclarator" ||
      declaration.init !== owner ||
      declaration.id.type !== "Identifier"
    )
      continue;
    const script = indexedScript(ctx);
    const indexed = script?.nodeAt("VariableDeclarator", declaration.start);
    const variable = script && indexed && constBinding(script, indexed);
    if (
      variable &&
      !variable.references.some((ref) => ref.isRead()) &&
      !hasNonForwardedTemplateUse(ctx, declaration.id.name)
    )
      return true;
  }
  return false;
}

/** A `computed()` getter whose value neither the template nor server-run script reads. */
function isUnrenderedComputed(ctx: RuleContext, node: Node): boolean {
  const getter = nearestFunctionAncestor(node);
  const call = parentOf(getter);
  if (call?.type !== "CallExpression") return false;
  const script = indexedScript(ctx);
  const indexed = script?.nodeAt("CallExpression", call.start);
  if (!script || !indexed || !vueApiCall(script, indexed.callee, COMPUTED_API)) return false;
  const argument = indexed.arguments.at(0);
  if (!argument || unwrapTs(argument).start !== getter?.start) return false;
  const [parent, value] = valueParent(script, indexed);
  return (
    parent?.type === "VariableDeclarator" &&
    parent.init === value &&
    parent.id.type === "Identifier" &&
    !(isInScriptSetup(ctx, call) && templateComponentBindings(ctx).has(parent.id.name)) &&
    !computedReachesRender(ctx, script, call, parent)
  );
}

/** Whether `node` is evaluated while a render function builds vnodes. */
function isRenderContext(node: Node): boolean {
  let child = node;
  for (let parent = parentOf(node); parent; child = parent, parent = parentOf(parent)) {
    if (parent.type === "JSXElement" || parent.type === "JSXFragment") return true;
    if (parent.type === "CallExpression" && parent.callee !== child && isH(parent)) return true;
    if (isFunctionNode(parent) && isRenderFunction(parent)) return true;
  }
  return false;
}

/** The name of a call's callee when it is a plain identifier, through TypeScript wrappers. */
function calleeIdentifier(call: Call): string | undefined {
  const callee = unwrapExpression(call.callee, SSR_WRAPPERS);
  return callee.type === "Identifier" ? callee.name : undefined;
}

function isH(call: Call): boolean {
  const name = calleeIdentifier(call);
  return name === "h" || name === "createVNode";
}

/** A `render` option, or the function a component's `setup` returns. */
function isRenderFunction(fn: FunctionNode): boolean {
  const parent = parentOf(fn);
  if (parent?.type === "Property" && parent.value === fn && propertyName(parent) === "render")
    return true;
  const returned =
    parent?.type === "ReturnStatement"
      ? nearestFunctionAncestor(parent)
      : isFunctionNode(parent) && parent.body === fn
        ? parent
        : undefined;
  return Boolean(returned && isSetupFunction(returned));
}

function isSetupFunction(fn: FunctionNode): boolean {
  const property = parentOf(fn);
  if (property?.type === "Property" && property.value === fn)
    return propertyName(property) === "setup";
  // defineComponent((props) => () => h(...))
  return (
    property?.type === "CallExpression" &&
    property.arguments[0] === fn &&
    calleeIdentifier(property) === "defineComponent"
  );
}
