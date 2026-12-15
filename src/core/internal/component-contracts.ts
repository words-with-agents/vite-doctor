import type { SFCDescriptor } from "@vue/compiler-sfc";
import {
  importedName,
  moduleExportName,
  propertyName,
  scopeNode,
  staticString,
  PARENS,
  TYPE_AND_PARENS,
  unwrapExpression,
  walk,
  type Node,
  type NodeOf,
} from "../ast.js";
import type {
  ComponentNode,
  ComponentUsageEdge,
  FileFacts,
  RuleFileSystem,
  ScriptProgram,
  SourceFileHandle,
} from "../primitives.js";
import { bindingExpression, objectMayBind } from "./component-facts-bindings.js";
import { callsIdentifier } from "./component-facts-props.js";
import { camelize } from "./component-facts.js";
import { loadSourceFile, pinSourceFile } from "./facts.js";
import type { ScanSession } from "./scan-session.js";
import { compileDottedTemplateReads } from "./sfc.js";
import { parseScriptResult } from "./script.js";
import { analyzeScriptProgram, type ScopeReference } from "./script-scope.js";
import {
  TemplateNodeType,
  templateExpressionReferences,
  walkTemplateExpressions,
} from "./template.js";
import type { GraphIndex } from "./workspace-graph-index.js";

type ScriptImport = { imported: string; source: string };
type ScriptBindings = {
  body: ScriptProgram["body"];
  reference: (node: Node) => ScopeReference | undefined;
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
type Placement = { type: TypeKey | undefined; target: string };

export async function linkLoopContracts(
  session: ScanSession,
  components: Map<string, ComponentNode>,
  byId: ReadonlyMap<number, FileFacts>,
  index: GraphIndex,
  fs: RuleFileSystem,
  resolveSfc: (from: FileFacts, source: string, imported: string) => string | undefined,
): Promise<void> {
  let facts: Map<string, FileFacts> | undefined;
  const scripts = new Map<string, ScriptBindings>();
  const programs = new Map<string, ScriptProgram | null>();
  const releases = new Map<string, () => void>();
  const pinHandle = (handle: SourceFileHandle) => {
    if (!releases.has(handle.path)) releases.set(handle.path, pinSourceFile(handle));
  };

  async function scriptProgram(file: FileFacts) {
    if (programs.has(file.path)) return programs.get(file.path);
    const handle = session.handlesByPath.get(file.path);
    if (!handle) return;
    pinHandle(handle);
    await loadSourceFile(handle);
    const program = handle.isVueSfc
      ? handle.scriptAst
      : parseScriptResult(file.path, handle.text, undefined, { astType: "ts", range: true }).ast;
    programs.set(file.path, program ?? null);
    return program;
  }

  async function script(file: FileFacts): Promise<ScriptBindings | undefined> {
    const cached = scripts.get(file.path);
    if (cached) return cached;
    const program = await scriptProgram(file);
    if (!program) return;
    const handle = session.handlesByPath.get(file.path);
    if (!handle) return;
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
      const unread = new Set<Node>();
      const declarations = [
        ...[...bindings.variables].map(([name, { id, init }]) => {
          const annotation = id.typeAnnotation?.typeAnnotation;
          return { id, name, value: init, type: annotation && { file, type: annotation } };
        }),
        ...[...bindings.functions].flatMap(([name, value]) =>
          value.id ? [{ id: value.id, name, value, type: undefined }] : [],
        ),
      ];
      for (const { id, name, value, type } of declarations) {
        const found = new Map<Node, TypeKey | undefined>();
        await typedObjects(file, value, type, found);
        // A value nothing reads cannot reach a rendered list.
        const read = found.size > 0 && (await isRead(file, bindings, id, name));
        for (const [object, key] of found) {
          if (read) typed.set(object, key);
          else unread.add(object);
        }
      }
      for (const statement of bindings.body)
        walk(statement, (node) => {
          if (node.type !== "ObjectExpression" || unread.has(node)) return;
          for (const imported of componentImports(bindings, readMember(node, member))) {
            const target = resolveSfc(file, imported.source, imported.imported);
            if (target) placed.push({ type: typed.get(node), target });
          }
        });
    }
    return placed;
  }

  const namespace = Symbol("namespace");
  const star = Symbol("star re-export");
  type ImportedName = string | typeof namespace | typeof star;
  let importedNames: Map<string, Set<ImportedName>> | undefined;

  /** Public names requested from each module by value imports and re-exports. */
  async function importedByPath() {
    if (importedNames) return importedNames;
    const names = (importedNames = new Map<string, Set<ImportedName>>());
    facts ??= new Map([...byId.values()].map((fact) => [fact.path, fact]));
    for (const file of facts.values()) {
      const text = session.handlesByPath.get(file.path)?.text;
      if (!text || (!text.includes("import") && !text.includes("export"))) continue;
      const program = await scriptProgram(file);
      if (!program) continue;
      const add = (source: string | undefined, name: ImportedName) => {
        const id = source === undefined ? undefined : index.resolveImport(file, source);
        const module = id === undefined ? undefined : byId.get(id);
        if (module) names.set(module.path, (names.get(module.path) ?? new Set()).add(name));
      };
      for (const statement of program.body) {
        if (statement.type === "ImportDeclaration" && statement.importKind !== "type") {
          for (const specifier of statement.specifiers) {
            if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
            add(
              statement.source.value,
              specifier.type === "ImportNamespaceSpecifier" ? namespace : importedName(specifier),
            );
          }
        } else if (statement.type === "ExportAllDeclaration" && statement.exportKind !== "type") {
          add(statement.source.value, statement.exported ? namespace : star);
        } else if (
          statement.type === "ExportNamedDeclaration" &&
          statement.source &&
          statement.exportKind !== "type"
        ) {
          for (const specifier of statement.specifiers) {
            if (specifier.exportKind !== "type")
              add(statement.source.value, moduleExportName(specifier.local));
          }
        }
        walk(statement, (node) => {
          if (node.type === "ImportExpression") add(staticString(node.source), namespace);
        });
      }
    }
    return names;
  }

  const templateReads = new Map<string, Set<string>>();

  /** Whether a top-level binding is read in its own file or imported by another. */
  async function isRead(file: FileFacts, bindings: ScriptBindings, id: Node, name: string) {
    const names = (await importedByPath()).get(file.path);
    if (names) {
      for (const [exported, local] of bindings.exports) {
        if (
          local === name &&
          (names.has(exported) ||
            names.has(namespace) ||
            (exported !== "default" && names.has(star)))
        )
          return true;
      }
    }
    const scriptReads: Node[] = [];
    for (const statement of bindings.body) {
      if (statement.type === "ExportDefaultDeclaration" && defaultExportBinding(statement))
        continue;
      walk(statement, (node) => {
        if (scriptReads.length || node.type === "ExportSpecifier") return false;
        if (node.type !== "Identifier" || node.name !== name || node === id) return;
        const ref = bindings.reference(node);
        if (ref?.isRead() && ref.resolved?.defs.some((def) => scopeNode(def.name) === id))
          scriptReads.push(node);
      });
      if (scriptReads.length) return true;
    }
    const handle = session.handlesByPath.get(file.path);
    if (!handle?.isVueSfc) return false;
    let reads = templateReads.get(file.path);
    if (!reads) {
      const names = new Set<string>();
      const candidates = { dottedComponent: false };
      walkTemplateExpressions(
        handle.templateAst,
        (expression, locals) => {
          for (const { id, mode } of templateExpressionReferences(expression)) {
            if (mode !== "w" && !locals.has(id.name)) names.add(id.name);
          }
        },
        undefined,
        (element, locals) => {
          if (element.tag.includes(".")) candidates.dottedComponent = true;
          for (const prop of element.props) {
            if (
              prop.type === TemplateNodeType.ATTRIBUTE &&
              prop.name === "is" &&
              prop.value?.content.includes(".")
            )
              candidates.dottedComponent = true;
            if (
              prop.type === TemplateNodeType.DIRECTIVE &&
              prop.name === "bind" &&
              !prop.exp &&
              prop.arg?.isStatic
            ) {
              const name = camelize(prop.arg.content);
              if (!locals.has(name)) names.add(name);
            }
          }
        },
      );
      if (candidates.dottedComponent) {
        const compiled = compileDottedTemplateReads(handle.sfc, fs);
        if (compiled) {
          const parsed = parseScriptResult(file.path, compiled.inlineSource, "ts", {
            astType: "ts",
            range: true,
          });
          if (parsed.ast && !parsed.errors.length) {
            const scope = analyzeScriptProgram(parsed.ast, "module");
            const setup = scope.scopes.find(
              (scope) => scope.type === "function" && scope.block.range[0] === compiled.setupOffset,
            );
            for (const binding of setup?.variables ?? []) {
              if (binding.references.some((ref) => ref.isValueReference && ref.isRead()))
                names.add(binding.name);
            }
          }
        }
      }
      templateReads.set(file.path, (reads = names));
    }
    return reads.has(name);
  }

  try {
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
            if (caller && binding)
              targets.push(...(await listTargets(caller, binding, loop.member)));
          }
        }
        const uncertain: string[] = [];
        if (loop.member !== undefined) {
          const annotation = bindings?.annotations.get(loop.list);
          const slot = annotation && (await elementType({ file, type: annotation }));
          if (slot !== undefined || !targets.length) {
            for (const { type, target } of await placements(loop.member)) {
              if (slot && type === slot) targets.push(target);
              else if (!slot || type === undefined) uncertain.push(target);
            }
          }
        }
        for (const target of targets) {
          const callee = components.get(target);
          if (callee)
            for (const key of boundKeys) (callee.boundContractKeys ??= new Set()).add(key);
        }
        for (const target of uncertain) {
          const callee = components.get(target);
          if (callee)
            for (const key of boundKeys) (callee.unlinkedContractKeys ??= new Set()).add(key);
        }
      }
    }
  } finally {
    for (const release of releases.values()) release();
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

function defaultExportBinding(statement: NodeOf<"ExportDefaultDeclaration">) {
  const value = unwrapExpression(statement.declaration, TYPE_AND_PARENS);
  return value.type === "Identifier" ? value.name : undefined;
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
    if (statement.type === "ExportDefaultDeclaration") {
      const binding = defaultExportBinding(statement);
      if (binding !== undefined) exports.set("default", binding);
    }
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
        if (statement.type === "ExportNamedDeclaration") exports.set(id.name, id.name);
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
    }
  }
  let references: Map<unknown, ScopeReference> | undefined;
  function reference(node: Node) {
    references ??= new Map(
      analyzeScriptProgram(program, "module").scopes.flatMap((scope) =>
        scope.references
          .filter((ref) => ref.isValueReference)
          .map((ref) => [ref.identifier, ref] as const),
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
        bindings.reference(value)?.resolved?.defs.some((def) => scopeNode(def.name) === props);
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
