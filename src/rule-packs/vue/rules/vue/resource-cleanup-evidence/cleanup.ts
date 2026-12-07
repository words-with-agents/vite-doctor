import {
  type FunctionNode,
  isFunctionNode,
  type Node,
  memberName,
  propertyName,
  scopeNode,
  unwrapExpression,
} from "../../../../../core/ast.js";
import {
  acquiresOnlyOnClient,
  exclusiveBranches,
  executes,
  mayExit,
  runsSynchronously,
  suspendsBefore,
} from "./control-flow.js";
import { emptiedBefore, releasedOnPathTo, releasesBeforeReuse } from "./reuse.js";
import {
  bodyOf,
  bindingOf,
  browserApi,
  callback,
  captureValue,
  componentOption,
  type ConditionEvidence,
  exported,
  type FunctionOwned,
  functionBinding,
  identity,
  isFunctionOwned,
  listenerTarget,
  MOUNT_HOOKS,
  OPTIONS_ACQUIRE,
  OPTIONS_CLEANUP,
  owner,
  parentNode,
  type Resource,
  type ResourceState,
  RESOURCE_WRAPPERS,
  vueApi,
  WATCHERS,
} from "./state.js";
import {
  acquiresBeforeTeardown,
  entryInScope,
  isComposable,
  sharedListenerCleanup,
} from "./vue-owner.js";
import { insideWatcher, isCleanupRegistration, releasedOnTeardown } from "./watchers.js";

export function disposes(state: ResourceState, node: Node, resource: Resource): boolean {
  if (node.type !== "CallExpression") return false;
  if (resource.event) {
    const { event } = resource;
    const callee = unwrapExpression(node.callee, RESOURCE_WRAPPERS);
    return (
      (browserApi(state, callee) === "removeEventListener" ||
        (callee.type === "MemberExpression" && memberName(callee) === "removeEventListener")) &&
      event.target !== undefined &&
      listenerTarget(state, callee) === event.target &&
      event.type !== undefined &&
      identity(state, node.arguments.at(0)) === event.type &&
      event.listener !== undefined &&
      identity(state, node.arguments.at(1)) === event.listener &&
      event.capture !== undefined &&
      captureValue(node.arguments.at(2)) === event.capture &&
      !changedAfterAcquisition(state, event.target, resource, node) &&
      !changedAfterAcquisition(state, event.type, resource, node) &&
      !changedAfterAcquisition(state, event.listener, resource, node)
    );
  }
  return (
    releases(state, node, resource) &&
    !changedAfterAcquisition(state, resource.handle, resource, node)
  );
}

function releases(state: ResourceState, node: Node, resource: Resource): boolean {
  if (node.type !== "CallExpression" || !resource.handle) return false;
  if (resource.kind === "interval" || resource.kind === "timeout") {
    return (
      ["clearInterval", "clearTimeout"].includes(browserApi(state, node.callee) ?? "") &&
      identity(state, node.arguments.at(0)) === resource.handle
    );
  }
  const callee = unwrapExpression(node.callee, RESOURCE_WRAPPERS);
  return (
    callee.type === "MemberExpression" &&
    memberName(callee) === (resource.kind === "observer" ? "disconnect" : "close") &&
    identity(state, callee.object) === resource.handle
  );
}

function changedAfterAcquisition(
  state: ResourceState,
  key: string | undefined,
  resource: Resource,
  disposal: Node,
): boolean {
  if (!key) return false;
  for (const node of state.nodes) {
    if (
      node.start <= resource.node.start ||
      (owner(state, node) === owner(state, disposal) && node.start > disposal.start)
    )
      continue;
    if (overwrites(state, node, key, resource)) return true;
  }
  return false;
}

function overwrites(state: ResourceState, node: Node, key: string, resource: Resource): boolean {
  if (node.type === "AssignmentExpression")
    return (
      unwrapExpression(node.right, RESOURCE_WRAPPERS) !== resource.node &&
      replaces(identity(state, node.left), key)
    );
  return node.type === "UpdateExpression" && replaces(identity(state, node.argument), key);
}

function replaces(written: string | undefined, captured: string): boolean {
  return written !== undefined && (written === captured || captured.startsWith(`${written}[`));
}

export function transfers(state: ResourceState, resource: Resource): boolean {
  if (!isFunctionOwned(resource)) return false;
  const acquiring = owner(state, resource.node, false);
  if (!isFunctionNode(acquiring)) return false;
  if (
    resource.handle &&
    acquiring === resource.owner &&
    !discardedCallbackReturn(state, acquiring) &&
    executes(
      state,
      acquiring.body,
      (node) =>
        node.type === "ReturnStatement" &&
        owner(state, node, false) === acquiring &&
        node.start >= resource.node.end &&
        identity(state, node.argument) === resource.handle,
      resource,
      mayExit,
      resource.node,
    )
  )
    return true;

  let entries: Node[] | undefined = [resource.node];
  let synchronous = true;
  for (let candidate: Node = acquiring; isFunctionNode(candidate);) {
    const fn = candidate;
    candidate = owner(state, fn, false);
    const composable = isComposable(state, fn);
    const discarded = discardedCallbackReturn(state, fn);
    if (
      functionBinding(state, fn) &&
      !discarded &&
      (entries
        ? (composable || candidate.type === "Program") &&
          entries.every((entry) => returnsDisposerFrom(fn, entry))
        : composable && returnsDisposerFrom(fn))
    )
      return true;

    if (!isFunctionNode(candidate)) break;
    const uses = acquisitionSites(state, fn, candidate);
    if (!uses?.length || !entries) {
      if (discarded || insideWatcher(state, resource.node)) break;
      entries = undefined;
      continue;
    }
    synchronous &&= entries.every((entry) => runsSynchronously(state, entry, resource));
    const repeated = uses.flatMap((site) => {
      const previous = uses.filter(
        (other) =>
          other.call.end < site.call.end && !exclusiveBranches(state, site.call, other.call),
      );
      return site.watcher || site.loop || previous.length ? [{ ...site, previous }] : [];
    });
    if (
      repeated.length &&
      !releasesBeforeReuse(state, { ...resource, owner: acquiring }) &&
      !releasesAtCalls(candidate)
    ) {
      break;
    }
    synchronous &&= !uses.some((site) => site.watcher);
    entries = uses.map((site) => site.call);

    function releasesAtCalls(caller: FunctionNode): boolean {
      const { handle } = resource;
      return (
        synchronous &&
        !!handle &&
        !state.nodes.some((node) => overwrites(state, node, handle, resource)) &&
        repeated.every(
          ({ call, loop, watcher, previous }) =>
            !watcher &&
            releasedOnPathTo(
              state,
              call,
              loop ?? caller,
              resource,
              (release) =>
                owner(state, release, false) === caller &&
                previous.every((site) => site.call.end <= release.start),
            ),
        )
      );
    }
  }
  return false;

  function returnsDisposerFrom(fn: FunctionNode, entry?: Node): boolean {
    const returnsDisposer = (value: Node | null | undefined) => {
      const functions: (Node | null | undefined)[] =
        value?.type === "ObjectExpression"
          ? value.properties
              .filter((property) => property.type === "Property")
              .map((property) => property.value)
          : [value];
      return functions.some((expression) => {
        const disposer = callback(state, expression);
        return (
          !!disposer &&
          executes(state, disposer.body, (call) => disposesThrough(state, call, resource), resource)
        );
      });
    };
    return fn.body?.type === "BlockStatement"
      ? executes(
          state,
          fn.body,
          (node) =>
            node.type === "ReturnStatement" &&
            owner(state, node, false) === fn &&
            (!entry || node.start >= entry.end) &&
            returnsDisposer(node.argument),
          resource,
          mayExit,
          entry,
        )
      : returnsDisposer(fn.body);
  }
}

function acquisitionSites(state: ResourceState, fn: FunctionNode, caller: FunctionNode) {
  const binding = functionBinding(state, fn);
  if (!binding || exported(state, fn)) return undefined;
  const sites: { call: Node; watcher?: true; loop?: Node }[] = [];
  const watchers = state.watcherCalls.get(fn);
  for (const reference of binding.references) {
    if (reference.init) continue;
    const identifier = scopeNode(reference.identifier);
    const call = parentNode(state, identifier);
    if (call?.type !== "CallExpression" || owner(state, call, false) !== caller) return undefined;
    if (call.callee !== identifier) {
      const callbackArgument = call.arguments.at(vueApi(state, call.callee) === "watch" ? 1 : 0);
      if (callbackArgument !== identifier || !watchers?.includes(call)) return undefined;
      sites.push({ call, watcher: true });
    } else if (callback(state, identifier) !== fn) {
      return undefined;
    } else {
      sites.push({ call, loop: repetitionLoop(state, call, caller) });
    }
  }
  return sites;
}

function repetitionLoop(state: ResourceState, site: Node, caller: FunctionNode): Node | undefined {
  let child = site;
  for (
    let node = parentNode(state, child);
    node && node !== caller;
    child = node, node = parentNode(state, child)
  ) {
    switch (node.type) {
      case "WhileStatement":
      case "DoWhileStatement":
        return node;
      case "ForStatement":
        if (child !== node.init) return node;
        break;
      case "ForInStatement":
      case "ForOfStatement":
        if (child !== node.right) return node;
        break;
    }
  }
  return undefined;
}

export function discardedCallbackReturn(state: ResourceState, functionNode: FunctionNode): boolean {
  return state.nodes.some((node) => {
    if (node.type !== "CallExpression") return false;
    const api = vueApi(state, node.callee);
    const callbackArgument = api === "watch" ? node.arguments.at(1) : node.arguments.at(0);
    if (
      api &&
      (WATCHERS.has(api) || MOUNT_HOOKS.has(api)) &&
      callback(state, callbackArgument) === functionNode
    )
      return true;
    const callee = unwrapExpression(node.callee, RESOURCE_WRAPPERS);
    return (
      callee.type === "MemberExpression" &&
      memberName(callee) === "forEach" &&
      callback(state, node.arguments.at(0)) === functionNode
    );
  });
}

export function cleans(state: ResourceState, resource: Resource): boolean {
  if (
    executes(
      state,
      bodyOf(resource.owner),
      (node) =>
        node.start > resource.node.start &&
        owner(state, node, false) === owner(state, resource.node, false) &&
        disposes(state, node, resource),
      resource,
      mayExit,
      resource.node,
    )
  )
    return true;
  if (isFunctionOwned(resource) && optionsCleanup(state, resource)) return true;
  if (
    !insideWatcher(state, resource.node) &&
    lifecycleCleanup(state, resource.owner, resource, resource.node)
  )
    return true;
  if (helperCleanup(state, resource)) return true;
  if (!resource.event || insideWatcher(state, resource.node)) return false;
  for (
    let scope: Node | undefined = owner(state, resource.owner, false);
    scope !== resource.owner && scope;
    scope = isFunctionNode(scope) ? owner(state, scope, false) : undefined
  ) {
    if (lifecycleCleanup(state, scope, resource, entryInScope(state, resource.node, scope)))
      return true;
  }
  return sharedListenerCleanup(state, resource);
}

// `function start() { stop(); timer = setInterval(...) }` with `onBeforeUnmount(stop)`: a local
// helper that reuses one outer handle releases it before every reassignment, and teardown
// releases the last one, so no run's resource is lost.
function helperCleanup(state: ResourceState, resource: Resource): boolean {
  return (
    !resource.event &&
    isFunctionOwned(resource) &&
    !state.watchers.has(resource.owner) &&
    !insideWatcher(state, resource.node) &&
    owner(state, resource.node, false) === resource.owner &&
    releasesBeforeReuse(state, resource) &&
    releasedOnTeardown(state, resource)
  );
}

function optionsCleanup(state: ResourceState, resource: FunctionOwned): boolean {
  const option = componentOption(state, resource.owner);
  if (!option || !OPTIONS_ACQUIRE.has(option.name)) return false;
  if (!acquiresOnlyOnClient(state, resource.node) || !runsSynchronously(state, resource.node))
    return false;
  return option.options.properties.some((property) => {
    if (
      property.type !== "Property" ||
      !OPTIONS_CLEANUP.has(propertyName(property) ?? "") ||
      !isFunctionNode(property.value)
    )
      return false;
    return executes(
      state,
      property.value.body,
      (call) => disposes(state, call, resource),
      resource,
    );
  });
}

export function lifecycleCleanup(
  state: ResourceState,
  scope: Node,
  resource: Resource,
  reached?: Node,
): boolean {
  if (!acquiresBeforeTeardown(state, resource.node)) return false;
  return (
    executes(state, bodyOf(scope), releasesAtRegistration, resource, mayExit, reached) ||
    state.nodes.some(
      (registration) =>
        releasesAtRegistration(registration) &&
        executes(
          state,
          bodyOf(scope),
          (node) => node === registration,
          resource,
          mayExit,
          reached,
          registration,
        ),
    )
  );

  function releasesAtRegistration(node: Node): boolean {
    if (!isCleanupRegistration(state, node) || owner(state, node) !== scope) return false;
    if (!runsSynchronously(state, node, resource)) return false;
    const cleanup = callback(state, node.arguments.at(0));
    if (!cleanup) return false;
    if (
      executes(
        state,
        cleanup.body,
        (call) =>
          resource.event ? disposesThrough(state, call, resource) : disposes(state, call, resource),
        resource,
      )
    )
      return true;
    if (unwrapExpression(node.arguments.at(0), RESOURCE_WRAPPERS) !== cleanup) return false;
    const truthyListener = listenerAtTeardown(state, scope, resource, cleanup);
    return (
      !!truthyListener &&
      executes(
        state,
        cleanup.body,
        (call) =>
          call.start < truthyListener.before &&
          owner(state, call, false) === cleanup &&
          disposes(state, call, resource),
        { ...resource, truthyListener },
      )
    );
  }
}

function listenerAtTeardown(
  state: ResourceState,
  scope: Node,
  resource: Resource,
  teardown: FunctionNode,
): ConditionEvidence["truthyListener"] {
  const key = resource.event?.listener;
  if (!key || resource.node.type !== "CallExpression") return undefined;
  const listener = unwrapExpression(resource.node.arguments.at(1), RESOURCE_WRAPPERS);
  const binding = bindingOf(state, listener);
  if (listener?.type !== "Identifier" || binding?.defs.length !== 1) return undefined;
  const declaration = scopeNode(binding.defs[0].node);
  if (
    owner(state, declaration, false) !== scope ||
    (!isFunctionNode(scope) && !state.setupPrograms.has(scope))
  )
    return undefined;
  const acquisition = parentNode(state, resource.node);
  if (acquisition?.type !== "ExpressionStatement") return undefined;
  const block = parentNode(state, acquisition);
  if (block?.type !== "BlockStatement") return undefined;

  let assigned = false;
  let before = teardown.end;
  for (const reference of binding.references) {
    if (!reference.isWrite() || reference.init) continue;
    const identifier = scopeNode(reference.identifier);
    if (owner(state, identifier, false) === teardown) {
      before = Math.min(before, identifier.start);
      continue;
    }
    const write = parentNode(state, identifier);
    const statement = parentNode(state, write);
    if (
      assigned ||
      write?.type !== "AssignmentExpression" ||
      write.operator !== "=" ||
      write.left !== identifier ||
      !isFunctionNode(unwrapExpression(write.right, RESOURCE_WRAPPERS)) ||
      statement?.type !== "ExpressionStatement" ||
      parentNode(state, statement) !== block ||
      statement.end > acquisition.start
    )
      return undefined;
    assigned = true;
  }
  return assigned ? { key, teardown, before } : undefined;
}

export function disposesThrough(
  state: ResourceState,
  node: Node,
  resource: Resource,
  seen = new Set<Node>(),
): boolean {
  if (node.type !== "CallExpression") return false;
  if (disposes(state, node, resource)) return true;
  const helper = callback(state, node.callee, true);
  if (!helper || helper.async || seen.has(helper)) return false;
  const next = new Set(seen).add(helper);
  return executes(
    state,
    helper.body,
    (call) => disposesThrough(state, call, resource, next),
    resource,
  );
}

// Helpers must release on every path through their own body: a `return` inside a helper
// returns to the caller, which still goes on to reuse the handle.
export function releasesThrough(
  state: ResourceState,
  node: Node,
  resource: Resource,
  deferred = false,
  seen = new Set<Node>(),
): boolean {
  if (node.type !== "CallExpression") return false;
  if (releases(state, node, resource)) return !emptiedBefore(state, node, resource);
  const helper = callback(state, node.callee, deferred);
  if (
    !helper ||
    (helper.type !== "ArrowFunctionExpression" && helper.generator) ||
    seen.has(helper)
  )
    return false;
  const next = new Set(seen).add(helper);
  return executes(
    state,
    helper.body,
    (call) =>
      (deferred ||
        (owner(state, call, false) === helper &&
          (!helper.async || !suspendsBefore(state, helper.body, call, resource)))) &&
      releasesThrough(state, call, resource, deferred, next),
    resource,
  );
}
