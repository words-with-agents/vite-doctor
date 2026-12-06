import type { SFCDescriptor } from "@vue/compiler-sfc";
import {
  importedName,
  moduleExportName,
  propertyName,
  staticString,
  PARENS,
  TYPE_AND_PARENS,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../ast.js";
import type { ComponentNode, ComponentUsageEdge, FileFacts, ScriptProgram } from "../primitives.js";
import { bindingExpression, objectMayBind } from "./component-facts-bindings.js";
import { callsIdentifier } from "./component-facts-props.js";
import { camelize } from "./component-facts.js";
import { loadSourceFile } from "./facts.js";
import type { ScanSession } from "./scan-session.js";
import { escapeRegExp } from "./utils.js";
import type { GraphIndex } from "./workspace-graph-index.js";

type ScriptImport = { imported: string; source: string };
type ScriptBindings = {
  body: ScriptProgram["body"];
  imports: Map<string, ScriptImport>;
  typeImports: Map<string, ScriptImport>;
  types: Map<string, Node>;
  constants: Map<string, Node>;
  annotations: Map<string, Node>;
  exports: Map<string, string>;
  destructuredProps: Map<string, string>;
};
/** A type declaration by file and name, such as `src/flows/types.ts#Step`. */
type TypeKey = string;
type ScopedType = { file: FileFacts; type: Node };
type Placement = { type: TypeKey | undefined; target: string };

export async function linkLoopContracts(
  session: ScanSession,
  components: Map<string, ComponentNode>,
  byId: ReadonlyMap<number, FileFacts>,
  index: GraphIndex,
  resolveSfc: (from: FileFacts, source: string, imported: string) => string | undefined,
): Promise<void> {
  let facts: Map<string, FileFacts> | undefined;
  const scripts = new Map<string, ScriptBindings>();

  async function script(file: FileFacts): Promise<ScriptBindings | undefined> {
    const cached = scripts.get(file.path);
    if (cached) return cached;
    const handle = session.handlesByPath.get(file.path);
    if (!handle) return;
    await loadSourceFile(handle);
    const program = handle.scriptAst;
    if (!program) return;
    const setup = (handle.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
    if (handle.isVueSfc && !setup) return;
    const body = setup
      ? program.body.filter(
          ({ start }) => start >= setup.loc.start.offset && start < setup.loc.end.offset,
        )
      : program.body;
    const bindings = readBindings(body, setup != null);
    scripts.set(file.path, bindings);
    return bindings;
  }

  async function listTargets(file: FileFacts, name: string, member: string | undefined) {
    const bindings = await script(file);
    if (!bindings) return [];
    const local = bindings.constants.get(name);
    if (local) return arrayTargets(file, bindings, local, member);
    const imported = bindings.imports.get(name);
    if (!imported) return [];
    const id = index.resolveImport(file, imported.source);
    const module = id === undefined ? undefined : byId.get(id);
    if (!module || module.component) return [];
    const source = await script(module);
    const exported = source?.exports.get(imported.imported);
    const array = exported === undefined ? undefined : source?.constants.get(exported);
    return source && array ? arrayTargets(module, source, array, member) : [];
  }

  function arrayTargets(file: FileFacts, bindings: ScriptBindings, array: Node, member?: string) {
    if (array.type !== "ArrayExpression") return [];
    const targets: string[] = [];
    for (const item of array.elements) {
      const element = unwrapExpression(item, TYPE_AND_PARENS);
      const value = member === undefined ? element : readMember(element, member);
      for (const imported of componentImports(bindings, value)) {
        const target = resolveSfc(file, imported.source, imported.imported);
        if (target) targets.push(target);
      }
    }
    return targets;
  }

  async function typeDeclaration(file: FileFacts, name: string) {
    const bindings = await script(file);
    const local = bindings?.types.get(name);
    if (local) return { file, name, declaration: local };
    const imported = bindings?.typeImports.get(name);
    if (!imported) return;
    const id = index.resolveImport(file, imported.source);
    const module = id === undefined ? undefined : byId.get(id);
    if (!module) return;
    const declaration = (await script(module))?.types.get(imported.imported);
    return declaration && { file: module, name: imported.imported, declaration };
  }

  /** The type a list such as `Step[]`, `Ref<Step[]>` or `readonly Step[]` holds. */
  async function elementType({ file, type }: ScopedType) {
    let current: Node = type;
    let listed = false;
    for (;;) {
      if (current.type === "TSArrayType") {
        listed = true;
        current = current.elementType;
      } else if (current.type === "TSTypeOperator") current = current.typeAnnotation;
      else if (
        current.type === "TSTypeReference" &&
        current.typeName.type === "Identifier" &&
        LIST_WRAPPERS.has(current.typeName.name) &&
        current.typeArguments?.params.length === 1
      ) {
        listed ||= current.typeName.name.endsWith("Array");
        current = current.typeArguments.params[0];
      } else break;
    }
    return listed ? referencedKey(file, current) : undefined;
  }

  async function referencedKey(
    file: FileFacts,
    type: Node | undefined,
  ): Promise<TypeKey | undefined> {
    if (type?.type !== "TSTypeReference" || type.typeName.type !== "Identifier") return;
    const declared = await typeDeclaration(file, type.typeName.name);
    return declared && `${declared.file.path}#${declared.name}`;
  }

  /** What a function typed `type` returns, through a local or imported function type alias. */
  async function returnType({ file, type }: ScopedType): Promise<ScopedType | undefined> {
    let scope = file;
    let current: Node = type;
    if (current.type === "TSTypeReference" && current.typeName.type === "Identifier") {
      const declared = await typeDeclaration(file, current.typeName.name);
      if (declared?.declaration.type !== "TSTypeAliasDeclaration") return;
      scope = declared.file;
      current = declared.declaration.typeAnnotation;
    }
    if (current.type !== "TSFunctionType") return;
    return { file: scope, type: unwrapPromise(current.returnType.typeAnnotation) };
  }

  async function typedObjects(
    file: FileFacts,
    value: Node | null | undefined,
    type: ScopedType | undefined,
    found: Map<Node, TypeKey | undefined>,
  ): Promise<void> {
    const node = unwrapExpression(value, PARENS);
    if (node?.type === "TSSatisfiesExpression" || node?.type === "TSAsExpression")
      return typedObjects(file, node.expression, { file, type: node.typeAnnotation }, found);
    if (node?.type === "ObjectExpression") {
      found.set(node, type && (await referencedKey(type.file, type.type)));
      return;
    }
    if (node?.type === "ArrayExpression") {
      const element =
        type?.type.type === "TSArrayType"
          ? { file: type.file, type: type.type.elementType }
          : undefined;
      for (const item of node.elements) await typedObjects(file, item, element, found);
      return;
    }
    if (
      node?.type !== "ArrowFunctionExpression" &&
      node?.type !== "FunctionExpression" &&
      node?.type !== "FunctionDeclaration"
    )
      return;
    const returned = node.returnType
      ? { file, type: unwrapPromise(node.returnType.typeAnnotation) }
      : type && (await returnType(type));
    if (node.body?.type !== "BlockStatement") return typedObjects(file, node.body, returned, found);
    for (const result of functionReturns(node.body))
      await typedObjects(file, result, returned, found);
  }

  const placementsByMember = new Map<string, Promise<Placement[]>>();

  /** Components placed as `member` in object literals, with the type each object is checked against. */
  function placements(member: string): Promise<Placement[]> {
    let cached = placementsByMember.get(member);
    if (!cached) {
      cached = readPlacements(member);
      placementsByMember.set(member, cached);
    }
    return cached;
  }

  async function readPlacements(member: string): Promise<Placement[]> {
    const placed: Placement[] = [];
    const key = escapeRegExp(member);
    const pattern = new RegExp(`(?<![\\w$.])(?:${key}|(["'])${key}\\1)\\s*:`);
    facts ??= new Map([...byId.values()].map((fact) => [fact.path, fact]));
    for (const file of facts.values()) {
      if (!pattern.test(text(file))) continue;
      const bindings = await script(file);
      if (!bindings) continue;
      const typed = new Map<Node, TypeKey | undefined>();
      const unreached = new Set<Node>();
      for (const statement of bindings.body) {
        const declaration =
          statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
        const declared = new Map<Node, TypeKey | undefined>();
        let name: string | undefined;
        if (declaration?.type === "FunctionDeclaration") {
          name = declaration.id?.name;
          await typedObjects(file, declaration, undefined, declared);
        } else if (declaration?.type === "VariableDeclaration") {
          for (const { id, init } of declaration.declarations) {
            if (id.type === "Identifier") name = id.name;
            const annotation = id.typeAnnotation?.typeAnnotation;
            await typedObjects(file, init, annotation && { file, type: annotation }, declared);
          }
        }
        // A value nothing reads cannot reach the rendered list.
        const reachable = name !== undefined && (await used(file, name));
        for (const [object, type] of declared)
          if (reachable) typed.set(object, type);
          else unreached.add(object);
      }
      for (const statement of bindings.body)
        walk(statement, (node) => {
          if (node.type !== "ObjectExpression" || unreached.has(node)) return;
          for (const imported of componentImports(bindings, readMember(node, member))) {
            const target = resolveSfc(file, imported.source, imported.imported);
            if (target) placed.push({ type: typed.get(node), target });
          }
        });
    }
    return placed;
  }

  function text(file: FileFacts) {
    return session.handlesByPath.get(file.path)?.text ?? "";
  }

  /** Whether a top-level binding is read in its own file or imported by another. */
  async function used(file: FileFacts, name: string) {
    const reads: Node[] = [];
    for (const statement of (await script(file))?.body ?? [])
      walk(statement, (node, parent) => {
        if (reads.length) return false;
        if (node.type === "Identifier" && node.name === name && readsBinding(node, parent))
          reads.push(node);
      });
    const template = (
      session.handlesByPath.get(file.path)?.sfc?.descriptor as SFCDescriptor | undefined
    )?.template?.content;
    if (
      reads.length ||
      new RegExp(`(?<![\\w$.])${escapeRegExp(name)}(?![\\w$])`).test(template ?? "")
    )
      return true;
    const resolves = (from: FileFacts, source: string | undefined) => {
      const id = source === undefined ? undefined : index.resolveImport(from, source);
      return id !== undefined && byId.get(id) === file;
    };
    for (const other of facts?.values() ?? []) {
      if (other === file || !text(other).includes(name)) continue;
      const bindings = await script(other);
      for (const imported of bindings?.imports.values() ?? [])
        if (imported.imported === name && resolves(other, imported.source)) return true;
      // `const { step } = await import('./steps')`
      const seen = { loaded: false, named: false };
      for (const statement of bindings?.body ?? [])
        walk(statement, (node) => {
          if (node.type === "ImportExpression")
            seen.loaded ||= resolves(other, staticString(node.source));
          else if (node.type === "Identifier" && node.name === name) seen.named = true;
        });
      if (seen.loaded && seen.named) return true;
    }
    return false;
  }

  for (const node of components.values()) {
    for (const { loop, boundKeys } of node.facts.dynamicRenders) {
      if (!loop || !boundKeys?.length) continue;
      facts ??= new Map([...byId.values()].map((fact) => [fact.path, fact]));
      const file = facts.get(node.file);
      if (!file) continue;
      const targets = await listTargets(file, loop.list, loop.member);
      const destructuredProp = (await script(file))?.destructuredProps.get(loop.list);
      const prop =
        destructuredProp ??
        (!node.facts.setupBindings.includes(loop.list) &&
        !node.facts.imports.some(({ local }) => local === loop.list)
          ? loop.list
          : undefined);
      if (prop !== undefined && node.facts.props?.some(({ name }) => camelize(name) === prop)) {
        for (const edge of node.callers) {
          const caller = facts.get(edge.from);
          const binding = callerListBinding(edge, prop);
          if (caller && binding) targets.push(...(await listTargets(caller, binding, loop.member)));
        }
      }
      const uncertain: string[] = [];
      if (!targets.length && loop.member !== undefined) {
        const annotation = (await script(file))?.annotations.get(loop.list);
        const slot = annotation && (await elementType({ file, type: annotation }));
        for (const { type, target } of await placements(loop.member)) {
          if (slot && type === slot) targets.push(target);
          else if (!slot || type === undefined) uncertain.push(target);
        }
      }
      for (const target of targets) {
        const callee = components.get(target);
        if (callee) for (const key of boundKeys) (callee.boundContractKeys ??= new Set()).add(key);
      }
      for (const target of uncertain) {
        const callee = components.get(target);
        if (callee)
          for (const key of boundKeys) (callee.unlinkedContractKeys ??= new Set()).add(key);
      }
    }
  }
}

const LIST_WRAPPERS = new Set([
  "Ref",
  "ShallowRef",
  "ComputedRef",
  "Readonly",
  "DeepReadonly",
  "Array",
  "ReadonlyArray",
]);

/** Whether an identifier named like a binding reads it, rather than declaring it or naming a key. */
function readsBinding(node: Node, parent: Node | undefined) {
  switch (parent?.type) {
    case "VariableDeclarator":
    case "FunctionDeclaration":
      return parent.id !== node;
    case "Property":
      return parent.computed || parent.value === node;
    case "MemberExpression":
      return parent.computed || parent.object === node;
    case "ImportSpecifier":
    case "ExportSpecifier":
      return false;
    default:
      return true;
  }
}

function unwrapPromise(type: Node): Node {
  return type.type === "TSTypeReference" &&
    type.typeName.type === "Identifier" &&
    type.typeName.name === "Promise" &&
    type.typeArguments?.params.length === 1
    ? type.typeArguments.params[0]
    : type;
}

/** The values a function body returns, outside nested functions. */
function functionReturns(body: Node): Node[] {
  const results: Node[] = [];
  walk(body, (node) => {
    if (node !== body && /Function/.test(node.type)) return false;
    if (node.type === "ReturnStatement" && node.argument) results.push(node.argument);
  });
  return results;
}

function readBindings(body: ScriptProgram["body"], setup: boolean): ScriptBindings {
  const imports = new Map<string, ScriptImport>();
  const typeImports = new Map<string, ScriptImport>();
  const types = new Map<string, Node>();
  const constants = new Map<string, Node>();
  const annotations = new Map<string, Node>();
  const exports = new Map<string, string>();
  const destructuredProps = new Map<string, string>();
  for (const statement of body) {
    if (statement.type === "ImportDeclaration") {
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") continue;
        const imported = { imported: importedName(specifier), source: statement.source.value };
        typeImports.set(specifier.local.name, imported);
        if (statement.importKind === "type") continue;
        if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
        imports.set(specifier.local.name, imported);
      }
    }
    if (
      statement.type === "ExportDefaultDeclaration" &&
      statement.declaration.type === "Identifier"
    )
      exports.set("default", statement.declaration.name);
    if (
      statement.type === "ExportNamedDeclaration" &&
      !statement.source &&
      statement.exportKind !== "type"
    ) {
      for (const specifier of statement.specifiers) {
        if (specifier.exportKind !== "type" && specifier.local.type === "Identifier") {
          exports.set(moduleExportName(specifier.exported), specifier.local.name);
        }
      }
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (
      declaration?.type === "TSTypeAliasDeclaration" ||
      declaration?.type === "TSInterfaceDeclaration"
    )
      types.set(declaration.id.name, declaration);
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations) {
      const value = unwrapExpression(init, TYPE_AND_PARENS);
      const annotation =
        id.typeAnnotation?.typeAnnotation ??
        (value?.type === "CallExpression" &&
        value.callee.type === "Identifier" &&
        REACTIVE_SOURCES.has(value.callee.name)
          ? value.typeArguments?.params.at(0)
          : undefined);
      if (id.type === "Identifier" && annotation) annotations.set(id.name, annotation);
      if (
        setup &&
        id.type === "ObjectPattern" &&
        value?.type === "CallExpression" &&
        callsIdentifier(value, "defineProps")
      ) {
        for (const property of id.properties) {
          if (property.type !== "Property") continue;
          const name = propertyName(property);
          const local =
            property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          if (name !== undefined && local.type === "Identifier")
            destructuredProps.set(local.name, camelize(name));
        }
      }
      if (declaration.kind !== "const" || id.type !== "Identifier" || !value) continue;
      constants.set(id.name, value);
      if (statement.type === "ExportNamedDeclaration") exports.set(id.name, id.name);
    }
  }
  return { body, imports, typeImports, types, constants, annotations, exports, destructuredProps };
}

const REACTIVE_SOURCES = new Set(["ref", "shallowRef", "computed", "reactive", "shallowReactive"]);

function readMember(item: Node | null | undefined, member: string) {
  if (item?.type !== "ObjectExpression") return;
  for (const property of item.properties.toReversed()) {
    const name = propertyName(property);
    if (name === undefined) return;
    if (name === member)
      return property.type === "Property" && property.kind === "init"
        ? unwrapExpression(property.value, TYPE_AND_PARENS)
        : undefined;
  }
}

/**
 * The SFC imports a value renders: an imported component, `defineAsyncComponent(() => import())`,
 * either through a local constant or `markRaw()`, or a render function that passes its props on
 * with `h(Component, props)` or `h(Component, { ...props })`.
 */
function componentImports(
  bindings: ScriptBindings,
  value: Node | null | undefined,
  seen = new Set<Node>(),
): ScriptImport[] {
  const node = unwrapExpression(value, TYPE_AND_PARENS);
  if (!node || seen.has(node)) return [];
  seen.add(node);
  if (node.type === "Identifier") {
    const imported = bindings.imports.get(node.name);
    if (imported) return [imported];
    return componentImports(bindings, bindings.constants.get(node.name), seen);
  }
  if (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") {
    const props = node.params.at(0);
    if (props?.type !== "Identifier" || !node.body) return [];
    const rendered: ScriptImport[] = [];
    const results = node.body.type === "BlockStatement" ? functionReturns(node.body) : [node.body];
    for (const result of results.flatMap(branches)) {
      const child = unwrapExpression(result, PARENS);
      if (child.type !== "CallExpression" || !callsVue(bindings, child, "h")) continue;
      const component = child.arguments.at(0);
      const data = child.arguments.at(1);
      const passes =
        (data?.type === "Identifier" && data.name === props.name) ||
        (data?.type === "ObjectExpression" &&
          data.properties.some(
            (property) =>
              property.type === "SpreadElement" &&
              property.argument.type === "Identifier" &&
              property.argument.name === props.name,
          ));
      if (passes) rendered.push(...componentImports(bindings, component, seen));
    }
    return rendered;
  }
  if (node.type !== "CallExpression") return [];
  if (callsVue(bindings, node, "markRaw"))
    return componentImports(bindings, node.arguments.at(0), seen);
  if (!callsVue(bindings, node, "defineAsyncComponent")) return [];
  const loader = node.arguments.at(0);
  if (loader?.type !== "ArrowFunctionExpression" || loader.body.type !== "ImportExpression")
    return [];
  const source = staticString(loader.body.source);
  return source === undefined ? [] : [{ source, imported: "default" }];
}

/** The values an expression can evaluate to, through `?:`, `&&`, `||` and `??`. */
function branches(expression: Node): Node[] {
  const node = unwrapExpression(expression, PARENS);
  if (node.type === "ConditionalExpression")
    return [...branches(node.consequent), ...branches(node.alternate)];
  if (node.type === "LogicalExpression") return [...branches(node.left), ...branches(node.right)];
  return [node];
}

function callsVue(bindings: ScriptBindings, call: NodeOf<"CallExpression">, name: string) {
  if (call.callee.type !== "Identifier") return false;
  const imported = bindings.imports.get(call.callee.name);
  return imported?.source === "vue" && imported.imported === name;
}

function callerListBinding({ usage }: ComponentUsageEdge, prop: string) {
  const matches = usage.bindings.filter(({ vnodeKey }) => camelize(vnodeKey) === prop);
  const binding = matches.length === 1 ? matches[0] : undefined;
  const target = binding && !binding.model ? bindingExpression(binding.expression) : undefined;
  if (
    target?.type !== "Identifier" ||
    usage.scope.includes(target.name) ||
    usage.attributes.some(({ name }) => camelize(name) === prop) ||
    usage.spreads.some(
      ({ directive, expression }) =>
        directive === "bind" &&
        objectMayBind(bindingExpression(expression), (key) => camelize(key) === prop),
    )
  )
    return;
  return target.name;
}
