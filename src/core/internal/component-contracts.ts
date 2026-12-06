import type { SFCDescriptor } from "@vue/compiler-sfc";
import {
  importedName,
  moduleExportName,
  propertyName,
  staticString,
  TYPE_AND_PARENS,
  unwrapExpression,
  type Node,
} from "../ast.js";
import type { ComponentNode, ComponentUsageEdge, FileFacts, ScriptProgram } from "../primitives.js";
import { bindingExpression, objectMayBind } from "./component-facts-bindings.js";
import { callsIdentifier } from "./component-facts-props.js";
import { camelize } from "./component-facts.js";
import { loadSourceFile } from "./facts.js";
import type { ScanSession } from "./scan-session.js";
import type { GraphIndex } from "./workspace-graph-index.js";

type ScriptImport = { imported: string; source: string };
type ScriptBindings = {
  imports: Map<string, ScriptImport>;
  constants: Map<string, Node>;
  exports: Map<string, string>;
  destructuredProps: Map<string, string>;
};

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
      const imported = componentImport(bindings, value);
      if (!imported) continue;
      const target = resolveSfc(file, imported.source, imported.imported);
      if (target) targets.push(target);
    }
    return targets;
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
      for (const target of targets) {
        const callee = components.get(target);
        if (callee) for (const key of boundKeys) (callee.boundContractKeys ??= new Set()).add(key);
      }
    }
  }
}

function readBindings(body: ScriptProgram["body"], setup: boolean): ScriptBindings {
  const imports = new Map<string, ScriptImport>();
  const constants = new Map<string, Node>();
  const exports = new Map<string, string>();
  const destructuredProps = new Map<string, string>();
  for (const statement of body) {
    if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") continue;
        if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
        imports.set(specifier.local.name, {
          imported: importedName(specifier),
          source: statement.source.value,
        });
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
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations) {
      const value = unwrapExpression(init, TYPE_AND_PARENS);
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
  return { imports, constants, exports, destructuredProps };
}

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

function componentImport(bindings: ScriptBindings, value: Node | null | undefined) {
  if (value?.type === "Identifier") return bindings.imports.get(value.name);
  if (value?.type !== "CallExpression" || value.callee.type !== "Identifier") return;
  const factory = bindings.imports.get(value.callee.name);
  if (factory?.source !== "vue" || factory.imported !== "defineAsyncComponent") return;
  const loader = value.arguments.at(0);
  if (loader?.type !== "ArrowFunctionExpression" || loader.body.type !== "ImportExpression") return;
  const source = staticString(loader.body.source);
  if (source !== undefined) return { source, imported: "default" };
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
