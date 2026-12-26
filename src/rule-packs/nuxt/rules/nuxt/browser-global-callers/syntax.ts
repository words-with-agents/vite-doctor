import type { Program } from "oxc-parser";
import { expression } from "../../../../typescript/rules/local-evidence.js";
import { createLocalEvidence } from "../../../../typescript/rules/local-evidence.js";
import { nearestFunctionOrProgram } from "../../../../../core/rule-authoring.js";
import {
  isFunctionNode,
  coercedPropertyKey,
  memberName,
  propertyKeyOrIndex,
  moduleExportName,
  parentOf,
  propertyName,
  TYPE_PARENS_CHAIN,
  walk,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { invokesLiteralArrayCallback } from "../execution-evidence/callbacks.js";
import { type Owner, type Source } from "./sources.js";

// Array methods that keep their argument without calling it.
const STORING_METHODS: ReadonlySet<string> = new Set(["push", "unshift"]);
const VALUE_WRAPPERS: ReadonlySet<string> = TYPE_PARENS_CHAIN;

export const GETTER_READ = Symbol("getter read");
export type StoragePath = (string | typeof GETTER_READ)[] | null;

/**
 * Where a stored function value ends up: only kept (`stored`), called (`called`), or handed to
 * code Doctor does not follow (`unknown`). Only `called` is SSR evidence: a false positive costs
 * more than a missing diagnostic.
 */
export type Reach = "stored" | "called" | "unknown";

export interface StorageConsumers {
  returned(source: Source, fn: FunctionNode, path: StoragePath): Reach;
  template(source: Source, name: string, path: StoragePath): Reach;
  clientOnly(this: void, source: Source, node: Node): boolean;
  deferredWrite?(this: void, source: Source, node: Node): boolean;
}

/** `called` as soon as one item reaches a call, else `unknown` if one does, else `stored`. */
export function joinReach<T>(items: Iterable<T>, reachOf: (item: T) => Reach): Reach {
  let result: Reach = "stored";
  for (const item of items) {
    const reach = reachOf(item);
    if (reach === "called") return reach;
    if (reach === "unknown") result = reach;
  }
  return result;
}

/**
 * Whether the code around `fn` keeps it as a value: returns it, holds it in a literal it returns,
 * pushes or assigns it, or binds it to a local const. A function passed to a call, a getter, a
 * function a top-level const names, or an exported value is traced through its callers instead.
 */
export function isHeldFunction(source: Source, fn: FunctionNode): boolean {
  let current: Node = fn;
  for (let next = holdingValue(current); next; next = holdingValue(current)) current = next;
  const parent = parentOf(current);
  switch (parent?.type) {
    case "ExpressionStatement":
    case "ReturnStatement":
    case "TSTypeQuery":
      return true;
    case "UnaryExpression":
      return parent.operator === "void";
    case "ArrowFunctionExpression":
      return parent.body === current;
    case "AssignmentExpression":
      return parent.right === current && parent.left.type === "MemberExpression";
    case "CallExpression": {
      const callee = expression(parent.callee, true);
      return (
        parent.arguments.some((argument) => argument === current) &&
        callee.type === "MemberExpression" &&
        STORING_METHODS.has(memberName(callee) ?? "") &&
        isLiteralArray(source, callee.object)
      );
    }
    case "VariableDeclarator": {
      const scope = parentOf(parentOf(parent));
      return (
        scope?.type !== "ExportNamedDeclaration" && (current !== fn || scope?.type !== "Program")
      );
    }
    default:
      return false;
  }
}

/** Where `value`, which holds the traced function at `path`, ends up; see {@link Reach}. */
export function reach(
  source: Source,
  value: Node,
  consumers: StorageConsumers,
  path: StoragePath = [],
  computed = false,
  seen = new Set<Node>(),
): Reach {
  if (consumers.clientOnly(source, value)) return "stored";
  let current = value;
  for (let next = holdingValue(current); next; next = holdingValue(current)) {
    if (next.type === "ObjectExpression") {
      const key = propertyName(parentOf(current));
      path = key !== undefined && path ? [key, ...path] : null;
      if (
        path &&
        !computed &&
        !path.includes(GETTER_READ) &&
        siblingGetterReach(source, next, consumers, path, seen) === "called"
      )
        return "called";
    } else if (next.type === "ArrayExpression") {
      const index = next.elements.findIndex((element) => element === current);
      path =
        path &&
        index >= 0 &&
        !next.elements.slice(0, index + 1).some((el) => el?.type === "SpreadElement")
          ? [String(index), ...path]
          : null;
    } else if (next.type === "SpreadElement") {
      path = null;
    }
    if (computed && (next.type === "ObjectExpression" || next.type === "ArrayExpression"))
      return "unknown";
    current = next;
  }
  const parent = parentOf(current);
  switch (parent?.type) {
    case "ExpressionStatement":
    case "UnaryExpression":
    case "TSTypeQuery":
      return "stored";
    case "MemberExpression": {
      if (parent.object !== current) return "unknown";
      const key = propertyKeyOrIndex(parent.property, parent.computed, TYPE_PARENS_CHAIN);
      let member: Node = parent;
      for (
        let wrapper = parentOf(member);
        wrapper && VALUE_WRAPPERS.has(wrapper.type);
        wrapper = parentOf(member)
      )
        member = wrapper;
      const usage = parentOf(member);
      const call = usage?.type === "CallExpression" && usage.callee === member ? usage : null;
      if (computed)
        return key === "value" ? reach(source, parent, consumers, path, false, seen) : "unknown";
      if (usage?.type === "AssignmentExpression" && usage.left === member && usage.operator === "=")
        return "stored";
      if (
        isLiteralArray(source, current) &&
        ((key === "length" && !call) || (key !== undefined && STORING_METHODS.has(key) && call))
      )
        return "stored";
      // Somewhere in an array: an index read may be the function, a method call is not followed.
      if (!path)
        return key === undefined || /^\d+$/.test(key)
          ? reach(source, parent, consumers, [], false, seen)
          : "unknown";
      if (!path.length) {
        if (call && (key === "call" || key === "apply")) return "called";
        return call && key === "bind" ? reach(source, call, consumers, [], false, seen) : "stored";
      }
      if (path[1] === GETTER_READ) return key === path[0] ? "called" : "stored";
      if (key !== undefined && key !== path[0]) return call ? "unknown" : "stored";
      return reach(source, parent, consumers, path.slice(1), false, seen);
    }
    case "ReturnStatement": {
      const fn = nearestFunctionOrProgram(parent);
      return !computed && fn && fn.type !== "Program"
        ? consumers.returned(source, fn, path)
        : "unknown";
    }
    case "ArrowFunctionExpression":
      return !computed && parent.body === current
        ? consumers.returned(source, parent, path)
        : "unknown";
    case "AssignmentExpression": {
      const key = memberName(parent.left);
      return parent.right === current &&
        parentOf(parent)?.type === "ExpressionStatement" &&
        parent.left.type === "MemberExpression" &&
        parent.operator === "=" &&
        key !== undefined &&
        plainObjectReceiver(source, parent.left)
        ? storedReceiver(
            source,
            parent.left.object,
            consumers,
            path ? [key, ...path] : null,
            seen,
            parent.left,
          )
        : "unknown";
    }
    case "CallExpression": {
      if (parent.callee === current) return path?.length === 0 ? "called" : "unknown";
      const callee = expression(parent.callee, true);
      if (
        callee.type === "MemberExpression" &&
        STORING_METHODS.has(memberName(callee) ?? "") &&
        isLiteralArray(source, callee.object)
      )
        return storedReceiver(source, callee.object, consumers, null, seen);
      if (path?.length !== 0 || computed) return "unknown";
      return invokesLiteralArrayCallback(parent, current) ||
        invokesLocalParameter(source, parent, current, consumers, seen) ||
        isFunctionValue(source, current)
        ? "called"
        : "unknown";
    }
    case "VariableDeclarator": {
      if (parent.init !== current) return "unknown";
      if (parent.id.type === "Identifier")
        return storedBinding(source, parent.id, consumers, path, computed, seen);
      if (
        computed ||
        !path?.length ||
        typeof path[0] !== "string" ||
        parent.id.type !== "ObjectPattern"
      )
        return "unknown";
      const local = destructured(parent.id, path[0]);
      if (local)
        return path[1] === GETTER_READ
          ? "called"
          : storedBinding(source, local, consumers, path.slice(1), false, seen);
      // Only named fields other than the function's key leave it behind.
      return parent.id.properties.every((prop) => {
        const key = prop.type === "Property" && !prop.computed ? propertyName(prop) : undefined;
        return key !== undefined && key !== path[0];
      })
        ? "stored"
        : "unknown";
    }
    default:
      return "unknown";
  }
}

function siblingGetterReach(
  source: Source,
  object: NodeOf<"ObjectExpression">,
  consumers: StorageConsumers,
  path: StoragePath,
  seen: Set<Node>,
): Reach {
  const keys = new Set<string>();
  for (const prop of object.properties) {
    const key = propertyName(prop);
    if (key === undefined || keys.has(key) || key === "__proto__") return "unknown";
    keys.add(key);
  }
  return joinReach(object.properties, (prop) => {
    if (prop.type !== "Property" || prop.kind !== "get" || !isFunctionNode(prop.value))
      return "stored";
    const getter = prop.value;
    const body = getter.body;
    if (!body) return "stored";
    const receivers: Node[] = [];
    walk(body, (node) => {
      if (node.type === "ThisExpression" && nearestFunctionOrProgram(node) === getter)
        receivers.push(node);
    });
    const key = propertyName(prop);
    return key !== undefined &&
      joinReach(receivers, (receiver) => reach(source, receiver, consumers, path, false, seen)) ===
        "called"
      ? reach(source, object, consumers, [key, GETTER_READ, ...(path ?? [])], false, seen)
      : "stored";
  });
}

function invokesLocalParameter(
  source: Source,
  call: NodeOf<"CallExpression">,
  argument: Node,
  consumers: StorageConsumers,
  seen: Set<Node>,
): boolean {
  const index = call.arguments.findIndex((item) => item === argument);
  if (index < 0 || call.arguments.slice(0, index).some((item) => item.type === "SpreadElement"))
    return false;
  const callee = expression(call.callee, true);
  const evidence = localEvidence(source.program);
  const binding = evidence.binding(callee);
  const declaration = parentOf(binding?.node);
  const fn = isFunctionNode(callee)
    ? callee
    : binding && !evidence.bindingWrites(binding).length
      ? declaration?.type === "FunctionDeclaration"
        ? declaration
        : expression(binding.init, true)
      : null;
  if (!isFunctionNode(fn) || fn.generator) return false;
  const param = fn.params.at(index);
  const target = evidence.binding(param);
  if (
    param?.type !== "Identifier" ||
    !target ||
    evidence.bindingWrites(target).length ||
    seen.has(param)
  )
    return false;
  const direct: StorageConsumers = {
    returned: () => "stored",
    template: () => "stored",
    deferredWrite: consumers.deferredWrite ?? consumers.clientOnly,
    clientOnly: (source, node) =>
      nearestFunctionOrProgram(node) !== fn || consumers.clientOnly(source, node),
  };
  seen.add(param);
  try {
    return (
      joinReach(evidence.references(param), (ref) =>
        reach(source, ref, direct, [], false, seen),
      ) === "called"
    );
  } finally {
    seen.delete(param);
  }
}

/**
 * A function literal, or a `const` naming one, passed to a call counts as used there, as any
 * other function does. A callback reached through stored data or a factory result is only
 * handed on: `withModifiers(api.read)` builds a handler without calling `read`.
 */
function isFunctionValue(source: Source, node: Node): boolean {
  const value = expression(node, true);
  if (isFunctionNode(value)) return true;
  const binding = localEvidence(source.program).binding(value);
  return binding?.kind === "const" && isFunctionNode(expression(binding.init, true));
}

function storedReceiver(
  source: Source,
  receiver: Node,
  consumers: StorageConsumers,
  path: StoragePath,
  seen: Set<Node>,
  initialWrite?: Node,
): Reach {
  const value = expression(receiver, true);
  if (value.type === "ArrayExpression") return "stored";
  const binding = localEvidence(source.program).binding(value);
  return binding
    ? storedBinding(source, binding.node, consumers, path, false, seen, initialWrite)
    : "unknown";
}

function isLiteralArray(source: Source, receiver: Node): boolean {
  const value = expression(receiver, true);
  if (value.type === "ArrayExpression") return true;
  const evidence = localEvidence(source.program);
  const binding = evidence.binding(value);
  return (
    binding?.kind === "const" &&
    !binding.written &&
    !evidence.memberWritten(value) &&
    expression(binding.init, true)?.type === "ArrayExpression"
  );
}

function plainObjectReceiver(source: Source, member: NodeOf<"MemberExpression">) {
  const name = memberName(member);
  if (!name || name === "__proto__") return null;
  const binding = localEvidence(source.program).binding(expression(member.object, true));
  const init = expression(binding?.init, true);
  return binding?.kind === "const" &&
    !binding.written &&
    init?.type === "ObjectExpression" &&
    init.properties.every(
      (prop) =>
        prop.type === "Property" &&
        prop.kind === "init" &&
        !prop.computed &&
        propertyName(prop) !== "__proto__",
    )
    ? binding
    : null;
}

/** The expression whose value holds `value`: its object, array, wrapper or branch. */
function holdingValue(value: Node): Node | undefined {
  const parent = parentOf(value);
  if (parent?.type === "Property")
    return parent.kind === "init" && parent.value === value ? parentOf(parent) : undefined;
  if (
    (parent && VALUE_WRAPPERS.has(parent.type)) ||
    parent?.type === "ArrayExpression" ||
    parent?.type === "SpreadElement" ||
    parent?.type === "LogicalExpression" ||
    (parent?.type === "ConditionalExpression" && parent.test !== value)
  )
    return parent;
  return undefined;
}

function storedBinding(
  source: Source,
  id: NodeOf<"Identifier">,
  consumers: StorageConsumers,
  path: StoragePath,
  computed: boolean,
  seen: Set<Node>,
  initialWrite?: Node,
): Reach {
  if (seen.has(id)) return "stored";
  const evidence = localEvidence(source.program);
  const binding = evidence.binding(id);
  let declaration = parentOf(id);
  while (declaration && declaration.type !== "VariableDeclaration")
    declaration = parentOf(declaration);
  if (
    binding?.node !== id ||
    // A `let` nothing reassigns holds its first value, as a `const` does.
    (binding.kind !== "const" &&
      (binding.kind !== "let" || evidence.bindingWrites(binding).length)) ||
    !declaration ||
    parentOf(declaration)?.type === "ExportNamedDeclaration"
  )
    return "unknown";
  seen.add(id);
  try {
    const refs = evidence.references(id).filter(isReference);
    const scriptPath = path && computed ? ["value", ...path] : path;
    const getter = scriptPath?.indexOf(GETTER_READ) ?? -1;
    const accessPath = getter < 0 ? scriptPath : scriptPath?.slice(0, getter);
    const callbackPath =
      scriptPath && getter > 0
        ? [...scriptPath.slice(0, getter - 1), ...scriptPath.slice(getter + 1)]
        : null;
    const writes = accessPath?.length
      ? [...receiverWrites(evidence, id)].filter(
          ({ target, keys }) =>
            target !== initialWrite &&
            (replacesPath(keys, accessPath) ||
              (callbackPath && replacesPath(keys, callbackPath))) &&
            !(consumers.deferredWrite ?? consumers.clientOnly)(source, target),
        )
      : [];
    const references = joinReach(refs, (reference) =>
      writes.length &&
      (!accessPath ||
        !readsPath(reference, accessPath) ||
        writes.some(({ target }) => !inEarlierStatement(reference, target)))
        ? "unknown"
        : reach(source, reference, consumers, path, computed, seen),
    );
    return references === "called" || source.isModule || parentOf(declaration)?.type !== "Program"
      ? references
      : joinReach(
          [references, writes.length ? "unknown" : consumers.template(source, id.name, path)],
          (item) => item,
        );
  } finally {
    seen.delete(id);
  }
}

type ReceiverKey = string | undefined;

function memberUse(value: Node) {
  let current = value;
  while (VALUE_WRAPPERS.has(parentOf(current)?.type ?? "")) current = parentOf(current)!;
  const parent = parentOf(current);
  return { current, parent };
}

function* receiverWrites(
  evidence: ReturnType<typeof localEvidence>,
  id: NodeOf<"Identifier">,
  prefix: ReceiverKey[] = [],
  seen = new Set<Node>(),
): Generator<{ target: Node; keys: ReceiverKey[] }> {
  if (seen.has(id)) return;
  seen.add(id);
  const rebound = freshReceiverReassignment(evidence, id);
  for (const reference of evidence.references(id)) {
    const keys = [...prefix];
    const detached = rebound !== null && inEarlierStatement(rebound, reference);
    let { current, parent } = memberUse(reference);
    while (parent?.type === "MemberExpression" && parent.object === current) {
      keys.push(propertyKeyOrIndex(parent.property, parent.computed, TYPE_PARENS_CHAIN));
      if (evidence.written(parent) && (!detached || keys.length !== prefix.length + 1))
        yield { target: parent, keys: [...keys] };
      ({ current, parent } = memberUse(parent));
    }
    if (
      parent?.type === "VariableDeclarator" &&
      parent.init === current &&
      parent.id.type === "Identifier"
    ) {
      yield* receiverWrites(evidence, parent.id, keys, seen);
    } else if (parent?.type === "CallExpression" && parent.arguments[0] === current) {
      if (detached && keys.length === prefix.length) continue;
      const callee = expression(parent.callee, true);
      if (callee.type !== "MemberExpression") continue;
      const receiver = expression(callee.object, true);
      if (receiver.type !== "Identifier" || evidence.binding(receiver)) continue;
      const method = memberName(callee);
      if (
        ((receiver.name === "Object" || receiver.name === "Reflect") &&
          method === "defineProperty") ||
        (receiver.name === "Reflect" && (method === "set" || method === "deleteProperty"))
      ) {
        yield {
          target: parent,
          keys: [...keys, coercedPropertyKey(parent.arguments[1], true, TYPE_PARENS_CHAIN)],
        };
      } else if (
        receiver.name === "Object" &&
        (method === "assign" || method === "defineProperties")
      ) {
        for (const argument of parent.arguments.slice(1)) {
          const source = expression(argument, true);
          if (source.type !== "ObjectExpression") {
            yield { target: parent, keys: [...keys, undefined] };
            continue;
          }
          for (const property of source.properties) {
            const key =
              property.type === "Property"
                ? coercedPropertyKey(property.key, property.computed, TYPE_PARENS_CHAIN)
                : undefined;
            yield { target: parent, keys: [...keys, key] };
          }
        }
      }
    }
  }
  seen.delete(id);
}

function freshReceiverReassignment(
  evidence: ReturnType<typeof localEvidence>,
  id: NodeOf<"Identifier">,
): Node | null {
  const binding = evidence.binding(id);
  if (binding?.kind !== "let") return null;
  const writes = evidence.bindingWrites(binding);
  if (writes.length !== 1) return null;
  const assignment = parentOf(writes[0]);
  if (assignment?.type !== "AssignmentExpression" || assignment.operator !== "=") return null;
  const value = expression(assignment.right, true);
  if (value.type !== "ObjectExpression" && value.type !== "ArrayExpression") return null;
  const statement = parentOf(assignment);
  if (statement?.type !== "ExpressionStatement") return null;
  const owner = nearestFunctionOrProgram(statement);
  return owner && parentOf(statement) === (owner.type === "Program" ? owner : owner.body)
    ? statement
    : null;
}

function replacesPath(write: ReceiverKey[], path: StoragePath) {
  return (
    path &&
    write.length <= path.length &&
    write.every((key, index) => key === undefined || key === path[index])
  );
}

function readsPath(reference: Node, path: NonNullable<StoragePath>) {
  let { current, parent } = memberUse(reference);
  for (const [index, key] of path.entries()) {
    if (
      index === path.length - 1 &&
      typeof key === "string" &&
      parent?.type === "VariableDeclarator" &&
      parent.init === current &&
      destructured(parent.id, key)
    )
      return true;
    if (
      parent?.type !== "MemberExpression" ||
      parent.object !== current ||
      propertyKeyOrIndex(parent.property, parent.computed, TYPE_PARENS_CHAIN) !== key
    )
      return false;
    ({ current, parent } = memberUse(parent));
  }
  return true;
}

function inEarlierStatement(read: Node, write: Node) {
  const owner = nearestFunctionOrProgram(read);
  if (!owner || nearestFunctionOrProgram(write) !== owner) return false;
  const block = owner.type === "Program" ? owner : owner.body;
  if (block?.type !== "Program" && block?.type !== "BlockStatement") return false;
  function statement(node: Node) {
    while (parentOf(node) && parentOf(node) !== block) node = parentOf(node)!;
    return parentOf(node) === block ? node : null;
  }
  const first = statement(read);
  const second = statement(write);
  return first !== null && second !== null && first !== second && first.start < second.start;
}

export function outermostFunction(node: Node): FunctionNode | null {
  let fn = nearestFunctionOrProgram(node);
  if (!fn || fn.type === "Program") return null;
  for (
    let outer = nearestFunctionOrProgram(parentOf(fn));
    outer && outer.type !== "Program";
    outer = nearestFunctionOrProgram(parentOf(outer))
  )
    fn = outer;
  return fn;
}

export function pluginProperty(object: NodeOf<"ObjectExpression">, name: string): Node | null {
  for (const property of [...object.properties].reverse()) {
    const key = propertyName(property);
    if (key === undefined) return null;
    // A named property is a `Property`; the check only narrows the type.
    if (key === name)
      return property.type === "Property" && property.kind === "init" ? property.value : null;
  }
  return null;
}

/** The outermost object literal a function sits in as a property value, or the function. */
export function objectHolding<T extends Node>(fn: T): T | NodeOf<"ObjectExpression"> {
  let holder: T | NodeOf<"ObjectExpression"> = fn;
  for (;;) {
    const property = parentOf(holder);
    if (property?.type !== "Property" || property.value !== holder) return holder;
    const object: Node | undefined = parentOf(property);
    if (object?.type !== "ObjectExpression") return holder;
    holder = object;
  }
}

export function functionOwner(fn: Node, initializer = fn): Owner | null {
  let declaration: Node | undefined = fn;
  let target: NodeOf<"Identifier"> | null | undefined;
  if (fn.type === "FunctionDeclaration") target = fn.id;
  else if (fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression") {
    const declarator = parentOf(initializer);
    if (declarator?.type !== "VariableDeclarator" || declarator.id.type !== "Identifier")
      return null;
    declaration = parentOf(declarator);
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") return null;
    target = declarator.id;
  }
  if (!target?.name) return null;
  const name = target.name;
  const parent = parentOf(declaration);
  const program = parentOf(parent);
  if (parent?.type === "ExportNamedDeclaration" && program?.type === "Program")
    return { name, target, exports: [name, ...exportNames(program, name)] };
  if (parent?.type === "ExportDefaultDeclaration") return { name, target, exports: ["default"] };
  return { name, target, exports: parent?.type === "Program" ? exportNames(parent, name) : [] };
}

/** `export { name as alias }` and `export default name`. */
function exportNames(program: Program, name: string): string[] {
  const names: string[] = [];
  for (const statement of program.body) {
    if (statement.type === "ExportNamedDeclaration" && !statement.source)
      for (const specifier of statement.specifiers)
        if (specifier.local.type !== "Literal" && specifier.local.name === name)
          names.push(moduleExportName(specifier.exported));
    if (
      statement.type === "ExportDefaultDeclaration" &&
      statement.declaration.type === "Identifier" &&
      statement.declaration.name === name
    )
      names.push("default");
  }
  return names;
}

export function isComposableName(name: string) {
  return /^use[A-Z0-9]/.test(name);
}

/** What each top-level statement declares: import locals, declarator ids and declaration ids. */
export function topLevelDeclarations(program: Program): (Node | null | undefined)[] {
  return program.body.flatMap((statement): (Node | null | undefined)[] => {
    const declaration =
      (statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : null) ?? statement;
    if (declaration.type === "ImportDeclaration")
      return declaration.specifiers.map((item) => item.local);
    if (declaration.type === "VariableDeclaration")
      return declaration.declarations.map((item) => item.id);
    return ["id" in declaration ? declaration.id : undefined];
  });
}

/** The top-level declaration of the identifier `name`. */
export function topLevelBinding(program: Program, name: string): NodeOf<"Identifier"> | undefined {
  for (const node of topLevelDeclarations(program))
    if (node?.type === "Identifier" && node.name === name) return node;
  return undefined;
}

const evidenceByProgram = new WeakMap<Node, ReturnType<typeof createLocalEvidence>>();

export function localEvidence(program: Node) {
  let evidence = evidenceByProgram.get(program);
  if (!evidence) evidenceByProgram.set(program, (evidence = createLocalEvidence(program)));
  return evidence;
}

export function isReference(node: Node): boolean {
  const parent = parentOf(node);
  switch (parent?.type) {
    case "MemberExpression":
      return parent.object === node || parent.computed;
    case "Property":
      return parent.value === node || (parent.computed && parent.key === node);
    case "VariableDeclarator":
      return parent.init === node;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return parent.body === node;
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
    case "ExportSpecifier":
    case "MethodDefinition":
    case "PropertyDefinition":
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return false;
    default:
      if (
        parent &&
        (VALUE_WRAPPERS.has(parent.type) || parent.type === "TSInstantiationExpression")
      )
        return "expression" in parent && parent.expression === node;
      return !parent?.type.startsWith("TS");
  }
}

/** The local a `{ key }` or `{ key: local }` pattern binds, or `null`. */
export function destructured(
  pattern: Node | null | undefined,
  key: string | undefined,
): NodeOf<"Identifier"> | null {
  if (pattern?.type !== "ObjectPattern" || !key) return null;
  for (const property of pattern.properties) {
    if (property.type !== "Property" || property.computed || propertyName(property) !== key)
      continue;
    const value =
      property.value.type === "AssignmentPattern" ? property.value.left : property.value;
    return value.type === "Identifier" ? value : null;
  }
  return null;
}

export function declares(program: Node, name: string): boolean {
  let found = false;
  walk(program, (node) => {
    if (!found && declaredName(node) === name) found = true;
  });
  return found;
}

function declaredName(node: Node): string | undefined {
  switch (node.type) {
    case "VariableDeclarator":
      return node.id.type === "Identifier" ? node.id.name : undefined;
    case "FunctionDeclaration":
      return node.id?.name;
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
      return node.local.name;
    default:
      return undefined;
  }
}

export function declaredAtTopLevel(target: Node): boolean {
  for (let node = parentOf(target); node; node = parentOf(node)) {
    if (node.type === "Program") return true;
    if (/Function/.test(node.type) && ("id" in node ? node.id : undefined) !== target) return false;
  }
  return false;
}

export function nearestProgram(node: Node): Program | null {
  let current = node;
  for (let parent = parentOf(current); parent; parent = parentOf(current)) current = parent;
  return current.type === "Program" ? current : null;
}
