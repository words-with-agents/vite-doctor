import {
  isFunctionNode,
  memberName,
  type Node,
  type NodeOf,
  scopeNode,
  unwrapExpression,
} from "../../../../../core/ast.js";
import { renderTemplateReads, templateHandlerReads } from "../template-reads.js";
import { disposes, lifecycleCleanup } from "./cleanup.js";
import {
  executes,
  mayExecute,
  mayExit,
  mayReachInScope,
  runsSynchronously,
  within,
} from "./control-flow.js";
import {
  bindingOf,
  bodyOf,
  callback,
  componentOption,
  type ConditionEvidence,
  exported,
  functionBinding,
  importedApi,
  isComponentSetup,
  isFunctionOwned,
  MOUNT_HOOKS,
  owner,
  parentNode,
  type Resource,
  type ResourceState,
  RESOURCE_WRAPPERS,
  vueApi,
  VUEUSE_SOURCES,
} from "./state.js";
import { isCleanupRegistration, watcherCleanup } from "./watchers.js";

type CallNode = NodeOf<"CallExpression">;
type TeardownScope = "component" | "effect";

export function isComposable(state: ResourceState, fn: Node): boolean {
  return /^use[A-Z0-9]/.test(functionBinding(state, fn)?.name ?? "");
}

export function isScopeHook(
  state: ResourceState,
  call: Node | undefined,
  fn: Node,
): call is CallNode {
  if (call?.type !== "CallExpression" || call.arguments.at(0) !== fn) return false;
  const api = vueApi(state, call.callee);
  return (
    MOUNT_HOOKS.has(api ?? "") ||
    (state.ctx.project.framework === "nuxt" && api === "defineNuxtPlugin")
  );
}

export function hasVueOwner(state: ResourceState, resource: Resource): boolean {
  return !!state.descriptor || reachesVueOwner(state, resource.node, new Set());
}

function reachesVueOwner(state: ResourceState, node: Node, seen: Set<Node>): boolean {
  for (
    let scope = owner(state, node, false);
    isFunctionNode(scope);
    scope = owner(state, scope, false)
  ) {
    if (seen.has(scope)) return false;
    seen.add(scope);
    if (
      state.watchers.has(scope) ||
      componentOption(state, scope) ||
      isComponentSetup(state, scope) ||
      isComposable(state, scope) ||
      isScopeHook(state, parentNode(state, scope), scope)
    )
      return true;
    if (
      functionBinding(state, scope)?.references.some((reference) => {
        const call = callSite(state, scopeNode(reference.identifier));
        return call && reachesVueOwner(state, call, seen);
      })
    )
      return true;
  }
  return false;
}

function callSite(state: ResourceState, identifier: Node): CallNode | undefined {
  const call = parentNode(state, identifier);
  if (
    call?.type === "CallExpression" &&
    (call.callee === identifier || isScopeHook(state, call, identifier))
  )
    return call;
  return undefined;
}

export function callSites(state: ResourceState, fn: Node): CallNode[] | undefined {
  const variable = functionBinding(state, fn);
  if (
    !variable ||
    (state.descriptor &&
      (renderTemplateReads(state.ctx).has(variable.name) ||
        templateHandlerReads(state.ctx).has(variable.name)))
  )
    return undefined;
  const calls: CallNode[] = [];
  for (const reference of variable.references) {
    if (reference.init) continue;
    const call = callSite(state, scopeNode(reference.identifier));
    if (!call) return undefined;
    calls.push(call);
  }
  return calls;
}

export function entryInScope(
  state: ResourceState,
  node: Node,
  scope: Node,
  seen = new Set<Node>(),
): Node | undefined {
  if (owner(state, node) === scope) return node;
  const fn = owner(state, node, false);
  if (!isFunctionNode(fn) || seen.has(fn)) return undefined;
  seen.add(fn);
  const calls = callSites(state, fn);
  const only = calls?.length === 1 ? calls.at(0) : undefined;
  return only ? entryInScope(state, only, scope, seen) : undefined;
}

export function activeVueScope(
  state: ResourceState,
  node: Node,
  mode: "local" | "component" = "local",
): Node | undefined {
  return resolveVueScope(state, node, mode);
}

export function teardownScopeKind(state: ResourceState, registration: CallNode): TeardownScope {
  const api = vueApi(state, registration.callee);
  const vueUseApi = importedApi(state, registration.callee, VUEUSE_SOURCES);
  return api === "onBeforeUnmount" ||
    api === "onUnmounted" ||
    vueUseApi === "tryOnBeforeUnmount" ||
    vueUseApi === "tryOnUnmounted"
    ? "component"
    : "effect";
}

export function watcherTeardownScope(
  state: ResourceState,
  node: CallNode,
  evidence: ConditionEvidence,
  context: TeardownScope,
): Node | undefined {
  return resolveVueScope(state, node, { evidence, context });
}

function resolveVueScope(
  state: ResourceState,
  node: Node,
  mode:
    | "local"
    | "component"
    | { evidence: ConditionEvidence; context: TeardownScope | "execution" },
  seen = new Set<Node>(),
): Node | undefined {
  const fn = owner(state, node, false);
  const teardown = typeof mode === "object" ? mode : undefined;
  if (
    (teardown?.context !== "execution" && !runsSynchronously(state, node, teardown?.evidence)) ||
    (teardown && !mayReachInScope(state, node, teardown.evidence)) ||
    (mode === "component" && !mayExecute(state, bodyOf(fn), (candidate) => candidate === node))
  )
    return undefined;
  if (state.setupPrograms.has(fn)) return fn;
  if (fn.type === "Program" && teardown?.context === "execution") return fn;
  if (!isFunctionNode(fn) || seen.has(fn) || state.watchers.has(fn)) return undefined;
  if (isComponentSetup(state, fn) || (mode === "local" && isComposable(state, fn))) return fn;
  if (mode !== "local" && fn.type !== "ArrowFunctionExpression" && fn.generator) return undefined;
  const call = parentNode(state, fn);
  if (teardown) {
    const scope = effectScopeOfRun(state, call, fn);
    if (scope && call?.type === "CallExpression") {
      if (teardown.context !== "effect") return resolveVueScope(state, call, teardown, seen);
      if (!hasSingleAllocation(state, scope)) return undefined;
      return resolveVueScope(state, call, { ...teardown, context: "execution" }, seen)
        ? scope
        : undefined;
    }
  }
  if (isScopeHook(state, call, fn)) {
    if (vueApi(state, call.callee) === "defineNuxtPlugin") return fn;
    const context = teardown?.context === "execution" ? "execution" : "component";
    return resolveVueScope(state, call, teardown ? { ...teardown, context } : mode, seen);
  }
  seen.add(fn);
  const calls = callSites(state, fn);
  if (!calls?.length)
    return teardown && calls && isComposable(state, fn) && exported(state, fn) ? fn : undefined;
  const scopes = calls.map((site) => resolveVueScope(state, site, mode, new Set(seen)));
  return scopes.every((scope) => scope === scopes[0]) ? scopes[0] : undefined;
}

function hasSingleAllocation(state: ResourceState, allocation: CallNode): boolean {
  const seen = new Set<Node>();
  let entry: Node = allocation;
  for (;;) {
    const fn = owner(state, entry, false);
    for (let parent = parentNode(state, entry); parent && parent !== fn;) {
      if (
        parent.type === "ForStatement" ||
        parent.type === "ForInStatement" ||
        parent.type === "ForOfStatement" ||
        parent.type === "WhileStatement" ||
        parent.type === "DoWhileStatement" ||
        (parent.type === "PropertyDefinition" && !parent.static)
      )
        return false;
      parent = parentNode(state, parent);
    }
    if (fn.type === "Program" || isComponentSetup(state, fn)) return true;
    if (!isFunctionNode(fn) || seen.has(fn) || exported(state, fn)) return false;
    seen.add(fn);
    const parent = parentNode(state, fn);
    if (parent?.type === "CallExpression" && effectScopeOfRun(state, parent, fn)) {
      entry = parent;
      continue;
    }
    if (isScopeHook(state, parent, fn)) {
      entry = parent;
      continue;
    }
    const calls = callSites(state, fn);
    const only = calls?.length === 1 ? calls.at(0) : undefined;
    if (!only) return false;
    entry = only;
  }
}

function effectScopeOfRun(
  state: ResourceState,
  call: Node | undefined,
  fn: Node,
): CallNode | undefined {
  if (call?.type !== "CallExpression" || call.arguments[0] !== fn) return undefined;
  const callee = unwrapExpression(call.callee, RESOURCE_WRAPPERS);
  if (callee.type !== "MemberExpression" || memberName(callee) !== "run") return undefined;
  let receiver: Node | undefined = unwrapExpression(callee.object, RESOURCE_WRAPPERS);
  if (receiver.type === "Identifier") {
    const binding = bindingOf(state, receiver);
    const definition = binding?.defs[0];
    if (
      binding?.defs.length !== 1 ||
      definition?.type !== "Variable" ||
      definition.node.id.type !== "Identifier" ||
      binding.references.some((reference) => reference.isWrite() && !reference.init)
    )
      return undefined;
    receiver = unwrapExpression(scopeNode(definition.node.init), RESOURCE_WRAPPERS);
  }
  return receiver?.type === "CallExpression" && vueApi(state, receiver.callee) === "effectScope"
    ? receiver
    : undefined;
}

export function acquiresBeforeTeardown(
  state: ResourceState,
  node: Node,
  seen = new Set<Node>(),
): boolean {
  if (state.ignoreAcquisitionTiming) return true;
  if (!runsSynchronously(state, node)) return false;
  const scope = owner(state, node, false);
  if (seen.has(scope)) return false;
  if (!isFunctionNode(scope)) return true;
  const next = new Set(seen).add(scope);
  const registrations = state.watcherCalls.get(scope);
  if (registrations)
    return registrations.every((site) => acquiresBeforeTeardown(state, site, next));
  const hook = parentNode(state, scope);
  if (isScopeHook(state, hook, scope)) return acquiresBeforeTeardown(state, hook, next);
  return (callSites(state, scope) ?? []).every((call) => acquiresBeforeTeardown(state, call, next));
}

export function canUseEventListener(state: ResourceState, resource: Resource): boolean {
  if (
    isFunctionOwned(resource) &&
    state.watchers.has(resource.owner) &&
    owner(state, resource.node, false) === resource.owner
  )
    return watcherCleanup(state, resource);
  const scope = activeVueScope(state, resource.node);
  return (
    !!scope && lifecycleCleanup(state, scope, resource, entryInScope(state, resource.node, scope))
  );
}

export function sharedListenerCleanup(state: ResourceState, resource: Resource): boolean {
  const mounted = owner(state, resource.node, false);
  if (!isScopeHook(state, parentNode(state, mounted), mounted) || resource.owner === mounted)
    return false;
  if (!acquiresBeforeTeardown(state, resource.node)) return false;
  const callee = unwrapExpression(resource.node.callee, RESOURCE_WRAPPERS);
  const implicitWindow = callee.type === "Identifier" && resource.event?.browser;
  if (
    (!implicitWindow &&
      !stableAcrossInstances(
        state,
        callee.type === "MemberExpression" ? callee.object : undefined,
      )) ||
    !resource.node.arguments.slice(0, 2).every((argument) => stableAcrossInstances(state, argument))
  )
    return false;
  for (
    let guard = parentNode(state, resource.node);
    guard && guard !== mounted;
    guard = parentNode(state, guard)
  ) {
    if (guard.type !== "IfStatement" || !within(resource.node, guard.consequent)) continue;
    const increment = counterGuard(state, guard, 1, "+=");
    if (!increment || state.moduleBindings.get(increment.binding.name) !== increment.binding)
      continue;
    const { binding, write } = increment;
    return executes(
      state,
      bodyOf(resource.owner),
      (node) => {
        if (
          !isCleanupRegistration(state, node) ||
          owner(state, node) !== resource.owner ||
          !runsSynchronously(state, node, resource)
        )
          return false;
        const cleanup = callback(state, node.arguments.at(0));
        if (cleanup?.body?.type !== "BlockStatement") return false;
        return executes(
          state,
          cleanup.body,
          (statement) => {
            if (statement.type !== "IfStatement") return false;
            const decrement = counterGuard(state, statement, 0, "-=");
            if (decrement?.binding !== binding) return false;
            const writes = binding.references.filter((reference) => reference.isWrite());
            const balanced =
              writes.length === 3 &&
              writes.some(
                (reference) =>
                  reference.init &&
                  reference.writeExpr?.type === "Literal" &&
                  reference.writeExpr.value === 0,
              ) &&
              writes.every(
                (reference) =>
                  reference.init ||
                  scopeNode(reference.identifier) === write ||
                  scopeNode(reference.identifier) === decrement.write,
              );
            return (
              balanced &&
              executes(
                state,
                statement.consequent,
                (call) => disposes(state, call, resource),
                resource,
              )
            );
          },
          resource,
        );
      },
      resource,
      mayExit,
      resource.node,
    );
  }
  return false;
}

function stableAcrossInstances(state: ResourceState, expression: Node | null | undefined): boolean {
  const node = unwrapExpression(expression, RESOURCE_WRAPPERS);
  if (node?.type === "Literal") return true;
  if (node?.type !== "Identifier") return false;
  const binding = state.bindings.get(node);
  return (
    !binding ||
    (state.moduleBindings.get(binding.name) === binding &&
      binding.references.every((reference) => !reference.isWrite() || reference.init))
  );
}

function counterGuard(
  state: ResourceState,
  guard: NodeOf<"IfStatement">,
  count: number,
  operator: "+=" | "-=",
) {
  const test = unwrapExpression(guard.test, RESOURCE_WRAPPERS);
  if (test.type !== "BinaryExpression" || test.operator !== "===") return undefined;
  if (
    test.left.type !== "Identifier" ||
    test.right.type !== "Literal" ||
    test.right.value !== count
  )
    return undefined;
  const binding = state.bindings.get(test.left);
  const block = parentNode(state, guard);
  if (!binding || block?.type !== "BlockStatement") return undefined;
  const position = block.body.indexOf(guard);
  const previous = position > 0 ? block.body.at(position - 1) : undefined;
  const change = previous?.type === "ExpressionStatement" ? previous.expression : undefined;
  if (
    change?.type === "AssignmentExpression" &&
    change.operator === operator &&
    state.bindings.get(change.left) === binding &&
    change.right.type === "Literal" &&
    change.right.value === 1
  )
    return { binding, write: change.left };
  return undefined;
}
