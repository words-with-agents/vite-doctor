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
  browserApi,
  captureValue,
  children,
  componentOption,
  identity,
  listenerTarget,
  OPTIONS_CLEANUP,
  owner,
  type Resource,
  type ResourceState,
  RESOURCE_WRAPPERS,
} from "./state.js";
import { within } from "./control-flow.js";
import { isCleanupRegistration } from "./watchers.js";

/**
 * Where code that releases the resource's handle runs, without proving that it releases every
 * acquisition: `teardown` for a lifecycle hook, `self` for one of the listeners acquired with it or
 * a disposer a function around it returns.
 */
export function releasePath(
  state: ResourceState,
  resource: Resource,
): "teardown" | "self" | undefined {
  const handles = handleKeys(state, resource);
  const signals = abortSignals(state, resource);
  const releases = (call: Node) => releasesLoosely(state, call, resource, handles, signals);
  if (teardownCallbacks(state).some((fn) => reaches(state, fn, releases))) return "teardown";
  if (selfCallbacks(state, resource).some((fn) => reaches(state, fn, releases))) return "self";
  return undefined;
}

function teardownCallbacks(state: ResourceState): FunctionNode[] {
  const found: FunctionNode[] = [];
  for (const node of state.nodes) {
    if (isCleanupRegistration(state, node)) found.push(...functionsOf(state, node.arguments.at(0)));
    else if (
      node.type === "Property" &&
      isFunctionNode(node.value) &&
      OPTIONS_CLEANUP.has(propertyName(node) ?? "") &&
      componentOption(state, node.value)
    )
      found.push(node.value);
  }
  return found;
}

// A listener that removes itself without acquiring another one, or a disposer returned as the
// function's value, as in `return () => clearInterval(timer)`.
function selfCallbacks(state: ResourceState, resource: Resource): FunctionNode[] {
  const found: FunctionNode[] = [];
  const scope = owner(state, resource.node, false);
  if (resource.event)
    for (const other of state.resources)
      if (other.event && owner(state, other.node, false) === scope)
        found.push(
          ...functionsOf(state, other.node.arguments.at(1)).filter(
            (listener) => !state.resources.some((acquired) => within(acquired.node, listener)),
          ),
        );
  for (let fn: Node = scope; isFunctionNode(fn); fn = owner(state, fn, false)) {
    for (const node of state.nodes)
      if (node.type === "ReturnStatement" && owner(state, node, false) === fn)
        found.push(...functionsOf(state, node.argument));
    if (fn.body?.type !== "BlockStatement") found.push(...functionsOf(state, fn.body));
  }
  return found;
}

/** Every function an expression may name, following each write to a variable. */
function functionsOf(
  state: ResourceState,
  expression: Node | null | undefined,
  seen = new Set<Node>(),
): FunctionNode[] {
  const node = unwrapExpression(expression, RESOURCE_WRAPPERS);
  if (isFunctionNode(node)) return [node];
  if (node?.type !== "Identifier") return [];
  const variable = state.bindings.get(node);
  if (!variable) return [];
  const found: FunctionNode[] = [];
  for (const definition of variable.defs) {
    const declared = scopeNode(definition.node);
    if (definition.type === "FunctionName" && isFunctionNode(declared)) found.push(declared);
  }
  for (const reference of variable.references) {
    const written = reference.writeExpr && scopeNode(reference.writeExpr);
    if (!written || seen.has(written)) continue;
    seen.add(written);
    found.push(...functionsOf(state, written, seen));
  }
  return found;
}

/** Whether a call the function makes, directly or through the functions it calls, releases. */
function reaches(
  state: ResourceState,
  fn: FunctionNode,
  releases: (call: Node) => boolean,
  seen = new Set<Node>(),
): boolean {
  if (seen.has(fn)) return false;
  seen.add(fn);
  const visit = (node: Node): boolean =>
    (node.type === "CallExpression" &&
      (releases(node) ||
        functionsOf(state, node.callee).some((callee) =>
          reaches(state, callee, releases, seen),
        ))) ||
    children(node).some(visit);
  return children(fn).some(visit);
}

/** The handle and every variable or property it is copied to. */
function handleKeys(state: ResourceState, resource: Resource): Set<string> {
  const keys = new Set<string>();
  if (!resource.handle) return keys;
  keys.add(resource.handle);
  const copies: Array<[string, string]> = [];
  for (const node of state.nodes) {
    const [target, value] =
      node.type === "AssignmentExpression"
        ? [node.left, node.right]
        : node.type === "VariableDeclarator"
          ? [node.id, node.init]
          : [];
    const key = identity(state, value);
    const copy = identity(state, target);
    if (key && copy) copies.push([key, copy]);
  }
  // A teardown can read the handle back from a copy declared earlier in the file.
  for (let size = 0; size !== keys.size;) {
    size = keys.size;
    for (const [key, copy] of copies) if (keys.has(key)) keys.add(copy);
  }
  return keys;
}

/** The controllers whose `abort()` removes the listener: `{ signal: controller.signal }`. */
function abortSignals(state: ResourceState, resource: Resource): Set<string> {
  const keys = new Set<string>();
  const options = unwrapExpression(resource.node.arguments.at(2), RESOURCE_WRAPPERS);
  if (!resource.event || options?.type !== "ObjectExpression") return keys;
  for (const property of options.properties) {
    if (property.type !== "Property" || propertyName(property) !== "signal") continue;
    const signal = unwrapExpression(property.value, RESOURCE_WRAPPERS);
    const controller =
      signal.type === "MemberExpression" && memberName(signal) === "signal"
        ? identity(state, signal.object)
        : undefined;
    if (controller) keys.add(controller);
  }
  return keys;
}

function releasesLoosely(
  state: ResourceState,
  node: Node,
  resource: Resource,
  handles: Set<string>,
  signals: Set<string>,
): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = unwrapExpression(node.callee, RESOURCE_WRAPPERS);
  const method = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  const receiver = callee.type === "MemberExpression" ? identity(state, callee.object) : undefined;
  if (resource.event) {
    const { event } = resource;
    if (method === "abort" && receiver && signals.has(receiver)) return true;
    const capture = captureValue(node.arguments.at(2));
    return (
      (browserApi(state, callee) === "removeEventListener" || method === "removeEventListener") &&
      event.target !== undefined &&
      listenerTarget(state, callee) === event.target &&
      event.type !== undefined &&
      identity(state, node.arguments.at(0)) === event.type &&
      event.listener !== undefined &&
      identity(state, node.arguments.at(1)) === event.listener &&
      (capture === undefined || event.capture === undefined || capture === event.capture)
    );
  }
  if (resource.kind === "interval" || resource.kind === "timeout") {
    const key = identity(state, node.arguments.at(0));
    return (
      ["clearInterval", "clearTimeout"].includes(browserApi(state, callee) ?? "") &&
      !!key &&
      handles.has(key)
    );
  }
  const methods = resource.kind === "observer" ? ["disconnect", "unobserve"] : ["close"];
  return !!method && methods.includes(method) && !!receiver && handles.has(receiver);
}
