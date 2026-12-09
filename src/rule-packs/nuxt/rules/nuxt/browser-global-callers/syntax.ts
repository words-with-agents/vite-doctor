import type { Program } from "oxc-parser";
import { expression } from "../../../../typescript/rules/local-evidence.js";
import { createLocalEvidence } from "../../../../typescript/rules/local-evidence.js";
import { nearestFunctionOrProgram } from "../../../../../core/rule-authoring.js";
import { ITERATION_METHODS } from "../execution-evidence/callbacks.js";
import {
  isFunctionNode,
  memberName,
  propertyKeyOrIndex,
  moduleExportName,
  parentOf,
  propertyName,
  TYPE_AND_PARENS,
  walk,
  type FunctionNode,
  type Node,
  type NodeOf,
} from "../../../../../core/ast.js";
import { type Owner, type Source } from "./sources.js";

// Array methods that keep their argument without calling it.
const STORING_METHODS: ReadonlySet<string> = new Set(["push", "unshift"]);
const VALUE_WRAPPERS: ReadonlySet<string> = TYPE_AND_PARENS;

export type StoragePath = string[] | null;

/**
 * Where a stored function value ends up: only kept (`stored`), called (`called`), or handed to
 * code Doctor does not follow (`unknown`). Only `called` is SSR evidence: a false positive costs
 * more than a missing diagnostic.
 */
export type Reach = "stored" | "called" | "unknown";

export interface StorageConsumers {
  returned(source: Source, fn: FunctionNode, path: StoragePath): Reach;
  template(source: Source, name: string, path: StoragePath): Reach;
  clientOnly(source: Source, node: Node): boolean;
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
      path =
        key !== undefined &&
        path &&
        !next.properties.some((prop) => prop.type === "Property" && prop.kind !== "init")
          ? [key, ...path]
          : null;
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
      const key = propertyKeyOrIndex(parent.property, parent.computed, TYPE_AND_PARENS);
      const usage = parentOf(parent);
      const called = usage?.type === "CallExpression" && usage.callee === parent;
      if (computed)
        return key === "value" ? reach(source, parent, consumers, path, false, seen) : "unknown";
      if (usage?.type === "AssignmentExpression" && usage.left === parent) return "stored";
      if (
        isLiteralArray(source, current) &&
        ((key === "length" && !called) || (key !== undefined && STORING_METHODS.has(key) && called))
      )
        return "stored";
      // Somewhere in an array: an index read may be the function, a method call is not followed.
      if (!path)
        return key === undefined || /^\d+$/.test(key)
          ? reach(source, parent, consumers, [], false, seen)
          : "unknown";
      if (!path.length) return called && (key === "call" || key === "apply") ? "called" : "stored";
      if (key !== undefined && key !== path[0]) return called ? "unknown" : "stored";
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
        ? storedReceiver(source, parent.left.object, consumers, path ? [key, ...path] : null, seen)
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
      return path?.length === 0 &&
        (isFunctionValue(source, current) || isSynchronousCallback(current))
        ? "called"
        : "unknown";
    }
    case "VariableDeclarator": {
      if (parent.init !== current) return "unknown";
      if (parent.id.type === "Identifier")
        return storedBinding(source, parent.id, consumers, path, computed, seen);
      if (computed || !path?.length || parent.id.type !== "ObjectPattern") return "unknown";
      const local = destructured(parent.id, path[0]);
      if (local) return storedBinding(source, local, consumers, path.slice(1), false, seen);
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

/** The callback of an array method or `Array.from()`, which calls it before returning. */
export function isSynchronousCallback(node: Node): boolean {
  const call = parentOf(node);
  const callee = call?.type === "CallExpression" ? expression(call.callee, true) : null;
  if (call?.type !== "CallExpression" || callee?.type !== "MemberExpression") return false;
  const method = memberName(callee);
  if (method === "from")
    return (
      callee.object.type === "Identifier" &&
      callee.object.name === "Array" &&
      call.arguments[1] === node
    );
  return (
    call.arguments[0] === node &&
    method !== undefined &&
    (method === "forEach" || ITERATION_METHODS.includes(method))
  );
}

function storedReceiver(
  source: Source,
  receiver: Node,
  consumers: StorageConsumers,
  path: StoragePath,
  seen: Set<Node>,
): Reach {
  const value = expression(receiver, true);
  if (value.type === "ArrayExpression") return "stored";
  const binding = localEvidence(source.program).binding(value);
  return binding ? storedBinding(source, binding.node, consumers, path, false, seen) : "unknown";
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
    const references = joinReach(evidence.references(id), (reference) =>
      reach(source, reference, consumers, path, computed, seen),
    );
    return references === "called" || source.isModule || parentOf(declaration)?.type !== "Program"
      ? references
      : joinReach([references, consumers.template(source, id.name, path)], (item) => item);
  } finally {
    seen.delete(id);
  }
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

export function functionOwner(fn: Node): Owner | null {
  let declaration: Node | undefined = fn;
  let target: NodeOf<"Identifier"> | null | undefined;
  if (fn.type === "FunctionDeclaration") target = fn.id;
  else if (fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression") {
    const declarator = parentOf(fn);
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
