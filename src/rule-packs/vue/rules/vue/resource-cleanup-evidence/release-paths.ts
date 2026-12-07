import {
  type FunctionNode,
  isFunctionNode,
  isNullish,
  type Node,
  type NodeOf,
  memberName,
  propertyName,
  scopeNode,
  unwrapExpression,
} from "../../../../../core/ast.js";
import {
  bindingOf,
  bodyOf,
  browserApi,
  callback,
  captureValue,
  children,
  componentOption,
  type ConditionEvidence,
  identity,
  listenerTarget,
  OPTIONS_CLEANUP,
  owner,
  parentNode,
  type Resource,
  type ResourceState,
  RESOURCE_WRAPPERS,
} from "./state.js";
import {
  acquiresOnlyOnClient,
  exclusiveBranches,
  executes,
  mayExecute,
  mayReachInScope,
  maySkipFollowingStatement,
  within,
} from "./control-flow.js";
import { discardedCallbackReturn, disposes } from "./cleanup.js";
import {
  activeVueScope,
  entryInScope,
  teardownScopeKind,
  watcherTeardownScope,
} from "./vue-owner.js";
import { insideWatcher, isCleanupRegistration } from "./watchers.js";

/**
 * A possible release in teardown is diagnostic context only. Self-release suppresses the warning
 * only when acquisition reaches the cleanup registration or return and the callback releases the
 * acquired value.
 */
export function releasePath(
  state: ResourceState,
  resource: Resource,
  surface: "lifecycle" | "watcher" = "lifecycle",
): "teardown" | "self" | undefined {
  if (hasSelfRelease(state, resource)) return "self";
  const handles =
    surface === "watcher" ? watcherHandleKeys(state, resource) : handleKeys(state, resource);
  const signals = abortSignals(state, resource);
  if (handles instanceof Map && overwritesOnEachIteration(state, resource, handles))
    return undefined;
  const teardown =
    surface === "watcher"
      ? watcherTeardownCallbacks(state, resource)
      : lifecycleTeardownCallbacks(state, resource);
  const evidence = surface === "watcher" ? { node: resource.node } : undefined;
  if (
    teardown.some(({ fn, registration }) =>
      reaches(
        state,
        fn,
        registration,
        (call) => possiblyReleases(state, call, resource, handles, signals),
        evidence,
      ),
    )
  )
    return "teardown";
  return undefined;
}

function lifecycleTeardownCallbacks(state: ResourceState, resource: Resource) {
  const scope = activeVueScope(state, resource.node);
  const component = activeVueScope(state, resource.node, "component");
  const options = componentOption(state, resource.owner)?.options;
  return teardownCallbacks(
    state,
    (node) => {
      const registrationScope = activeVueScope(state, node);
      if (
        scope &&
        registrationScope &&
        scope !== registrationScope &&
        !entryInScope(state, resource.node, registrationScope) &&
        !entryInScope(state, node, scope) &&
        (!component || component !== activeVueScope(state, node, "component"))
      )
        return false;
      return mayExecute(
        state,
        bodyOf(owner(state, node, false)),
        (candidate) => candidate === node,
      );
    },
    (fn) => {
      const component = componentOption(state, fn);
      return !!component && (!options || component.options === options);
    },
  );
}

function watcherTeardownCallbacks(state: ResourceState, resource: Resource) {
  if (
    state.ctx.project.framework === "nuxt" &&
    state.ctx.project.nuxt?.ssr !== false &&
    !acquiresOnlyOnClient(state, resource.node)
  )
    return [];
  const calls = state.watcherCalls.get(resource.owner) ?? [];
  if (!calls.length) return [];
  const evidence = { node: resource.node };
  const options = calls.map((call) => componentOption(state, owner(state, call, false))?.options);
  const scopes = new Map<ReturnType<typeof teardownScopeKind>, (Node | undefined)[]>();
  return teardownCallbacks(
    state,
    (registration) => {
      if (insideWatcher(state, registration)) return false;
      const kind = teardownScopeKind(state, registration);
      const scope = watcherTeardownScope(state, registration, evidence, kind);
      if (!scope) return false;
      let candidates = scopes.get(kind);
      if (!candidates) {
        candidates = calls.map((call) => watcherTeardownScope(state, call, evidence, kind));
        scopes.set(kind, candidates);
      }
      return candidates.every((candidate) => candidate === scope);
    },
    (fn) => {
      const component = componentOption(state, fn);
      return !!component && options.every((candidate) => candidate === component.options);
    },
  );
}

function teardownCallbacks(
  state: ResourceState,
  canRegister: (node: NodeOf<"CallExpression">) => boolean,
  ownsOption: (fn: FunctionNode) => boolean,
) {
  const found: Array<{ fn: FunctionNode; registration: Node }> = [];
  for (const node of state.nodes) {
    if (isCleanupRegistration(state, node) && canRegister(node)) {
      for (const fn of functionsOf(state, node.arguments.at(0), node))
        found.push({ fn, registration: node });
    } else if (
      node.type === "Property" &&
      isFunctionNode(node.value) &&
      OPTIONS_CLEANUP.has(propertyName(node) ?? "") &&
      ownsOption(node.value)
    )
      found.push({ fn: node.value, registration: node });
  }
  return found;
}

function watcherHandleKeys(state: ResourceState, resource: Resource): Set<string> {
  const keys = new Set<string>();
  if (!resource.handle) return keys;
  keys.add(resource.handle);
  const acquisition = straightLineSite(state, resource.node);
  for (const node of state.nodes) {
    if (
      node.start < resource.node.end ||
      owner(state, node, false) !== resource.owner ||
      exclusiveBranches(state, node, resource.node)
    )
      continue;
    const [target, value] =
      node.type === "AssignmentExpression"
        ? [node.left, node.operator === "=" ? node.right : undefined]
        : node.type === "VariableDeclarator"
          ? [node.id, node.init]
          : node.type === "UpdateExpression"
            ? [node.argument, undefined]
            : [];
    const key = identity(state, target);
    if (!key) continue;
    const source = identity(state, value);
    if (source && keys.has(source) && mayReachInScope(state, node, { node: resource.node })) {
      keys.add(key);
      continue;
    }
    const write = acquisition && straightLineSite(state, node);
    if (
      acquisition &&
      write?.block === acquisition.block &&
      follows(state, acquisition.block, acquisition.statement, write.statement)
    )
      keys.delete(key);
  }
  return keys;
}

function hasSelfRelease(state: ResourceState, resource: Resource): boolean {
  const site = straightLineSite(state, resource.node);
  if (!site) return false;
  const scope = owner(state, resource.node, false);
  const { block, statement } = site;
  const clears = (node: NodeOf<"CallExpression">) => provesRelease(state, resource, scope, node);

  if (resource.event) {
    for (const other of state.resources) {
      if (!other.event) continue;
      const registration = straightLineSite(state, other.node);
      if (registration?.block !== block) continue;
      if (other !== resource && !follows(state, block, statement, registration.statement)) continue;
      const listener = callback(state, other.node.arguments.at(1), true);
      if (
        listener &&
        !state.resources.some((acquired) => within(acquired.node, listener)) &&
        necessarilyReleases(state, listener, clears)
      )
        return true;
    }
  }

  if (!isFunctionNode(scope) || discardedCallbackReturn(state, scope)) return false;
  for (
    let parent = parentNode(state, block);
    parent !== scope;
    parent = parentNode(state, parent)
  ) {
    if (!parent || (parent.type === "TryStatement" && parent.finalizer)) return false;
  }
  if (
    state.resources.some(
      ({ node, event }) => callback(state, node.arguments.at(event ? 1 : 0)) === scope,
    )
  )
    return false;
  return block.body.some((node) => {
    if (node.type !== "ReturnStatement" || !follows(state, block, statement, node)) return false;
    const disposer = callback(state, node.argument, true);
    return !!disposer && necessarilyReleases(state, disposer, clears);
  });
}

type StatementBlock = NodeOf<"BlockStatement"> | NodeOf<"Program">;

function statementInBlock(state: ResourceState, node: Node, block: StatementBlock) {
  for (
    let child = node, parent = parentNode(state, child);
    parent && !isFunctionNode(parent);
    child = parent, parent = parentNode(state, child)
  ) {
    if (parent === block) return child;
  }
  return undefined;
}

function straightLineSite(state: ResourceState, node: Node) {
  if (node.type === "CallExpression" && node.optional) return undefined;
  for (
    let child = node, parent = parentNode(state, child);
    parent;
    child = parent, parent = parentNode(state, child)
  ) {
    if (parent.type === "Program" || parent.type === "BlockStatement")
      return { block: parent, statement: child };
    if (
      parent.type === "ExpressionStatement" ||
      (parent.type === "VariableDeclarator" && parent.init === child) ||
      (parent.type === "VariableDeclaration" && parent.declarations.length === 1) ||
      (parent.type === "AssignmentExpression" &&
        parent.operator === "=" &&
        parent.right === child) ||
      (parent.type !== "ChainExpression" && unwrapExpression(parent, RESOURCE_WRAPPERS) === node)
    )
      continue;
    return undefined;
  }
  return undefined;
}

function overwritesOnEachIteration(
  state: ResourceState,
  resource: Resource,
  handles: Map<string, Node>,
) {
  if (resource.event || !resource.handle || handles.size !== 1) return false;
  const site = straightLineSite(state, resource.node);
  if (site?.block.type !== "BlockStatement" || site.block.body.length !== 1) return false;
  const loop = parentNode(state, site.block);
  return (
    loop?.type === "ForOfStatement" &&
    loop.body === site.block &&
    loop.right.type === "ArrayExpression" &&
    loop.right.elements.filter((element) => element?.type !== "SpreadElement").length > 1 &&
    site.statement.type === "ExpressionStatement" &&
    site.statement.expression.type === "AssignmentExpression"
  );
}

function follows(state: ResourceState, block: StatementBlock, first: Node, next: Node): boolean {
  return (
    first.end <= next.start &&
    !block.body.some(
      (node) =>
        node.start >= first.end &&
        node.end <= next.start &&
        (maySkipFollowingStatement(state, node) || interrupts(node)),
    )
  );
}

function interrupts(node: Node): boolean {
  return (
    !isFunctionNode(node) &&
    (node.type === "AwaitExpression" ||
      node.type === "YieldExpression" ||
      children(node).some(interrupts))
  );
}

function necessarilyReleases(
  state: ResourceState,
  fn: FunctionNode,
  releases: (call: NodeOf<"CallExpression">) => boolean,
  seen = new Set<FunctionNode>(),
): boolean {
  if (fn.async || isGenerator(fn) || seen.has(fn)) return false;
  const next = new Set(seen).add(fn);
  return executes(state, fn.body, (node) => {
    if (node.type !== "CallExpression" || node.optional) return false;
    for (let parent = parentNode(state, node); parent !== fn; parent = parentNode(state, parent)) {
      if (
        !parent ||
        isFunctionNode(parent) ||
        parent.type === "ChainExpression" ||
        parent.type === "DoWhileStatement" ||
        parent.type === "ClassBody"
      )
        return false;
    }
    if (releases(node)) return true;
    const helper = callback(state, node.callee, true);
    return !!helper && necessarilyReleases(state, helper, releases, next);
  });
}

function isGenerator(fn: FunctionNode): boolean {
  return fn.type !== "ArrowFunctionExpression" && fn.generator;
}

function provesRelease(
  state: ResourceState,
  resource: Resource,
  scope: Node,
  node: NodeOf<"CallExpression">,
): boolean {
  const callee = unwrapExpression(node.callee, RESOURCE_WRAPPERS);
  if (resource.event) {
    if (callee.type === "MemberExpression" && memberName(callee) === "abort") {
      const controller = abortController(resource);
      return (
        !!controller &&
        stableValue(state, controller) &&
        identity(state, controller) === identity(state, callee.object)
      );
    }
    const registration = unwrapExpression(resource.node.callee, RESOURCE_WRAPPERS);
    return (
      (!!browserApi(state, registration) ||
        (registration.type === "MemberExpression" && stableValue(state, registration.object))) &&
      stableValue(state, resource.node.arguments.at(0)) &&
      stableValue(state, resource.node.arguments.at(1)) &&
      disposes(state, node, resource)
    );
  }

  const handle =
    resource.kind === "interval" || resource.kind === "timeout"
      ? node.arguments.at(0)
      : callee.type === "MemberExpression"
        ? callee.object
        : undefined;
  const acquisition = straightLineSite(state, resource.node);
  if (!acquisition || !resource.handle) return false;
  const stored = acquisition.statement;
  const source =
    stored.type === "VariableDeclaration"
      ? stored.declarations.at(0)?.id
      : stored.type === "ExpressionStatement" && stored.expression.type === "AssignmentExpression"
        ? stored.expression.left
        : undefined;
  const variable = bindingOf(state, source);
  if (
    source?.type !== "Identifier" ||
    !variable ||
    !variable.defs.some(
      (def) => def.type === "Variable" && owner(state, scopeNode(def.node), false) === scope,
    ) ||
    !stableValue(state, source, resource.node)
  )
    return false;
  if (disposes(state, node, resource)) return true;

  const copy = bindingOf(state, unwrapExpression(handle, RESOURCE_WRAPPERS));
  if (!copy || !stableValue(state, handle)) return false;
  const key = identity(state, handle);
  return copy.defs.some((def) => {
    if (def.type !== "Variable") return false;
    const declaration = scopeNode(def.node);
    if (
      declaration.type !== "VariableDeclarator" ||
      identity(state, declaration.init) !== resource.handle
    )
      return false;
    const site = straightLineSite(state, declaration);
    return (
      !!key &&
      site?.block === acquisition.block &&
      follows(state, site.block, stored, site.statement) &&
      owner(state, node, false).start > site.statement.end &&
      disposes(state, node, { ...resource, handle: key })
    );
  });
}

function stableValue(state: ResourceState, expression: Node | null | undefined, write?: Node) {
  const node = unwrapExpression(expression, RESOURCE_WRAPPERS);
  if (node?.type === "Literal") return true;
  if (node?.type !== "Identifier") return false;
  const variable = bindingOf(state, node);
  const definition = variable?.defs.at(0);
  return (
    !!variable &&
    variable.defs.length === 1 &&
    definition?.type !== "ImportBinding" &&
    !(
      definition?.type === "Variable" && repeatsVarInitialization(state, scopeNode(definition.node))
    ) &&
    variable.references.every(
      (reference) =>
        !reference.isWrite() ||
        reference.init ||
        (!!write && unwrapExpression(scopeNode(reference.writeExpr), RESOURCE_WRAPPERS) === write),
    )
  );
}

function repeatsVarInitialization(state: ResourceState, declarator: Node): boolean {
  const declaration = parentNode(state, declarator);
  if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "var") return false;
  for (
    let child: Node = declaration, parent = parentNode(state, child);
    parent && !isFunctionNode(parent);
    child = parent, parent = parentNode(state, child)
  ) {
    if (
      ((parent.type === "ForInStatement" || parent.type === "ForOfStatement") &&
        (parent.left === child || parent.body === child)) ||
      ((parent.type === "ForStatement" ||
        parent.type === "WhileStatement" ||
        parent.type === "DoWhileStatement") &&
        parent.body === child)
    )
      return true;
  }
  return false;
}

function abortController(resource: Resource): Node | undefined {
  const options = unwrapExpression(resource.node.arguments.at(2), RESOURCE_WRAPPERS);
  if (options?.type !== "ObjectExpression") return undefined;
  if (
    options.properties.some(
      (property) =>
        property.type !== "Property" || (property.computed && property.key.type !== "Literal"),
    )
  )
    return undefined;
  const property = options.properties.findLast(
    (entry) => entry.type === "Property" && propertyName(entry) === "signal",
  );
  if (property?.type !== "Property" || property.kind !== "init") return undefined;
  const signal = unwrapExpression(property.value, RESOURCE_WRAPPERS);
  return signal.type === "MemberExpression" && memberName(signal) === "signal"
    ? signal.object
    : undefined;
}

/** Every function an expression may name, following each write to a variable. */
function functionsOf(
  state: ResourceState,
  expression: Node | null | undefined,
  at: Node,
  deferred = false,
  seen = new Set<Node>(),
): FunctionNode[] {
  const node = unwrapExpression(expression, RESOURCE_WRAPPERS);
  if (isFunctionNode(node)) return [node];
  if (node?.type !== "Identifier") return [];
  const variable = state.bindings.get(node);
  if (!variable) return [];
  const writes = variable.references.flatMap((reference) =>
    reference.isWrite() && reference.writeExpr ? [scopeNode(reference.writeExpr)] : [],
  );
  const site = straightLineSite(state, at);
  const inBlock = (write: Node) => {
    const written = straightLineSite(state, write);
    return !!site && written?.block === site.block && written.statement !== site.statement;
  };
  const latest = writes
    .filter((write) => {
      const written = straightLineSite(state, write);
      return (
        !!site &&
        written?.block === site.block &&
        (follows(state, site.block, written.statement, site.statement) ||
          (deferred && follows(state, site.block, site.statement, written.statement)))
      );
    })
    .sort((left, right) => left.start - right.start)
    .at(-1);
  const possibleWrites = writes.filter(
    (write) => deferred || !inBlock(write) || write.end < at.start,
  );
  const found: FunctionNode[] = [];
  if (!latest) {
    for (const definition of variable.defs) {
      const declared = scopeNode(definition.node);
      if (definition.type === "FunctionName" && isFunctionNode(declared)) found.push(declared);
    }
  }
  for (const written of possibleWrites) {
    if (seen.has(written) || (latest && inBlock(written) && written.end <= latest.start)) continue;
    seen.add(written);
    found.push(...functionsOf(state, written, written, false, seen));
  }
  return found;
}

/** Whether a call the function makes, directly or through the functions it calls, releases. */
function reaches(
  state: ResourceState,
  fn: FunctionNode,
  registration: Node,
  releases: (call: Node) => boolean,
  evidence?: ConditionEvidence,
  seen = new Set<Node>(),
): boolean {
  if (isGenerator(fn) || seen.has(fn)) return false;
  const next = new Set(seen).add(fn);
  return mayExecute(
    state,
    fn.body,
    (node) =>
      node.type === "CallExpression" &&
      (!evidence || mayReachInScope(state, node, evidence)) &&
      (releases(node) ||
        functionsOf(state, node.callee, registration, true).some((callee) =>
          reaches(state, callee, registration, releases, evidence, next),
        )),
  );
}

/** The handle and every variable or property it is copied to. */
function handleKeys(state: ResourceState, resource: Resource): Map<string, Node> {
  const keys = new Map<string, Node>();
  if (!resource.handle) return keys;
  keys.set(resource.handle, resource.node);
  const copies: Array<{ key: string; copy: string; node: Node }> = [];
  for (const node of state.nodes) {
    const [target, value] =
      node.type === "AssignmentExpression"
        ? [node.left, node.right]
        : node.type === "VariableDeclarator"
          ? [node.id, node.init]
          : [];
    const key = identity(state, value);
    const copy = identity(state, target);
    if (key && copy && value) copies.push({ key, copy, node: value });
  }
  // A teardown can read the handle back from a copy declared earlier in the file.
  for (let size = 0; size !== keys.size;) {
    size = keys.size;
    for (const { key, copy, node } of copies) {
      const source = keys.get(key);
      const previous = keys.get(copy);
      if (!source || (previous && !losesValue(state, copy, previous, node))) continue;
      const from = straightLineSite(state, source);
      const to = straightLineSite(state, node);
      if (from && from.block === to?.block && source.end > node.start) continue;
      if (!losesValue(state, key, source, node)) keys.set(copy, node);
    }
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

function losesValue(state: ResourceState, key: string, acquired: Node, release: Node): boolean {
  const acquisitionOwner = owner(state, acquired, false);
  const disposalOwner = owner(state, release, false);
  const writes = state.nodes.filter((node): node is NodeOf<"AssignmentExpression"> => {
    if (node.type !== "AssignmentExpression" || node.operator !== "=") return false;
    const written = identity(state, node.left);
    return written !== undefined && (written === key || key.startsWith(`${written}[`));
  });
  return writes.some((write) => {
    const value = unwrapExpression(write.right, RESOURCE_WRAPPERS);
    if (
      !isNullish(value, (id) => !bindingOf(state, id)) &&
      !isFunctionNode(value) &&
      !state.resources.some((resource) => resource.node === value) &&
      !["Literal", "ObjectExpression", "ArrayExpression", "NewExpression"].includes(value.type)
    )
      return false;
    const site = straightLineSite(state, write);
    if (!site) return false;
    const writeOwner = owner(state, write, false);
    const acquisition = statementInBlock(state, acquired, site.block);
    const disposal = statementInBlock(state, release, site.block);
    const afterAcquisition =
      acquisition &&
      follows(state, site.block, acquisition, site.statement) &&
      !maySkipFollowingStatement(state, acquisition, acquired);
    const beforeDisposal = disposal && follows(state, site.block, site.statement, disposal);
    return (
      ((afterAcquisition && (beforeDisposal || writeOwner !== disposalOwner)) ||
        (beforeDisposal && writeOwner !== acquisitionOwner)) &&
      !writes.some(
        (other) =>
          other !== write &&
          other.end > write.end &&
          (owner(state, other, false) !== disposalOwner || other.end < release.start),
      )
    );
  });
}

function possiblyReleases(
  state: ResourceState,
  node: Node,
  resource: Resource,
  handles: Map<string, Node> | Set<string>,
  signals: Set<string>,
): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = unwrapExpression(node.callee, RESOURCE_WRAPPERS);
  const method = callee.type === "MemberExpression" ? memberName(callee) : undefined;
  const receiver = callee.type === "MemberExpression" ? identity(state, callee.object) : undefined;
  const stillHolds = (key: string) =>
    handles instanceof Set || !losesValue(state, key, resource.node, node);
  const holdsHandle = (key: string | undefined) => {
    if (!key) return false;
    if (handles instanceof Set) return handles.has(key);
    const stored = handles.get(key);
    return !!stored && !losesValue(state, key, stored, node);
  };
  if (resource.event) {
    const { event } = resource;
    if (method === "abort" && receiver && signals.has(receiver) && stillHolds(receiver))
      return true;
    const capture = captureValue(node.arguments.at(2));
    return (
      (browserApi(state, callee) === "removeEventListener" || method === "removeEventListener") &&
      event.target !== undefined &&
      listenerTarget(state, callee) === event.target &&
      event.type !== undefined &&
      identity(state, node.arguments.at(0)) === event.type &&
      event.listener !== undefined &&
      identity(state, node.arguments.at(1)) === event.listener &&
      [event.target, event.type, event.listener].every(stillHolds) &&
      (capture === undefined || event.capture === undefined || capture === event.capture)
    );
  }
  if (resource.kind === "interval" || resource.kind === "timeout") {
    const key = identity(state, node.arguments.at(0));
    return (
      ["clearInterval", "clearTimeout"].includes(browserApi(state, callee) ?? "") &&
      holdsHandle(key)
    );
  }
  const methods = resource.kind === "observer" ? ["disconnect", "unobserve"] : ["close"];
  return !!method && methods.includes(method) && holdsHandle(receiver);
}
