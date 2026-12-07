import type { SFCDescriptor } from "@vue/compiler-sfc";
import {
  importedName,
  memberName,
  moduleExportName,
  propertyName,
  scopeNode,
  staticString,
  PARENS,
  TYPE_AND_PARENS,
  TYPE_PARENS_CHAIN_AWAIT,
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
import { parseScriptResult } from "./script.js";
import { analyzeScriptProgram, type ScopeVariable } from "./script-scope.js";
import { templateExpressionReferences, walkTemplateExpressions } from "./template.js";
import type { GraphIndex } from "./workspace-graph-index.js";

type ScriptImport = { imported: string; source: string };
type ScriptBindings = {
  body: ScriptProgram["body"];
  reference: (node: Node) => ScopeVariable | null | undefined;
  variables: Map<string, NodeOf<"VariableDeclarator">>;
  functions: Map<string, NodeOf<"FunctionDeclaration">>;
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
type Placement = { object: Node; type: TypeKey | undefined; target: string };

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
    const program = handle.isVueSfc
      ? handle.scriptAst
      : parseScriptResult(file.path, handle.text, undefined, { astType: "ts", range: true }).ast;
    if (!program) return;
    const setup = (handle.sfc?.descriptor as SFCDescriptor | undefined)?.scriptSetup;
    if (handle.isVueSfc && !setup) return;
    const body = setup
      ? program.body.filter(
          ({ start }) => start >= setup.loc.start.offset && start < setup.loc.end.offset,
        )
      : program.body;
    const bindings = readBindings(program, body, setup != null);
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
    if (!isFunction(node)) return;
    const returned = node.returnType
      ? { file, type: unwrapPromise(node.returnType.typeAnnotation) }
      : type && (await returnType(type));
    for (const result of functionResults(node)) await typedObjects(file, result, returned, found);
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
    facts ??= new Map([...byId.values()].map((fact) => [fact.path, fact]));
    for (const file of facts.values()) {
      const text = session.handlesByPath.get(file.path)?.text;
      if (text === undefined || (!text.includes(member) && !text.includes("\\"))) continue;
      const bindings = await script(file);
      if (!bindings) continue;
      const typed = new Map<Node, TypeKey | undefined>();
      for (const { id, init } of bindings.variables.values()) {
        const annotation = id.typeAnnotation?.typeAnnotation;
        await typedObjects(file, init, annotation && { file, type: annotation }, typed);
      }
      for (const declaration of bindings.functions.values())
        await typedObjects(file, declaration, undefined, typed);
      for (const statement of bindings.body)
        walk(statement, (node) => {
          if (node.type !== "ObjectExpression") return;
          for (const imported of componentImports(bindings, readMember(node, member))) {
            const target = resolveSfc(file, imported.source, imported.imported);
            if (target) placed.push({ object: node, type: typed.get(node), target });
          }
        });
    }
    return placed;
  }

  async function moduleBinding(file: FileFacts, imported: ScriptImport) {
    const id = index.resolveImport(file, imported.source);
    const module = id === undefined ? undefined : byId.get(id);
    if (!module || module.component) return;
    const bindings = await script(module);
    const name = bindings?.exports.get(imported.imported);
    if (!bindings || name === undefined) return;
    const value = bindings.functions.get(name) ?? bindings.constants.get(name);
    if (value) return { file: module, bindings, value };
  }

  function localValue(script: ScriptBindings, identifier: NodeOf<"Identifier">) {
    const definitions = script.reference(identifier)?.defs;
    if (definitions?.length !== 1) return;
    const definition = definitions[0];
    const node = scopeNode(definition.node);
    const parent = scopeNode(definition.parent);
    if (node.type === "FunctionDeclaration") return node;
    if (
      node.type === "VariableDeclarator" &&
      node.id.type === "Identifier" &&
      parent?.type === "VariableDeclaration" &&
      parent.kind === "const"
    )
      return node.init;
  }

  async function listObjects(file: FileFacts, bindings: ScriptBindings, list: string) {
    const objects = new Set<Node>();
    const declaration = bindings.variables.get(list);
    if (!declaration) return objects;
    const visited = {
      list: new Set<Node>(),
      entry: new Set<Node>(),
    };
    const thenSources = new Map<Node, Node>();

    async function resolveValue(
      file: FileFacts,
      script: ScriptBindings,
      identifier: NodeOf<"Identifier">,
    ) {
      const definitions = script.reference(identifier)?.defs;
      if (definitions?.length !== 1) return;
      if (definitions[0].type === "ImportBinding") {
        const imported = script.imports.get(identifier.name);
        if (imported) return moduleBinding(file, imported);
      }
      const value = localValue(script, identifier);
      if (value) return { file, bindings: script, value };
    }

    async function read(
      file: FileFacts,
      script: ScriptBindings,
      value: Node | null | undefined,
      kind: keyof typeof visited,
    ): Promise<void> {
      const current = unwrapExpression(value, TYPE_PARENS_CHAIN_AWAIT);
      if (!current || visited[kind].has(current)) return;
      visited[kind].add(current);
      if (current.type === "Identifier") {
        const resolved = await resolveValue(file, script, current);
        if (resolved) return read(resolved.file, resolved.bindings, resolved.value, kind);
        const definition = script.reference(current)?.defs.at(0);
        const node = scopeNode(definition?.node);
        if (
          definition?.type === "Parameter" &&
          isFunction(node) &&
          scopeNode(definition.name) === node.params[0]
        )
          return readCall(file, script, thenSources.get(node), kind);
      }
      if (current.type === "ConditionalExpression") {
        await read(file, script, current.consequent, kind);
        await read(file, script, current.alternate, kind);
      } else if (current.type === "ArrayExpression" && kind === "list") {
        for (const item of current.elements)
          if (item?.type === "SpreadElement") await read(file, script, item.argument, "list");
          else await read(file, script, item, "entry");
      } else if (current.type === "ObjectExpression" && kind === "entry") objects.add(current);
      else if (current.type === "CallExpression") await readCall(file, script, current, kind);
    }

    async function readCall(
      file: FileFacts,
      script: ScriptBindings,
      call: Node | undefined,
      kind: "list" | "entry",
    ) {
      if (call?.type !== "CallExpression" || call.callee.type !== "Identifier") return;
      const callee = call.callee;
      const definition = script.reference(callee)?.defs.at(0);
      const imported = definition?.type === "ImportBinding" && script.imports.get(callee.name);
      const reactive = imported
        ? imported.source === "vue"
          ? imported.imported
          : ""
        : !definition
          ? callee.name
          : "";
      if (kind === "list" && REACTIVE_SOURCES.has(reactive)) {
        const initial = call.arguments[0];
        if (reactive === "computed") {
          if (isFunction(initial))
            for (const result of functionResults(initial)) await read(file, script, result, kind);
        } else await read(file, script, initial, kind);
        return;
      }
      const resolved = await resolveValue(file, script, callee);
      const fn = unwrapExpression(resolved?.value, TYPE_AND_PARENS);
      if (!resolved || !isFunction(fn) || fn.generator) return;
      for (const result of functionResults(fn))
        await read(resolved.file, resolved.bindings, result, kind);
    }

    const inputs: { value: Node | null | undefined; kind: "list" | "entry" }[] = [
      { value: declaration.init, kind: "list" },
    ];
    function isList(node: Node) {
      const root =
        node.type === "MemberExpression" && memberName(node) === "value" ? node.object : node;
      return (
        root.type === "Identifier" &&
        bindings
          .reference(root)
          ?.defs.some((definition) => scopeNode(definition.node) === declaration)
      );
    }
    const called = new Set<FunctionNode>();
    function enqueue(value: Node | null | undefined) {
      const fn = unwrapExpression(value, TYPE_AND_PARENS);
      if (isFunction(fn) && !fn.generator) called.add(fn);
    }
    function enqueueLocal(expression: Node | undefined) {
      const value = unwrapExpression(expression, TYPE_AND_PARENS);
      enqueue(value?.type === "Identifier" ? localValue(bindings, value) : value);
    }
    function collect(root: Node) {
      walk(root, (node) => {
        if (isFunction(node)) return false;
        if (node.type === "AssignmentExpression" && node.operator === "=" && isList(node.left))
          inputs.push({ value: node.right, kind: "list" });
        if (node.type !== "CallExpression") return;
        const callee = unwrapExpression(node.callee, TYPE_AND_PARENS);
        enqueueLocal(callee);
        if (isVueLifecycleHook(bindings, callee)) enqueueLocal(node.arguments[0]);
        if (callee.type !== "MemberExpression") return;
        const method = memberName(callee);
        if ((method === "push" || method === "unshift") && isList(callee.object))
          for (const arg of node.arguments)
            if (arg.type === "SpreadElement") inputs.push({ value: arg.argument, kind: "list" });
            else inputs.push({ value: arg, kind: "entry" });
        const callback = node.arguments[0];
        if (method === "then" && isFunction(callback) && !callback.generator) {
          thenSources.set(callback, callee.object);
          called.add(callback);
        }
      });
    }
    for (const statement of bindings.body) collect(statement);
    const template = session.handlesByPath.get(file.path)?.templateAst;
    walkTemplateExpressions(template, (ast, locals, mode) => {
      if (mode !== "handler") return;
      const references = new Set(
        templateExpressionReferences(ast)
          .map(({ id }) => id)
          .filter(({ name }) => name !== "$event" && !locals.has(name)),
      );
      function enqueueSetup(expression: Node) {
        const value = unwrapExpression(expression, TYPE_AND_PARENS);
        if (value.type !== "Identifier" || !references.has(value)) return;
        enqueue(bindings.functions.get(value.name) ?? bindings.constants.get(value.name));
      }
      const handler = unwrapExpression(ast, TYPE_AND_PARENS);
      if (handler.type === "Identifier") enqueueSetup(handler);
      const body = isFunction(handler) ? (handler.generator ? undefined : handler.body) : handler;
      if (!body) return;
      walk(body, (node) => {
        if (isFunction(node)) return false;
        if (node.type === "CallExpression") enqueueSetup(node.callee);
      });
    });
    for (const fn of called) if (fn.body) collect(fn.body);
    for (const { value, kind } of inputs) await read(file, bindings, value, kind);
    return objects;
  }

  for (const node of components.values()) {
    for (const { loop, boundKeys } of node.facts.dynamicRenders) {
      if (!loop || !boundKeys?.length) continue;
      facts ??= new Map([...byId.values()].map((fact) => [fact.path, fact]));
      const file = facts.get(node.file);
      if (!file) continue;
      const targets = await listTargets(file, loop.list, loop.member);
      const bindings = await script(file);
      const destructuredProp = bindings?.destructuredProps.get(loop.list);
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
      if (loop.member !== undefined) {
        const annotation = bindings?.annotations.get(loop.list);
        const slot = annotation && (await elementType({ file, type: annotation }));
        if (slot !== undefined || !targets.length) {
          const objects =
            slot !== undefined && bindings
              ? await listObjects(file, bindings, loop.list)
              : undefined;
          for (const { object, type, target } of await placements(loop.member)) {
            if (slot && type === slot && objects?.has(object)) targets.push(target);
            else if (!slot || type === undefined || type === slot) uncertain.push(target);
          }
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

const VUE_LIFECYCLE_HOOKS = new Set([
  "onBeforeMount",
  "onMounted",
  "onBeforeUpdate",
  "onUpdated",
  "onBeforeUnmount",
  "onUnmounted",
  "onActivated",
  "onDeactivated",
  "onErrorCaptured",
  "onRenderTracked",
  "onRenderTriggered",
  "onServerPrefetch",
]);

function isVueLifecycleHook(bindings: ScriptBindings, callee: Node) {
  const identifier = callee.type === "MemberExpression" ? callee.object : callee;
  if (identifier.type !== "Identifier") return false;
  const definition = bindings.reference(identifier)?.defs.at(0);
  if (definition?.type !== "ImportBinding") return false;
  const declaration = scopeNode(definition.parent);
  const specifier = scopeNode(definition.node);
  if (
    declaration.type !== "ImportDeclaration" ||
    declaration.importKind === "type" ||
    declaration.source.value !== "vue"
  )
    return false;
  const hook =
    callee.type === "MemberExpression"
      ? specifier.type === "ImportNamespaceSpecifier" && memberName(callee)
      : specifier.type === "ImportSpecifier" &&
        specifier.importKind !== "type" &&
        importedName(specifier);
  return typeof hook === "string" && VUE_LIFECYCLE_HOOKS.has(hook);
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

function unwrapPromise(type: Node): Node {
  return type.type === "TSTypeReference" &&
    type.typeName.type === "Identifier" &&
    type.typeName.name === "Promise" &&
    type.typeArguments?.params.length === 1
    ? type.typeArguments.params[0]
    : type;
}

type FunctionNode = NodeOf<
  "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration"
>;

function isFunction(node: Node | null | undefined): node is FunctionNode {
  return (
    node?.type === "ArrowFunctionExpression" ||
    node?.type === "FunctionExpression" ||
    node?.type === "FunctionDeclaration"
  );
}

/** The values a function body returns, outside nested functions. */
function functionResults({ body }: FunctionNode): Node[] {
  if (!body) return [];
  if (body.type !== "BlockStatement") return [body];
  const results: Node[] = [];
  walk(body, (node) => {
    if (isFunction(node)) return false;
    if (node.type === "ReturnStatement" && node.argument) results.push(node.argument);
  });
  return results;
}

function readBindings(
  program: ScriptProgram,
  body: ScriptProgram["body"],
  setup: boolean,
): ScriptBindings {
  const imports = new Map<string, ScriptImport>();
  const typeImports = new Map<string, ScriptImport>();
  const types = new Map<string, Node>();
  const variables = new Map<string, NodeOf<"VariableDeclarator">>();
  const functions = new Map<string, NodeOf<"FunctionDeclaration">>();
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
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      const { name } = declaration.id;
      functions.set(name, declaration);
      if (statement.type === "ExportNamedDeclaration") exports.set(name, name);
      if (statement.type === "ExportDefaultDeclaration") exports.set("default", name);
    }
    if (
      declaration?.type === "TSTypeAliasDeclaration" ||
      declaration?.type === "TSInterfaceDeclaration"
    )
      types.set(declaration.id.name, declaration);
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const declarator of declaration.declarations) {
      const { id, init } = declarator;
      const value = unwrapExpression(init, TYPE_AND_PARENS);
      const annotation =
        id.typeAnnotation?.typeAnnotation ??
        (value?.type === "CallExpression" &&
        value.callee.type === "Identifier" &&
        REACTIVE_SOURCES.has(value.callee.name)
          ? value.typeArguments?.params.at(0)
          : undefined);
      if (id.type === "Identifier") {
        variables.set(id.name, declarator);
        if (annotation) annotations.set(id.name, annotation);
      }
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
  let references: Map<unknown, ScopeVariable | null> | undefined;
  function reference(node: Node) {
    references ??= new Map(
      analyzeScriptProgram(program, "module").scopes.flatMap((scope) =>
        scope.references
          .filter((ref) => ref.isValueReference)
          .map((ref) => [ref.identifier, ref.resolved] as const),
      ),
    );
    return references.get(node);
  }
  return {
    body,
    reference,
    variables,
    functions,
    imports,
    typeImports,
    types,
    constants,
    annotations,
    exports,
    destructuredProps,
  };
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
  if (isFunction(node)) {
    const props = node.params.at(0);
    if (props?.type !== "Identifier" || !node.body) return [];
    const rendered: ScriptImport[] = [];
    function render(result: Node) {
      const child = unwrapExpression(result, TYPE_AND_PARENS);
      if (child.type === "ConditionalExpression") {
        render(child.consequent);
        render(child.alternate);
      }
      if (child.type !== "CallExpression" || !callsVue(bindings, child, "h")) return;
      const component = child.arguments.at(0);
      const data = child.arguments.at(1);
      const isProps = (value: Node | undefined) =>
        value?.type === "Identifier" &&
        bindings.reference(value)?.defs.some((def) => scopeNode(def.name) === props);
      const passes =
        isProps(data) ||
        (data?.type === "ObjectExpression" &&
          data.properties.some(
            (property) => property.type === "SpreadElement" && isProps(property.argument),
          ));
      if (passes) rendered.push(...componentImports(bindings, component, seen));
    }
    for (const result of functionResults(node)) render(result);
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
