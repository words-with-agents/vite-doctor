import type { Expression, TSType } from "oxc-parser";
import {
  isNode,
  memberName,
  TYPE_PARENS_CHAIN,
  unwrapExpression,
  type Node,
  type NodeOf,
  type WrapperSet,
} from "../../../core/ast.js";
import { getNodeVisitorKeys } from "../../../core/internal/visitor-keys.js";
import { type Namespace, parameterType, typeParameters } from "./shared.js";

type MaybeNode = Node | null | undefined;

export type Binding = {
  node: NodeOf<"Identifier">;
  kind: string;
  annotation?: TSType | null;
  init?: MaybeNode;
  written: boolean;
  owner: Node;
};

export function isMemberExpression(node: MaybeNode): node is NodeOf<"MemberExpression"> {
  return node?.type === "MemberExpression";
}

type Scope = {
  parent?: Scope;
  owner: Node;
  bindings: Map<string, Binding[]>;
  types: Map<string, "declaration" | "parameter">;
  varBoundary?: boolean;
};

/** What createLocalEvidence learns about one program: its scopes, parents and writes. */
type EvidenceState = {
  /** The nodes that open or change a scope; `scopeOf` finds the scope of any other node. */
  scopes: Map<object, Scope>;
  parents: Map<Node, Node>;
  /** Every assignment, update and delete target, in source order. */
  writes: Node[];
  identifiers: NodeOf<"Identifier">[];
  /** Built on the first `references` call: every reference, grouped by its declaration. */
  referenceIndex?: Map<Node, NodeOf<"Identifier">[]>;
  /** The exported members of each namespace scope. */
  namespaces: WeakMap<Scope, Map<string, Scope>>;
  root: Scope;
  writtenTargets: Set<Node>;
  bindingWrites: Map<Binding, Node[]>;
  /** Bindings whose object a member write changes. */
  memberWrites: Set<Binding>;
  unwrapWriteAssertions: boolean;
  includeFunctionSignatures: boolean;
  /** Whether the program has a write that `unwrapWriteAssertions` reads differently. */
  hasAssertedWrite: boolean;
  hasFunctionSignature: boolean;
};

const evidenceStates = new WeakMap<Node, EvidenceState[]>();

// Parentheses, optional chains, `satisfies` and `!`, but not `as`: a cast can claim any type.
const VALUE_WRAPPERS: WrapperSet = new Set([
  "ParenthesizedExpression",
  "ChainExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
]);

/** `node` without the wrappers that keep its value; `unwrapAssertions` also strips `as`. */
export function expression<T extends MaybeNode>(node: T, unwrapAssertions = false): T | Expression {
  return unwrapExpression(node, unwrapAssertions ? TYPE_PARENS_CHAIN : VALUE_WRAPPERS);
}

export function arrayMethod(input: MaybeNode): { object: Node; name: string } | null {
  const node = expression(input);
  if (node?.type !== "MemberExpression" || node.optional) return null;
  if (node.property.type === "TemplateLiteral") return null;
  const name = memberName(node);
  return name === undefined ? null : { object: expression(node.object), name };
}

export function createLocalEvidence(
  program: Node,
  {
    unwrapArrayAssertions = true,
    unwrapWriteAssertions = false,
    includeFunctionSignatures = false,
  } = {},
) {
  let states = evidenceStates.get(program);
  if (!states) evidenceStates.set(program, (states = []));
  // An option only separates programs that contain the syntax it reads.
  let state = states.find(
    (item) =>
      (item.unwrapWriteAssertions === unwrapWriteAssertions || !item.hasAssertedWrite) &&
      (item.includeFunctionSignatures === includeFunctionSignatures || !item.hasFunctionSignature),
  );
  if (!state) {
    state = {
      scopes: new Map(),
      parents: new Map(),
      writes: [],
      identifiers: [],
      namespaces: new WeakMap(),
      root: { owner: program, bindings: new Map(), types: new Map() },
      writtenTargets: new Set(),
      bindingWrites: new Map(),
      memberWrites: new Set(),
      unwrapWriteAssertions,
      includeFunctionSignatures,
      hasAssertedWrite: false,
      hasFunctionSignature: false,
    };
    state.scopes.set(program, state.root);
    collect(state, program, state.root);
    for (const write of state.writes) markWrite(state, write);
    states.push(state);
  }
  const shared = state;
  return {
    binding: (node: MaybeNode) => binding(shared, node),
    bindingAt: (name: string, node: Node) => bindingAt(shared, name, node),
    propertyWritten: (objectName: string, propertyName: string) =>
      propertyWritten(shared, objectName, propertyName),
    references: (declaration: MaybeNode) => references(shared, declaration),
    parent: (node: Node) => shared.parents.get(node),
    written: (node: Node) => shared.writtenTargets.has(node),
    bindingWrites: (target: Binding): readonly Node[] => shared.bindingWrites.get(target) ?? [],
    memberWritten: (node: MaybeNode) => {
      const target = binding(shared, node);
      return target !== null && shared.memberWrites.has(target);
    },
    broadType: (node: MaybeNode) => broadType(shared, node),
    globalType: (node: MaybeNode, name: string) => globalType(shared, node, name),
    typeParameter: (node: NodeOf<"TSTypeReference">) => typeBinding(shared, node) === "parameter",
    isArray: (node: MaybeNode, seen?: Set<Binding>) =>
      isArray(shared, node, unwrapArrayAssertions, seen),
    known: (node: MaybeNode, owner?: Node, seen?: Set<Binding>) => known(shared, node, owner, seen),
    owner: (node: Node) => scopeOf(shared, node)?.owner,
  };
}

export type LocalEvidence = ReturnType<typeof createLocalEvidence>;

export function bindingWritten(evidence: LocalEvidence, target: Binding): boolean {
  return evidence.bindingWrites(target).length > 0;
}

function bind(pattern: MaybeNode, scope: Scope, info: Omit<Binding, "node" | "written" | "owner">) {
  switch (pattern?.type) {
    case "Identifier": {
      const bindings = scope.bindings.get(pattern.name) ?? [];
      bindings.push({
        ...info,
        annotation: pattern.typeAnnotation?.typeAnnotation ?? info.annotation,
        node: pattern,
        written: false,
        owner: scope.owner,
      });
      scope.bindings.set(pattern.name, bindings);
      break;
    }
    case "AssignmentPattern":
      bind(pattern.left, scope, {
        kind: info.kind,
        annotation: info.annotation,
        init: info.kind === "parameter" ? pattern.right : undefined,
      });
      break;
    case "RestElement":
    case "TSParameterProperty":
      bind(pattern.type === "RestElement" ? pattern.argument : pattern.parameter, scope, {
        kind: info.kind,
        annotation: info.annotation,
      });
      break;
    case "ArrayPattern":
      for (const item of pattern.elements) bind(item, scope, { kind: info.kind });
      break;
    case "ObjectPattern":
      for (const item of pattern.properties)
        bind(item.type === "RestElement" ? item.argument : item.value, scope, { kind: info.kind });
      break;
  }
}

function collectNamespace(state: EvidenceState, node: Namespace, outer: Scope, exports?: Scope) {
  if (node.id.type === "TSQualifiedName") {
    collectNamespace(
      state,
      { ...node, id: node.id.left, body: { ...node, id: node.id.right } },
      outer,
      exports,
    );
    return true;
  }
  bind(node.id, outer, { kind: "other" });
  if (node.id.type !== "Identifier" || !node.body) return false;
  const owner = exports ?? outer;
  let members = state.namespaces.get(owner);
  if (!members) state.namespaces.set(owner, (members = new Map()));
  let shared = members.get(node.id.name);
  if (!shared) {
    shared = { parent: owner, owner: outer.owner, bindings: new Map(), types: new Map() };
    members.set(node.id.name, shared);
  }
  const local: Scope = {
    parent: shared,
    owner: outer.owner,
    bindings: new Map(),
    types: new Map(),
  };
  state.scopes.set(node, outer);
  state.scopes.set(node.body, local);
  if (node.body.type !== "TSModuleBlock") {
    collectNamespace(state, node.body, local, shared);
    return true;
  }
  for (const statement of node.body.body) {
    state.parents.set(statement, node.body);
    if (statement.type === "ExportNamedDeclaration" && statement.declaration) {
      state.parents.set(statement.declaration, statement);
      collect(state, statement.declaration, local, shared);
    } else {
      collect(state, statement, local);
    }
  }
  return true;
}

const SCOPED_NODES: ReadonlySet<string> = new Set([
  "BlockStatement",
  "StaticBlock",
  "ForStatement",
  "ForOfStatement",
  "ForInStatement",
  "SwitchStatement",
  "CatchClause",
  "ClassExpression",
  "TSModuleBlock",
]);

function scopeOf(state: EvidenceState, node: Node): Scope | undefined {
  for (let current: Node | undefined = node; current; current = state.parents.get(current)) {
    const scope = state.scopes.get(current);
    if (scope) return scope;
  }
  return undefined;
}

function collect(
  state: EvidenceState,
  node: MaybeNode,
  outer: Scope,
  exports?: Scope,
  varBoundary = false,
) {
  if (!node) return;
  if (node.type === "TSModuleDeclaration" && collectNamespace(state, node, outer, exports)) return;
  if (
    (node.type === "TSTypeAliasDeclaration" ||
      node.type === "TSInterfaceDeclaration" ||
      node.type === "ClassDeclaration" ||
      node.type === "TSEnumDeclaration" ||
      node.type === "TSImportEqualsDeclaration") &&
    node.id?.name
  )
    (exports ?? outer).types.set(node.id.name, "declaration");
  if (node.type === "TSImportEqualsDeclaration" && node.importKind === "type") return;
  if (node.type === "ImportDeclaration" && node.importKind === "type") {
    for (const specifier of node.specifiers) outer.types.set(specifier.local.name, "declaration");
    return;
  }
  if (node.type === "ImportSpecifier" && node.importKind === "type") {
    outer.types.set(node.local.name, "declaration");
    return;
  }
  if (node.type === "TSDeclareFunction") state.hasFunctionSignature = true;
  if (
    node.type === "FunctionDeclaration" ||
    (state.includeFunctionSignatures && node.type === "TSDeclareFunction") ||
    node.type === "ClassDeclaration" ||
    node.type === "TSEnumDeclaration" ||
    node.type === "TSImportEqualsDeclaration"
  )
    bind(node.id, outer, { kind: "other" });
  if (
    node.type === "ImportSpecifier" ||
    node.type === "ImportDefaultSpecifier" ||
    node.type === "ImportNamespaceSpecifier"
  ) {
    outer.types.set(node.local.name, "declaration");
    bind(node.local, outer, { kind: "other" });
  }
  const isFunction =
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression";
  const parameters = typeParameters(node);
  const scoped = isFunction || SCOPED_NODES.has(node.type) || parameters.length;
  const scope: Scope = scoped
    ? {
        parent: outer,
        owner: isFunction ? node : outer.owner,
        bindings: new Map(),
        types: new Map(),
        varBoundary: varBoundary || node.type === "StaticBlock",
      }
    : outer;
  for (const parameter of parameters) scope.types.set(parameter.name.name, "parameter");
  if (node.type === "ClassExpression" && node.id?.name)
    scope.types.set(node.id.name, "declaration");
  if (isFunction) {
    if (node.type === "FunctionExpression") bind(node.id, scope, { kind: "other" });
    for (const parameter of node.params)
      bind(parameter, scope, { kind: "parameter", annotation: parameterType(parameter) });
  }
  if (node.type === "ClassExpression") bind(node.id, scope, { kind: "other" });
  if (node.type === "CatchClause") bind(node.param, scope, { kind: "other" });
  if (scoped) state.scopes.set(node, scope);
  if (node.type === "VariableDeclaration") {
    let target = scope;
    if (node.kind === "var")
      while (!target.varBoundary && target.parent && target.parent.owner === target.owner)
        target = target.parent;
    for (const declaration of node.declarations)
      bind(declaration.id, target, { kind: node.kind, init: declaration.init });
  }
  if (node.type === "Identifier") state.identifiers.push(node);
  if (node.type === "AssignmentExpression") state.writes.push(node.left);
  if (node.type === "UpdateExpression") state.writes.push(node.argument);
  if (node.type === "UnaryExpression" && node.operator === "delete")
    state.writes.push(node.argument);
  if (
    (node.type === "ForOfStatement" || node.type === "ForInStatement") &&
    node.left.type !== "VariableDeclaration"
  )
    state.writes.push(node.left);
  for (const key of getNodeVisitorKeys(node)) {
    const value: unknown = Reflect.get(node, key);
    for (const child of Array.isArray(value) ? value : [value]) {
      if (!isNode(child)) continue;
      state.parents.set(child, node);
      const isDiscriminant = node.type === "SwitchStatement" && key === "discriminant";
      if (isDiscriminant) state.scopes.set(child, outer);
      collect(
        state,
        child,
        isDiscriminant ? outer : scope,
        undefined,
        isFunction && key === "body" && node.params.some((param) => param.type !== "Identifier"),
      );
    }
  }
}

function propertyWritten(state: EvidenceState, objectName: string, propertyName: string): boolean {
  return state.writes.some((write) => {
    if (write.type !== "MemberExpression") return false;
    if (write.object.type !== "Identifier" || write.object.name !== objectName) return false;
    // Not memberName: this also matches `this.#name` and never a template-literal key.
    const name = write.computed
      ? write.property.type === "Literal"
        ? write.property.value
        : undefined
      : write.property.name;
    return name === propertyName;
  });
}

function binding(state: EvidenceState, input: MaybeNode): Binding | null {
  const node = expression(input);
  if (node?.type !== "Identifier") return null;
  return bindingAt(state, node.name, node);
}

function bindingAt(state: EvidenceState, name: string, node: Node): Binding | null {
  for (let scope = scopeOf(state, node); scope; scope = scope.parent) {
    const found = scope.bindings.get(name);
    if (found)
      return found.length === 1 ? found[0] : { ...found[0], kind: "ambiguous", written: true };
  }
  return null;
}

function memberRootBinding(state: EvidenceState, input: MaybeNode): Binding | null {
  let node = expression(input, true);
  while (isMemberExpression(node)) node = expression(node.object, true);
  return binding(state, node);
}

function markWrite(state: EvidenceState, input: MaybeNode) {
  const node = expression(input, state.unwrapWriteAssertions);
  if (!node) return;
  if (expression(input, !state.unwrapWriteAssertions) !== node) state.hasAssertedWrite = true;
  state.writtenTargets.add(node);
  if (node.type === "Identifier") {
    const target = binding(state, node);
    if (target) {
      const writes = state.bindingWrites.get(target);
      if (writes) writes.push(node);
      else state.bindingWrites.set(target, [node]);
      if (target.owner === scopeOf(state, node)?.owner) target.written = true;
    }
  } else if (isMemberExpression(node)) {
    for (
      let target = memberRootBinding(state, node.object);
      target && !state.memberWrites.has(target);
    ) {
      state.memberWrites.add(target);
      target = target.kind === "const" ? memberRootBinding(state, target.init) : null;
    }
  } else if (node.type === "AssignmentPattern") markWrite(state, node.left);
  else if (node.type === "RestElement") markWrite(state, node.argument);
  else if (node.type === "ArrayPattern") for (const item of node.elements) markWrite(state, item);
  else if (node.type === "ObjectPattern")
    for (const item of node.properties)
      markWrite(state, item.type === "RestElement" ? item.argument : item.value);
}

function references(state: EvidenceState, declaration: MaybeNode): NodeOf<"Identifier">[] {
  if (!state.referenceIndex) {
    const index = new Map<Node, NodeOf<"Identifier">[]>();
    for (const identifier of state.identifiers) {
      if (!isReferencePosition(state, identifier)) continue;
      const target = binding(state, identifier)?.node;
      if (!target || target === identifier) continue;
      const found = index.get(target);
      if (found) found.push(identifier);
      else index.set(target, [identifier]);
    }
    state.referenceIndex = index;
  }
  return declaration ? (state.referenceIndex.get(declaration) ?? []) : [];
}

function isReferencePosition(state: EvidenceState, identifier: NodeOf<"Identifier">): boolean {
  const parent = state.parents.get(identifier);
  return !(
    (parent?.type === "MemberExpression" && parent.property === identifier && !parent.computed) ||
    ((parent?.type === "Property" ||
      parent?.type === "MethodDefinition" ||
      parent?.type === "PropertyDefinition") &&
      parent.key === identifier &&
      !parent.computed &&
      !(parent.type === "Property" && parent.shorthand)) ||
    (parent?.type === "ExportSpecifier" &&
      parent.exported === identifier &&
      parent.local !== identifier)
  );
}

function globalType(state: EvidenceState, node: MaybeNode, name: string): boolean {
  return (
    node?.type === "TSTypeReference" &&
    node.typeName.type === "Identifier" &&
    node.typeName.name === name &&
    typeBinding(state, node) === undefined
  );
}

function typeBinding(state: EvidenceState, node: NodeOf<"TSTypeReference">) {
  if (node.typeName.type !== "Identifier") return;
  const name = node.typeName.name;
  for (let scope = scopeOf(state, node); scope; scope = scope.parent) {
    const binding = scope.types.get(name);
    if (binding) return binding;
  }
}

function broadType(state: EvidenceState, node: MaybeNode): boolean {
  if (!node) return false;
  if (
    node.type === "TSUnknownKeyword" ||
    node.type === "TSAnyKeyword" ||
    node.type === "TSObjectKeyword"
  )
    return true;
  if (node.type === "TSParenthesizedType") return broadType(state, node.typeAnnotation);
  if (node.type === "TSUnionType") return node.types.some((item) => broadType(state, item));
  if (node.type === "TSTypeLiteral") return !node.members.length;
  if (node.type !== "TSTypeReference") return false;
  if (globalType(state, node, "Readonly")) return broadType(state, node.typeArguments?.params[0]);
  if (!globalType(state, node, "Record")) return false;
  const params = node.typeArguments?.params ?? [];
  const key = params.at(0);
  const value = params.at(1);
  return (
    (key?.type === "TSStringKeyword" ||
      key?.type === "TSNumberKeyword" ||
      key?.type === "TSSymbolKeyword") &&
    broadType(state, value)
  );
}

function arrayType(state: EvidenceState, node: MaybeNode): boolean {
  if (node?.type === "TSParenthesizedType") return arrayType(state, node.typeAnnotation);
  if (node?.type === "TSArrayType" || node?.type === "TSTupleType") return true;
  if (node?.type === "TSTypeOperator" && node.operator === "readonly")
    return arrayType(state, node.typeAnnotation);
  return globalType(state, node, "Array") || globalType(state, node, "ReadonlyArray");
}

function deferredParameterReference(state: EvidenceState, node: Node, owner: Node): boolean {
  for (
    let current: Node | undefined = node;
    current && current !== owner;
    current = state.parents.get(current)
  ) {
    if (current.type !== "FunctionExpression" && current.type !== "ArrowFunctionExpression")
      continue;
    let value: Node = current;
    let parent = state.parents.get(value);
    while (parent && expression(parent) === value) {
      value = parent;
      parent = state.parents.get(value);
    }
    // A function stored as a parameter default is not called by that initializer.
    if (
      parent?.type === "AssignmentPattern" &&
      parent.right === value &&
      state.parents.get(parent) === owner
    )
      return true;
    // Unknown calls may invoke callbacks synchronously. Only known, unshadowed
    // schedulers establish deferred execution without cross-function analysis.
    if (
      parent?.type === "CallExpression" &&
      parent.arguments[0] === value &&
      parent.callee.type === "Identifier" &&
      ["setTimeout", "setInterval", "queueMicrotask", "requestAnimationFrame"].includes(
        parent.callee.name,
      ) &&
      !binding(state, parent.callee)
    )
      return true;
  }
  return false;
}

function isArray(
  state: EvidenceState,
  input: MaybeNode,
  unwrapArrayAssertions: boolean,
  seen = new Set<Binding>(),
): boolean {
  const node = expression(input, unwrapArrayAssertions);
  if (!node) return false;
  if (node.type === "ArrayExpression") return true;
  if (node.type === "Identifier") {
    const target = binding(state, node);
    if (!target || target.written || seen.has(target)) return false;
    if (
      target.kind === "parameter" &&
      (target.init?.end ?? target.node.end) >= node.start &&
      !deferredParameterReference(state, node, target.owner)
    )
      return false;
    if (target.kind !== "parameter" && (!target.init || target.init.end >= node.start))
      return false;
    if (arrayType(state, target.annotation)) return true;
    if (
      target.annotation ||
      target.kind !== "const" ||
      !target.init ||
      target.node.start >= node.start
    )
      return false;
    return isArray(state, target.init, unwrapArrayAssertions, new Set([...seen, target]));
  }
  if (node.type === "CallExpression" && !node.optional) {
    const method = arrayMethod(node.callee);
    return (
      !!method &&
      [
        "filter",
        "map",
        "flatMap",
        "slice",
        "concat",
        "toSorted",
        "toReversed",
        "toSpliced",
        "with",
      ].includes(method.name) &&
      isArray(state, method.object, unwrapArrayAssertions, seen)
    );
  }
  return false;
}

function primitive(
  state: EvidenceState,
  input: MaybeNode,
  owner?: Node,
  seen = new Set<Binding>(),
): string | undefined {
  const node = expression(input, true);
  if (!node) return;
  if (node.type === "Literal") {
    if (node.value === null) return "null";
    if (["number", "boolean", "string", "bigint"].includes(typeof node.value))
      return typeof node.value;
    return;
  }
  if (node.type === "UnaryExpression" && ["+", "-", "~", "!"].includes(node.operator)) {
    const operand = primitive(state, node.argument, owner, seen);
    if (!operand || (node.operator === "+" && operand === "bigint")) return;
    if (node.operator === "!") return "boolean";
    if (operand === "symbol") return;
    return operand === "bigint" ? "bigint" : "number";
  }
  if (node.type !== "Identifier") return;
  const target = binding(state, node);
  if (!target || (owner && target.owner !== owner) || target.written || seen.has(target)) return;
  if (target.annotation) {
    const types: Record<string, string> = {
      TSStringKeyword: "string",
      TSNumberKeyword: "number",
      TSBooleanKeyword: "boolean",
      TSBigIntKeyword: "bigint",
      TSSymbolKeyword: "symbol",
      TSNullKeyword: "null",
    };
    if (target.annotation.type === "TSLiteralType")
      return primitive(state, target.annotation.literal, owner, seen);
    return types[target.annotation.type];
  }
  if (target.kind === "const" && target.node.start < node.start)
    return primitive(state, target.init, owner, new Set([...seen, target]));
}

function known(
  state: EvidenceState,
  input: MaybeNode,
  owner?: Node,
  seen = new Set<Binding>(),
): boolean {
  const node = expression(input, true);
  if (!node) return false;
  if (node.type === "ObjectExpression")
    return node.properties.some((property) => property.type === "Property");
  if (
    node.type === "Literal" ||
    node.type === "ArrayExpression" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression"
  )
    return true;
  if (node.type === "UnaryExpression") return primitive(state, node, owner, seen) !== undefined;
  if (node.type !== "Identifier") return false;
  const target = binding(state, node);
  if (
    !target ||
    (owner && target.owner !== owner) ||
    target.written ||
    state.memberWrites.has(target) ||
    seen.has(target)
  )
    return false;
  if (target.annotation)
    return (
      [
        "TSStringKeyword",
        "TSNumberKeyword",
        "TSBooleanKeyword",
        "TSBigIntKeyword",
        "TSSymbolKeyword",
        "TSLiteralType",
        "TSArrayType",
        "TSTupleType",
        "TSFunctionType",
      ].includes(target.annotation.type) ||
      (target.annotation.type === "TSTypeLiteral" && target.annotation.members.length > 0)
    );
  return (
    target.kind === "const" &&
    target.node.start < node.start &&
    known(state, target.init, owner, new Set([...seen, target]))
  );
}
