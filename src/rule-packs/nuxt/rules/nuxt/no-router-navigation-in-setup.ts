import { classifyExecutionEvidence, createRule, isClientOnlyPath, report } from "./shared.js";
import { isSingleNuxtApp } from "./file-classification.js";
import { isFunctionNode } from "./async-data.js";
import { createNuxtRuntimeEvidence } from "./evidence.js";
import { routingCalleeName, routingReferences } from "./routing-bindings.js";
import { storeListener } from "./routing-store-listeners.js";
import { isRenderedTemplateName } from "./execution-evidence.js";
import type { RuleContext } from "../../../../core/index.js";
import { scriptNodesOfType } from "../../../../core/internal/script-index.js";
import { namedValueImport } from "../../../../core/internal/script-scope.js";
import {
  parentOf,
  unwrapExpression,
  TYPE_AND_PARENS,
  type Node,
  type NodeOf,
  coercedPropertyKey,
  memberName,
  propertyName,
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
    if (
      !ctx.file.isVueSfc ||
      !evidence.isRuntimeAppFile() ||
      isClientOnlyPath(ctx.file.relativePath) ||
      (ctx.project.nuxt?.ssrDisabled && isSingleNuxtApp(ctx))
    )
      return;
    const visit = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      const callee = navigationName(ctx, node.callee);
      if (!callee) return;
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
      report(
        ctx,
        node,
        "nuxt/routing/no-router-navigation-in-setup",
        later
          ? `${callee}() is inside a callback that ${later.callee}() may run later; Doctor could not confirm ${later.evidence}, so this may not run during setup.`
          : `${callee}() appears to run during setup. Trigger navigation from a client event/lifecycle guard, route middleware, or use navigateTo() in universal contexts.`,
        "Move navigation into a client event, lifecycle guard, route middleware, or navigateTo().",
        { confidence: later ? "heuristic-low" : undefined },
      );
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
const TIMER_CALLEES = new Set(["useIntervalFn", "useTimeoutFn"]);
const VUEUSE_IMPORT_SOURCES =
  /^(?:.*\/node_modules\/)?@vueuse\/(?:core|shared)(?:\/dist\/index\.[cm]?[jt]s)?$/;
const NUXT_APP_IMPORT_SOURCES =
  /^(?:#app|nuxt(?:\/app)?|(?:#app\/|(?:.*\/)?nuxt\/dist\/app\/)nuxt(?:\.[cm]?[jt]s)?)$/;

const ROUTER_IMPORT_SOURCES =
  /^(?:vue-router|#app|nuxt(?:\/app)?|(?:#app\/|(?:.*\/)?nuxt\/dist\/app\/)composables\/router(?:\.[cm]?[jt]s)?)$/;

function navigationName(ctx: RuleContext, input: Node): string | undefined {
  const callee = unwrapExpression(input, TYPE_AND_PARENS);
  if (callee.type !== "MemberExpression") return;
  const method = memberName(callee, TYPE_AND_PARENS);
  if (method !== "push" && method !== "replace") return;
  const object = unwrapExpression(callee.object, TYPE_AND_PARENS);
  const binding = receiverValue(ctx, object);
  if (!binding) return;
  const { value: receiver, property } = binding;
  if (property !== undefined)
    return property === "$router" && isNuxtAppReceiver(ctx, receiver)
      ? `$router.${method}`
      : undefined;
  if (receiver.type === "Identifier" && receiver.name === "router" && receiver === object)
    return `router.${method}`;
  if (
    receiver.type === "MemberExpression" &&
    memberName(receiver) === "$router" &&
    isNuxtAppReceiver(ctx, receiver.object)
  )
    return `$router.${method}`;
  if (receiver.type !== "CallExpression") return;
  const factory = unwrapExpression(receiver.callee, TYPE_AND_PARENS);
  const name = routingCalleeName(ctx, factory, ROUTER_IMPORT_SOURCES);
  if (name !== "useRouter") {
    if (factory.type !== "Identifier" || factory.name !== "useRouter") return;
    const nuxt = ctx.project.nuxt;
    const reference = routingReferences(ctx).get(factory.start);
    if (!nuxt?.autoImportEnabled || reference?.resolved) return;
    if (
      nuxt.runtimeAutoImportEntries?.some((item) => (item.as ?? item.name) === factory.name) ||
      nuxt.autoImports.has(factory.name)
    )
      return;
  }
  return `${object.type === "Identifier" ? object.name : "useRouter()"}.${method}`;
}

function receiverValue(
  ctx: RuleContext,
  input: Node,
): { value: Node; property?: string } | undefined {
  let receiver = unwrapExpression(input, TYPE_AND_PARENS);
  let seen: Set<Node> | undefined;
  while (receiver.type === "Identifier") {
    const binding = routingReferences(ctx).get(receiver.start)?.resolved;
    if (!binding) break;
    const definition = binding.defs.at(0);
    if (
      binding.defs.length !== 1 ||
      definition?.type !== "Variable" ||
      binding.references.some((ref) => ref.isWrite() && !ref.init)
    )
      return;
    const declaration = scopeNode(definition.node);
    if (declaration.type !== "VariableDeclarator" || !declaration.init) return;
    const value = unwrapExpression(declaration.init, TYPE_AND_PARENS);
    if (declaration.id.type === "Identifier") {
      if (value.type !== "Identifier") return { value };
      if (seen?.has(value)) return;
      (seen ??= new Set()).add(value);
      receiver = value;
      continue;
    }
    if (declaration.id.type !== "ObjectPattern") return;
    for (const prop of declaration.id.properties) {
      if (
        prop.type !== "Property" ||
        prop.value.type !== "Identifier" ||
        prop.value.name !== receiver.name
      )
        continue;
      const property = propertyName(prop);
      if (property !== undefined) return { value, property };
    }
    return;
  }
  return { value: receiver };
}

function isNuxtAppReceiver(ctx: RuleContext, input: Node): boolean {
  const binding = receiverValue(ctx, input);
  if (!binding || binding.property !== undefined) return false;
  const receiver = binding.value;
  return (
    receiver.type === "CallExpression" &&
    routingCalleeName(ctx, receiver.callee, NUXT_APP_IMPORT_SOURCES) === "useNuxtApp"
  );
}

function laterCallback(
  ctx: RuleContext,
  node: Node,
): "registered" | { callee: string; evidence: string } | undefined {
  let unresolved: { callee: string; evidence: string } | undefined;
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
      if (args.some((arg) => arg === child) && callee.type === "MemberExpression") {
        const listener = storeListener(ctx, callee, args.length === 1 && args[0] === child);
        if (listener?.verified) return "registered";
        if (listener)
          unresolved ??= {
            callee: listener.method,
            evidence: "that the store defers the callback",
          };
      }
      if (args[0] === child && isDeferredDebounce(ctx, parent, callee)) return "registered";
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
            unresolved ??= { callee: named, evidence: `that ${named} is the VueUse function` };
          }
        }
      }
    }
    child = parent;
    parent = parentOf(parent);
  }
  return unresolved;
}

function isDeferredDebounce(ctx: RuleContext, call: NodeOf<"CallExpression">, callee: Node) {
  if (callee.type !== "Identifier") return false;
  const references = routingReferences(ctx);
  const definition = references.get(callee.start)?.resolved?.defs[0];
  const imported = definition && namedValueImport(definition);
  if (imported?.source !== "perfect-debounce" || imported.imported !== "debounce") return false;
  if (
    call.arguments.slice(0, 3).some((arg) => arg.type === "SpreadElement") ||
    !optionIsDisabled(call.arguments.at(2), "leading")
  )
    return false;

  const declarator = parentOf(call);
  if (
    declarator?.type !== "VariableDeclarator" ||
    declarator.id.type !== "Identifier" ||
    parentOf(parentOf(declarator))?.type === "ExportNamedDeclaration" ||
    isRenderedTemplateName(ctx, declarator.id.name)
  )
    return false;
  const variable = references.get(declarator.id.start)?.resolved;
  if (variable?.defs.length !== 1) return false;

  // Access to the returned function can expose flush(), which can run the callback immediately.
  const callSites = new Set<number>();
  for (const site of scriptNodesOfType(ctx.file.scriptAst, "CallExpression")) {
    const target = unwrapExpression(site.callee, TYPE_AND_PARENS);
    if (target.type === "Identifier") callSites.add(target.start);
  }
  return variable.references.every(
    (ref) =>
      ref.init ||
      !ref.isValueReference ||
      (!ref.isWrite() && callSites.has(ref.identifier.range[0])),
  );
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
