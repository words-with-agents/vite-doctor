import {
  isFunctionNode,
  isNullish,
  memberName,
  propertyName,
  scopeNode,
  unwrapExpression,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { isClientGuardedExecution } from "../../../../../core/internal/doctor-helpers/guard-context.js";
import {
  type Acquisition,
  bodyOf,
  bindingOf,
  browserApi,
  callback,
  children,
  componentOption,
  type ConditionEvidence,
  exported,
  functionBinding,
  identity,
  isComponentSetup,
  isImportMeta,
  MOUNT_HOOKS,
  owner,
  parentNode,
  type ResourceState,
  RESOURCE_WRAPPERS,
  vueApi,
} from "./state.js";
import { callSites, isComposable, isScopeHook } from "./vue-owner.js";

type ExitCheck = (
  state: ResourceState,
  node: Node | null | undefined,
  resource?: ConditionEvidence,
  reached?: Node,
) => boolean;

function conditionValue(
  state: ResourceState,
  expression: Node | null | undefined,
  resource?: ConditionEvidence,
  registration?: Node,
): boolean | undefined {
  const node = unwrapExpression(expression, RESOURCE_WRAPPERS);
  if (node?.type === "Literal") return Boolean(node.value);
  if (
    node?.type === "CallExpression" &&
    registration &&
    activeScopeProbe(state, node, registration)
  )
    return true;
  const clientValue = clientFlagValue(state, node);
  if (resource && clientValue !== undefined && acquiresOnlyOnClient(state, resource.node))
    return clientValue;
  if (node?.type === "UnaryExpression" && node.operator === "!") {
    const value = conditionValue(state, node.argument, resource, registration);
    return value === undefined ? undefined : !value;
  }
  const key = identity(state, node);
  if (key !== undefined && (key === resource?.handle || key === resource?.event?.target))
    return true;
  const listener = resource?.truthyListener;
  if (
    node?.type === "Identifier" &&
    listener &&
    key === listener.key &&
    node.start < listener.before &&
    owner(state, node, false) === listener.teardown
  )
    return true;
  if (resource?.handle && node?.type === "BinaryExpression") {
    const sides = [node.left, node.right];
    const nullish = sides.some((side) =>
      isNullish(unwrapExpression(side, RESOURCE_WRAPPERS), (id) => !bindingOf(state, id)),
    );
    if (nullish && sides.some((side) => identity(state, side) === resource.handle)) {
      if (node.operator === "!==" || node.operator === "!=") return true;
      if (node.operator === "===" || node.operator === "==") return false;
    }
  }
  return undefined;
}

export function mayReachInScope(state: ResourceState, node: Node, evidence: ConditionEvidence) {
  for (
    let child = node, parent = parentNode(state, child);
    parent && !isFunctionNode(parent);
    child = parent, parent = parentNode(state, child)
  ) {
    if (parent.type === "IfStatement" || parent.type === "ConditionalExpression") {
      const value = conditionValue(state, parent.test, evidence);
      if (
        (value === false && child === parent.consequent) ||
        (value === true && child === parent.alternate)
      )
        return false;
    }
    if (parent.type === "LogicalExpression" && child === parent.right) {
      const value = conditionValue(state, parent.left, evidence);
      if (
        (parent.operator === "&&" && value === false) ||
        (parent.operator === "||" && value === true)
      )
        return false;
    }
    if (parent.type === "BlockStatement" || parent.type === "Program") {
      if (
        parent.body.some(
          (statement) => statement.end <= child.start && alwaysExits(state, statement, evidence),
        )
      )
        return false;
    }
  }
  return true;
}

function activeScopeProbe(
  state: ResourceState,
  probe: NodeOf<"CallExpression">,
  registration: Node,
): boolean {
  const api = vueApi(state, probe.callee);
  if (api !== "getCurrentScope" && api !== "getCurrentInstance") return false;
  const scope = owner(state, probe, false);
  if (scope !== owner(state, registration, false) || !runsSynchronously(state, probe)) return false;
  if (
    state.setupPrograms.has(scope) ||
    isComponentSetup(state, scope) ||
    isMountCallback(state, scope)
  )
    return true;
  return (
    api === "getCurrentScope" &&
    registration.type === "CallExpression" &&
    vueApi(state, registration.callee) === "onScopeDispose" &&
    isComposable(state, scope)
  );
}

function clientFlagValue(
  state: ResourceState,
  expression: Node | null | undefined,
): boolean | undefined {
  const node = unwrapExpression(expression, RESOURCE_WRAPPERS);
  if (state.ctx.project.framework !== "nuxt" || !node) return undefined;
  if (node.type === "UnaryExpression" && node.operator === "!") {
    const value = clientFlagValue(state, node.argument);
    return value === undefined ? undefined : !value;
  }
  if (node.type !== "MemberExpression") return undefined;
  const object = unwrapExpression(node.object, RESOURCE_WRAPPERS);
  const unboundProcess =
    object.type === "Identifier" && object.name === "process" && !state.bindings.get(object);
  if (isImportMeta(object) ? node.computed : !unboundProcess) return undefined;
  const name = memberName(node);
  return name === "client" ? true : name === "server" ? false : undefined;
}

export function insideClientGuard(state: ResourceState, node: Node): boolean {
  let child = node;
  for (
    let parent = parentNode(state, child);
    parent;
    child = parent, parent = parentNode(state, child)
  ) {
    if (
      ((parent.type === "IfStatement" || parent.type === "ConditionalExpression") &&
        ((parent.consequent === child && clientFlagValue(state, parent.test) === true) ||
          (parent.alternate === child && clientFlagValue(state, parent.test) === false))) ||
      (parent.type === "LogicalExpression" &&
        parent.right === child &&
        ((parent.operator === "&&" && clientFlagValue(state, parent.left) === true) ||
          (parent.operator === "||" && clientFlagValue(state, parent.left) === false)))
    )
      return true;
  }
  return false;
}

export function acquiresOnlyOnClient(state: ResourceState, acquisition: Acquisition): boolean {
  const callee = unwrapExpression(acquisition.callee, RESOURCE_WRAPPERS);
  if (callee.type === "Identifier" && browserApi(state, callee) === "addEventListener") return true;
  if (callee.type === "MemberExpression" && browserApi(state, callee)) {
    const receiver = unwrapExpression(callee.object, RESOURCE_WRAPPERS);
    if (receiver.type === "Identifier" && ["window", "document", "self"].includes(receiver.name))
      return true;
  }
  return runsOnlyOnClient(state, acquisition);
}

function runsOnlyOnClient(state: ResourceState, node: Node, seen = new Set<Node>()): boolean {
  const scope = owner(state, node, false);
  if (isMountCallback(state, scope)) return true;
  const option = componentOption(state, scope);
  if (option?.factory === "createApp" || ["beforeMount", "mounted"].includes(option?.name ?? ""))
    return true;
  if (insideClientGuard(state, node)) return true;
  const calls = state.watcherCalls.get(scope);
  if (calls?.length) {
    if (seen.has(scope)) return false;
    const next = new Set(seen).add(scope);
    // `watch(open, onChange)` is lazy, but a direct `onChange(true)` from setup runs during SSR.
    const direct = (functionBinding(state, scope)?.references ?? []).flatMap((reference) => {
      const identifier = scopeNode(reference.identifier);
      const call = parentNode(state, identifier);
      return call?.type === "CallExpression" && call.callee === identifier ? [call] : [];
    });
    return (
      direct.every((site) => runsOnlyOnClient(state, site, next)) &&
      calls.every((call) => {
        const callOwner = owner(state, call, false);
        return (
          insideClientGuard(state, call) ||
          skipsDuringSsr(state, call) ||
          isMountCallback(state, callOwner) ||
          (state.clientComponent &&
            (state.setupPrograms.has(callOwner) || isComponentSetup(state, callOwner))) ||
          (state.emptyOnServer &&
            vueApi(state, call.callee) === "watch" &&
            call.arguments.at(1) === scope &&
            isClientGuardedExecution(
              node,
              {
                source: state.ctx.file.text,
                nuxt: state.ctx.project.nuxt,
                vueSfc: true,
                emptyOnServer: state.emptyOnServer,
              },
              () => false,
            ))
        );
      })
    );
  }
  // A local helper runs only on the client when every caller does, e.g. a lazy watcher.
  if (!isFunctionNode(scope) || seen.has(scope) || exported(state, scope)) return false;
  if (isScopeHook(state, parentNode(state, scope), scope)) return false;
  const sites = callSites(state, scope);
  const next = new Set(seen).add(scope);
  return (
    !!sites?.length &&
    sites.every(
      (site) =>
        MOUNT_HOOKS.has(vueApi(state, site.callee) ?? "") || runsOnlyOnClient(state, site, next),
    )
  );
}

export function isMountCallback(state: ResourceState, scope: Node): boolean {
  const hook = parentNode(state, scope);
  return isScopeHook(state, hook, scope) && MOUNT_HOOKS.has(vueApi(state, hook.callee) ?? "");
}

function skipsDuringSsr(state: ResourceState, call: NodeOf<"CallExpression">): boolean {
  const api = vueApi(state, call.callee);
  if (api === "watchPostEffect") return true;
  if (api !== "watch") return false;
  const options = unwrapExpression(call.arguments.at(2), RESOURCE_WRAPPERS);
  if (!options) return true;
  return (
    options.type === "ObjectExpression" &&
    options.properties.every((property) => {
      const name = propertyName(property);
      if (property.type !== "Property" || property.computed || name === undefined) return false;
      const value = unwrapExpression(property.value, RESOURCE_WRAPPERS);
      if (name === "immediate") return value.type === "Literal" && !value.value;
      if (name === "flush") return value.type === "Literal" && value.value !== "sync";
      return true;
    })
  );
}

export function mayExit(
  state: ResourceState,
  node: Node | null | undefined,
  resource?: ConditionEvidence,
  reached?: Node,
): boolean {
  return hasExit(state, node, resource, reached);
}

export function maySkipFollowingStatement(
  state: ResourceState,
  statement: Node,
  reached?: Node,
): boolean {
  return hasExit(state, statement, undefined, reached, statement);
}

function hasExit(
  state: ResourceState,
  node: Node | null | undefined,
  resource?: ConditionEvidence,
  reached?: Node,
  statementBoundary?: Node,
  resumesWithin?: Node,
): boolean {
  if (!node || isFunctionNode(node)) return false;
  if (reached && node.end <= reached.start) return false;
  if (node.type === "ReturnStatement") return !resumesWithin;
  if (node.type === "BreakStatement" || node.type === "ContinueStatement") {
    if (!statementBoundary) return false;
    for (
      let parent = parentNode(state, node);
      parent && within(parent, resumesWithin ?? statementBoundary);
      parent = parentNode(state, parent)
    ) {
      if (node.label) {
        if (parent.type === "LabeledStatement" && parent.label.name === node.label.name)
          return !!resumesWithin && !within(parent, statementBoundary);
      } else if (
        parent.type === "ForStatement" ||
        parent.type === "ForInStatement" ||
        parent.type === "ForOfStatement" ||
        parent.type === "WhileStatement" ||
        parent.type === "DoWhileStatement" ||
        (parent.type === "SwitchStatement" && node.type === "BreakStatement")
      ) {
        return !!resumesWithin && !within(parent, statementBoundary);
      }
    }
    return !resumesWithin;
  }
  if (node.type === "ThrowStatement") {
    let child: Node = node;
    for (
      let parent = parentNode(state, child);
      parent && within(parent, resumesWithin ?? statementBoundary);
      child = parent, parent = parentNode(state, child)
    ) {
      if (parent.type === "TryStatement" && parent.block === child && parent.handler)
        return !!resumesWithin && !within(parent, statementBoundary);
    }
    return !resumesWithin;
  }
  const exits = (child: Node | null | undefined) =>
    hasExit(state, child, resource, reached, statementBoundary, resumesWithin);
  if (node.type === "IfStatement") {
    const value = conditionValue(state, node.test, resource);
    if (value !== undefined) return exits(value ? node.consequent : node.alternate);
    if (reached && within(reached, node.consequent)) return exits(node.consequent);
    if (reached && within(reached, node.alternate)) return exits(node.alternate);
  }
  return children(node).some(exits);
}

export function executesBeforeFollowingStatement(
  state: ResourceState,
  statement: Node,
  predicate: (node: Node) => boolean,
  resource: ConditionEvidence,
): boolean {
  return executes(
    state,
    statement,
    predicate,
    resource,
    alwaysExits,
    undefined,
    undefined,
    statement,
  );
}

export function executes(
  state: ResourceState,
  node: Node | null | undefined,
  predicate: (node: Node) => boolean,
  resource?: ConditionEvidence,
  exits: ExitCheck = mayExit,
  reached?: Node,
  registration?: Node,
  beforeFollowing?: Node,
): boolean {
  if (!node || isFunctionNode(node)) return false;
  if (predicate(node)) return true;
  const run = (child: Node | null | undefined) =>
    executes(state, child, predicate, resource, exits, reached, registration, beforeFollowing);
  const canResumeWithoutPassing = (child: Node) =>
    !!beforeFollowing && hasExit(state, child, resource, reached, child, beforeFollowing);
  if (node.type === "BlockStatement" || node.type === "Program") {
    for (const statement of node.body) {
      if (run(statement)) return true;
      const canExit: ExitCheck = reached && statement.end <= reached.start ? alwaysExits : exits;
      if (canExit(state, statement, resource, reached) || canResumeWithoutPassing(statement)) break;
    }
    return false;
  }
  if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
    if (run(node.test)) return true;
    const value = conditionValue(state, node.test, resource, registration);
    if (value !== undefined) return run(value ? node.consequent : node.alternate);
    if (reached && within(reached, node.consequent)) return run(node.consequent);
    if (reached && within(reached, node.alternate)) return run(node.alternate);
    // When only paths that always exit stop the search, a branch that always exits never
    // reaches what follows, so it holds vacuously.
    const holds = (branch: Node | null) =>
      run(branch) ||
      (exits === alwaysExits &&
        !!branch &&
        alwaysExits(state, branch, resource) &&
        !canResumeWithoutPassing(branch));
    return holds(node.consequent) && holds(node.alternate);
  }
  if (node.type === "TryStatement") {
    return run(node.finalizer) || (!!node.handler && run(node.block) && run(node.handler.body));
  }
  if (beforeFollowing && node.type === "DoWhileStatement") {
    return run(node.body) || (!canResumeWithoutPassing(node.body) && run(node.test));
  }
  if (node.type === "LogicalExpression") {
    if (run(node.left)) return true;
    const value = conditionValue(state, node.left, resource, registration);
    if (
      (node.operator === "&&" && value === true) ||
      (node.operator === "||" && value === false) ||
      (reached && within(reached, node.right))
    )
      return run(node.right);
    return false;
  }
  if (
    [
      "WhileStatement",
      "ForStatement",
      "ForInStatement",
      "ForOfStatement",
      "SwitchStatement",
    ].includes(node.type)
  )
    return false;
  if (node.type === "CallExpression" && MOUNT_HOOKS.has(vueApi(state, node.callee) ?? "")) {
    const mounted = callback(state, node.arguments.at(0));
    if (mounted && run(mounted.body)) return true;
  }
  return children(node).some(run);
}

export function mayExecute(
  state: ResourceState,
  node: Node | null | undefined,
  predicate: (node: Node) => boolean,
): boolean {
  if (!node || isFunctionNode(node)) return false;
  if (predicate(node)) return true;
  const visit = (child: Node | null | undefined) => mayExecute(state, child, predicate);
  if (node.type === "BlockStatement" || node.type === "Program") {
    for (const statement of node.body) {
      if (visit(statement)) return true;
      if (
        alwaysExits(state, statement) ||
        statement.type === "BreakStatement" ||
        statement.type === "ContinueStatement"
      )
        break;
    }
    return false;
  }
  if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
    const value = conditionValue(state, node.test);
    return (
      visit(node.test) ||
      (value !== false && visit(node.consequent)) ||
      (value !== true && visit(node.alternate))
    );
  }
  if (node.type === "LogicalExpression") {
    const value = conditionValue(state, node.left);
    return (
      visit(node.left) ||
      ((node.operator === "&&" ? value !== false : node.operator !== "||" || value !== true) &&
        visit(node.right))
    );
  }
  if (node.type === "WhileStatement" || node.type === "ForStatement") {
    if (node.type === "ForStatement" && visit(node.init)) return true;
    if (visit(node.test)) return true;
    if (conditionValue(state, node.test) === false) return false;
  }
  return children(node).some(visit);
}

export function runsSynchronously(
  state: ResourceState,
  node: Node,
  resource?: ConditionEvidence,
): boolean {
  const scope = owner(state, node, false);
  return state.setupPrograms.has(scope) || !suspendsBefore(state, bodyOf(scope), node, resource);
}

export function suspendsBefore(
  state: ResourceState,
  node: Node | null | undefined,
  registration: Node,
  resource?: ConditionEvidence,
): boolean {
  if (!node || isFunctionNode(node) || node.start >= registration.end) return false;
  const containsRegistration = (candidate: Node | null) =>
    !!candidate && candidate.start <= registration.start && candidate.end >= registration.end;
  if (node.type === "AwaitExpression" && !containsRegistration(node)) return true;
  if (node.type === "ForOfStatement" && node.await && !containsRegistration(node.right))
    return true;
  if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
    if (suspendsBefore(state, node.test, registration, resource)) return true;
    if (containsRegistration(node.test)) return false;
    for (const branch of [node.consequent, node.alternate]) {
      if (containsRegistration(branch))
        return suspendsBefore(state, branch, registration, resource);
    }
    const value = conditionValue(state, node.test, resource);
    if (value !== undefined)
      return suspendsBefore(
        state,
        value ? node.consequent : node.alternate,
        registration,
        resource,
      );
    return (
      suspendsBefore(state, node.consequent, registration, resource) ||
      suspendsBefore(state, node.alternate, registration, resource)
    );
  }
  if (node.type === "BlockStatement") {
    for (const statement of node.body) {
      if (suspendsBefore(state, statement, registration, resource)) return true;
      if (
        containsRegistration(statement) ||
        executes(
          state,
          statement,
          (candidate) =>
            candidate.type === "ReturnStatement" || candidate.type === "ThrowStatement",
          resource,
        )
      )
        break;
    }
    return false;
  }
  return children(node).some((child) => suspendsBefore(state, child, registration, resource));
}

export function within(node: Node, container: Node | null | undefined): boolean {
  return !!container && node.start >= container.start && node.end <= container.end;
}

export function exclusiveBranches(state: ResourceState, first: Node, second: Node): boolean {
  const pathFromFirst = new Map<Node, Node>();
  for (
    let child = first, current = parentNode(state, first);
    current;
    current = parentNode(state, current)
  ) {
    pathFromFirst.set(current, child);
    child = current;
  }
  let child = second;
  let common = parentNode(state, second);
  while (common && !pathFromFirst.has(common)) {
    child = common;
    common = parentNode(state, common);
  }
  if (common?.type !== "IfStatement" && common?.type !== "ConditionalExpression") return false;
  const branch = pathFromFirst.get(common);
  return branch !== common.test && child !== common.test && branch !== child;
}

export function alwaysExits(
  state: ResourceState,
  node: Node | null | undefined,
  resource?: ConditionEvidence,
): boolean {
  if (!node || isFunctionNode(node)) return false;
  if (node.type === "ReturnStatement" || node.type === "ThrowStatement") return true;
  if (node.type === "IfStatement") {
    const value = conditionValue(state, node.test, resource);
    if (value !== undefined)
      return alwaysExits(state, value ? node.consequent : node.alternate, resource);
    return (
      alwaysExits(state, node.consequent, resource) && alwaysExits(state, node.alternate, resource)
    );
  }
  if (node.type === "BlockStatement") return alwaysExits(state, node.body.at(-1), resource);
  return false;
}
