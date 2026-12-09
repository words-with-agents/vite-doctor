import type { Program } from "oxc-parser";
import { expression } from "../../../../typescript/rules/local-evidence.js";
import { createLocalEvidence } from "../../../../typescript/rules/local-evidence.js";
import { nearestFunctionOrProgram } from "../../../../../core/rule-authoring.js";
import {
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

export interface StorageConsumers {
  returned(source: Source, fn: FunctionNode, path: StoragePath): boolean;
  template(source: Source, name: string, path: StoragePath): boolean;
  clientOnly(source: Source, node: Node): boolean;
}

export function onlyStored(
  source: Source,
  value: Node,
  consumers: StorageConsumers,
  path: StoragePath = [],
  computed = false,
  seen = new Set<Node>(),
): boolean {
  if (consumers.clientOnly(source, value)) return true;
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
      return false;
    current = next;
  }
  const parent = parentOf(current);
  switch (parent?.type) {
    case "ExpressionStatement":
      return true;
    case "UnaryExpression":
      return parent.operator === "void";
    case "MemberExpression": {
      if (parent.object !== current) return false;
      const key = propertyKeyOrIndex(parent.property, parent.computed, TYPE_AND_PARENS);
      if (computed)
        return key === "value" && onlyStored(source, parent, consumers, path, false, seen);
      const usage = parentOf(parent);
      if (usage?.type === "AssignmentExpression" && usage.left === parent && usage.operator === "=")
        return !!plainObjectReceiver(source, parent);
      if (
        isLiteralArray(source, current) &&
        ((key === "length" && !(usage?.type === "CallExpression" && usage.callee === parent)) ||
          (key !== undefined &&
            STORING_METHODS.has(key) &&
            usage?.type === "CallExpression" &&
            usage.callee === parent))
      )
        return true;
      if (!path?.length) return false;
      if (key !== undefined && key !== path[0])
        return !(usage?.type === "CallExpression" && usage.callee === parent);
      return onlyStored(source, parent, consumers, path.slice(1), false, seen);
    }
    case "ReturnStatement": {
      const fn = nearestFunctionOrProgram(parent);
      return !computed && !!fn && fn.type !== "Program" && consumers.returned(source, fn, path);
    }
    case "ArrowFunctionExpression":
      return !computed && parent.body === current && consumers.returned(source, parent, path);
    case "AssignmentExpression": {
      const key = memberName(parent.left);
      return (
        parent.right === current &&
        parentOf(parent)?.type === "ExpressionStatement" &&
        parent.left.type === "MemberExpression" &&
        parent.operator === "=" &&
        key !== undefined &&
        !!plainObjectReceiver(source, parent.left) &&
        storedReceiver(source, parent.left.object, consumers, path ? [key, ...path] : null, seen)
      );
    }
    case "CallExpression": {
      const callee = expression(parent.callee, true);
      return (
        parent.arguments.some((argument) => argument === current) &&
        callee.type === "MemberExpression" &&
        STORING_METHODS.has(memberName(callee) ?? "") &&
        isLiteralArray(source, callee.object) &&
        storedReceiver(source, callee.object, consumers, null, seen)
      );
    }
    case "VariableDeclarator":
      return (
        parent.init === current &&
        parent.id.type === "Identifier" &&
        storedBinding(source, parent.id, consumers, path, computed, seen)
      );
    case "TSTypeQuery":
      return true;
    default:
      return false;
  }
}

function storedReceiver(
  source: Source,
  receiver: Node,
  consumers: StorageConsumers,
  path: StoragePath,
  seen: Set<Node>,
) {
  const value = expression(receiver, true);
  if (value.type === "ArrayExpression") return true;
  const binding = localEvidence(source.program).binding(value);
  return !!binding && storedBinding(source, binding.node, consumers, path, false, seen);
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
): boolean {
  const declaration = parentOf(parentOf(id));
  if (
    seen.has(id) ||
    declaration?.type !== "VariableDeclaration" ||
    declaration.kind !== "const" ||
    parentOf(declaration)?.type === "ExportNamedDeclaration" ||
    (!source.isModule &&
      parentOf(declaration)?.type === "Program" &&
      !consumers.template(source, id.name, path))
  )
    return false;
  seen.add(id);
  try {
    return localEvidence(source.program)
      .references(id)
      .every((reference) => onlyStored(source, reference, consumers, path, computed, seen));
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
