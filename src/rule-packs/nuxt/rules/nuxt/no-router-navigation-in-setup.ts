import { classifyExecutionEvidence, createRule, isClientOnlyPath, report } from "./shared.js";
import { isFunctionNode } from "./async-data.js";
import { createNuxtRuntimeEvidence } from "./evidence.js";
import { routingCalleeName, routingReferences } from "./routing-bindings.js";
import type { RuleContext } from "../../../../core/index.js";
import {
  parentOf,
  unwrapExpression,
  TYPE_AND_PARENS,
  type Node,
  type NodeOf,
  coercedPropertyKey,
  memberName,
  scopeNode,
} from "../../../../core/ast.js";

export const noRouterNavigationInSetup = createRule({
  meta: {
    id: "nuxt/routing/no-router-navigation-in-setup",
    title: "Do not navigate with router.push/replace during setup",
    category: "routing",
    severity: "warn",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/api/utils/navigate-to#usage",
    requires: { script: true, nuxt: true },
  },
  create(ctx) {
    const evidence = createNuxtRuntimeEvidence(ctx);
    if (!evidence.isRuntimeAppFile() || isClientOnlyPath(ctx.file.relativePath)) return;
    const visit = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      if (!["router.push", "router.replace"].includes(ctx.helpers.getCalleeName(node) ?? ""))
        return;
      if (ctx.file.isVueSfc) {
        const execution = classifyExecutionEvidence(ctx, node, undefined, {
          nearbyEventHint: false,
        });
        if (
          execution === "client-only" ||
          execution === "event-handler" ||
          execution === "returned-command"
        )
          return;
        const later = laterCallback(ctx, node);
        if (later === "registered") return;
        const callee = ctx.helpers.getCalleeName(node);
        report(
          ctx,
          node,
          "nuxt/routing/no-router-navigation-in-setup",
          "warn",
          "routing",
          later
            ? `${callee}() is inside a callback that ${later.callee}() may run later; Doctor could not confirm that ${later.callee} is the VueUse function, so this may not run during setup.`
            : `${callee}() appears to run during setup. Trigger navigation from a client event/lifecycle guard, route middleware, or use navigateTo() in universal contexts.`,
          "Move navigation into a client event, lifecycle guard, route middleware, or navigateTo().",
          later ? "heuristic-low" : undefined,
        );
      }
    };
    return { CallExpression: visit, NewExpression: visit };
  },
});

// VueUse watchers call back on a change unless `immediate: true` is set.
const LATER_WATCH_CALLEES = new Set([
  "watchDebounced",
  "watchThrottled",
  "watchPausable",
  "watchIgnorable",
  "watchAtMost",
  "watchOnce",
  "watchDeep",
  "whenever",
]);
const REGISTRATION_NAME = /^on[A-Z]/;
const COMPOSABLE_NAME = /^use[A-Z]/;
const TIMER_CALLEES = new Set(["useIntervalFn", "useTimeoutFn"]);
const VUEUSE_IMPORT_SOURCES =
  /^(?:.*\/node_modules\/)?@vueuse\/(?:core|shared)(?:\/dist\/index\.[cm]?[jt]s)?$/;
const NUXT_APP_IMPORT_SOURCES =
  /^(?:#app|nuxt(?:\/app)?|(?:#app\/|(?:.*\/)?nuxt\/dist\/app\/)nuxt(?:\.[cm]?[jt]s)?)$/;

function isNuxtAppReceiver(ctx: RuleContext, input: Node): boolean {
  let receiver = unwrapExpression(input, TYPE_AND_PARENS);
  if (receiver.type === "Identifier") {
    const binding = routingReferences(ctx).get(receiver.start)?.resolved;
    const definition = binding?.defs.at(0);
    if (
      binding?.defs.length !== 1 ||
      definition?.type !== "Variable" ||
      definition.parent.kind !== "const"
    )
      return false;
    const declaration = scopeNode(definition.node);
    if (
      declaration.type !== "VariableDeclarator" ||
      declaration.id.type !== "Identifier" ||
      !declaration.init
    )
      return false;
    receiver = unwrapExpression(declaration.init, TYPE_AND_PARENS);
  }
  return (
    receiver.type === "CallExpression" &&
    routingCalleeName(ctx, receiver.callee, NUXT_APP_IMPORT_SOURCES) === "useNuxtApp"
  );
}

function isComposableResult(ctx: RuleContext, input: Node): boolean {
  const receiver = unwrapExpression(input, TYPE_AND_PARENS);
  if (receiver.type !== "Identifier") return false;
  const binding = routingReferences(ctx).get(receiver.start)?.resolved;
  const definition = binding?.defs.at(0);
  if (binding?.defs.length !== 1 || definition?.type !== "Variable") return false;
  const declaration = scopeNode(definition.node);
  const init =
    declaration.type === "VariableDeclarator" && declaration.init
      ? unwrapExpression(declaration.init, TYPE_AND_PARENS)
      : undefined;
  return (
    init?.type === "CallExpression" &&
    init.callee.type === "Identifier" &&
    COMPOSABLE_NAME.test(init.callee.name)
  );
}

function laterCallback(
  ctx: RuleContext,
  node: Node,
): "registered" | { callee: string } | undefined {
  let unresolved: { callee: string } | undefined;
  for (let child = node, parent = parentOf(node); parent;) {
    if (
      parent.type === "CallExpression" &&
      isFunctionNode(unwrapExpression(child, TYPE_AND_PARENS))
    ) {
      const { arguments: args } = parent;
      const callee = unwrapExpression(parent.callee, TYPE_AND_PARENS);
      if (
        args[1] === child &&
        args[0]?.type !== "SpreadElement" &&
        callee.type === "MemberExpression" &&
        memberName(callee) === "hook" &&
        isNuxtAppReceiver(ctx, callee.object)
      )
        return "registered";
      if (
        args.some((arg) => arg === child) &&
        callee.type === "MemberExpression" &&
        REGISTRATION_NAME.test(memberName(callee) ?? "") &&
        isComposableResult(ctx, callee.object)
      )
        return "registered";
      if (args[0] === child || args[1] === child) {
        const name = routingCalleeName(ctx, parent.callee, VUEUSE_IMPORT_SOURCES);
        const named = name ?? (callee.type === "Identifier" ? callee.name : undefined);
        if (named && !args.slice(0, 3).some((arg) => arg.type === "SpreadElement")) {
          const deferred =
            (args[0] === child &&
              TIMER_CALLEES.has(named) &&
              optionIsDisabled(args.at(2), "immediateCallback")) ||
            (args[1] === child &&
              LATER_WATCH_CALLEES.has(named) &&
              optionIsDisabled(args.at(2), "immediate"));
          if (deferred) {
            if (name) return "registered";
            unresolved ??= { callee: named };
          }
        }
      }
    }
    child = parent;
    parent = parentOf(parent);
  }
  return unresolved;
}

function optionIsDisabled(argument: Node | undefined, option: string): boolean {
  const options = unwrapExpression(argument, TYPE_AND_PARENS);
  if (!options) return true;
  if (options.type !== "ObjectExpression") return false;
  for (const property of [...options.properties].reverse()) {
    if (property.type !== "Property") return false;
    const key = coercedPropertyKey(property.key, property.computed);
    if (key === undefined || key === "__proto__") return false;
    if (key === option) {
      const value = unwrapExpression(property.value, TYPE_AND_PARENS);
      return property.kind === "init" && value.type === "Literal" && value.value === false;
    }
  }
  return true;
}
