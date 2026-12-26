import type {
  ImportGraph,
  ImportGraphEdge,
  SourceRange,
  RuleContext,
} from "../../../../../core/index.js";
import {
  isFrameworkApiReference,
  isVueCompositionCall,
} from "../../../../../core/internal/doctor-helpers/framework-calls.js";
import { readExportedNuxtOption } from "../../../../../core/internal/nuxt-config.js";
import { expression } from "../../../../typescript/rules/local-evidence.js";
import { readNuxtConfigFile } from "../app-source-directory.js";
import { isClientOnlyPath, isClientPluginRegistration } from "../client-only-files.js";
import { isExplicitPlugin, isNuxtSsrEntryPath, isNuxtStoryPath } from "../file-classification.js";
import { escapeRegExp } from "../../../../../core/internal/utils.js";
import { nearestFunctionOrProgram } from "../../../../../core/rule-authoring.js";
import {
  defaultExportOf,
  parentOf,
  type FunctionNode,
  type Node,
  propertyName,
  walk,
} from "../../../../../core/ast.js";
import { isClientOnlyCallSite, ssrCallSite } from "./call-sites.js";
import {
  autoImportNames,
  hasNamespaceReference,
  importedNames,
  importMatcher,
  reexportedName,
} from "./module-links.js";
import {
  callerNuxt,
  fileSource,
  MAX_DEPTH,
  moduleName,
  type Owner,
  parsedSource,
  registeredLayerRoots,
  type Source,
  sourceFiles,
  sourceRoot,
  type Trace,
  type Use,
} from "./sources.js";
import {
  declares,
  GETTER_READ,
  declaredAtTopLevel,
  functionOwner,
  isComposableName,
  isReference,
  localEvidence,
  isHeldFunction,
  joinReach,
  type Reach,
  reach,
  type StorageConsumers,
  outermostFunction,
  pluginProperty,
  topLevelBinding,
} from "./syntax.js";
import { templateUses } from "./template-uses.js";
import { usesOf } from "./uses.js";

/** A call that runs the function holding a browser global while Nuxt renders on the server. */
export interface SsrCaller {
  file: string;
  line: number;
  callee: string;
  range: SourceRange;
  via?: SsrCaller[];
  imports?: readonly ImportGraphEdge[];
}

/**
 * The call that runs the plain function holding this browser global during SSR, `null` when no
 * call does, or `undefined` when the global is not inside such a function. A function passed as an
 * argument or bound to a component prop counts as used there; one stored in an object, exposed, or
 * provided is not SSR evidence, because Doctor cannot resolve who calls it. A global inside a
 * function the surrounding code stores or returns, such as a menu item's `action`, has an SSR
 * caller only when Doctor traces a call of that function: creating it does not run it.
 */
export function browserGlobalSsrCaller(
  ctx: RuleContext,
  node: Node,
  graph?: ImportGraph,
  initialRender = false,
): SsrCaller | null | undefined {
  const source = fileSource(ctx);
  if (!source) return undefined;
  const fn = outermostFunction(node);
  if (!fn) return undefined;
  const inner = nearestFunctionOrProgram(node);
  if (inner?.type === "FunctionDeclaration" && inner !== fn) {
    const owner = sharedComposableOwner(ctx, source, fn);
    if (owner && isStoredFunction(ctx, source, inner, initialRender, { fn, owner })) return null;
  }
  for (
    let inner = nearestFunctionOrProgram(node);
    inner && inner.type !== "Program";
    inner = nearestFunctionOrProgram(parentOf(inner))
  )
    if (isStoredFunction(ctx, source, inner, initialRender)) return null;
  const entry = clientPluginEntryOwner(ctx, source, fn);
  const owner = entry ?? functionOwner(fn);
  if (
    !owner ||
    (!entry && isComposableName(owner.name) && !requiresNuxtSsrProof(ctx)) ||
    (!source.isModule && owner.exports.length)
  )
    return undefined;
  const caller = findSsrCaller(ctx, source, owner, new Set(), 0, initialRender, graph);
  return entry ? (caller ?? null) : caller;
}

function sharedComposableOwner(ctx: RuleContext, source: Source, fn: FunctionNode): Owner | null {
  const call = parentOf(fn);
  if (call?.type !== "CallExpression" || call.arguments[0] !== fn) return null;
  const nuxt = callerNuxt(ctx, source.file);
  const name = "createSharedComposable";
  if (
    isFrameworkApiReference(
      call.callee,
      name,
      /^(?:.*\/node_modules\/)?@vueuse\/(?:core|shared)(?:\/dist\/index\.[cm]?[jt]s)?$/,
      nuxt,
    )
  )
    return functionOwner(fn, call);
  if (
    !nuxt?.autoImportEnabled ||
    nuxt.manifestPath ||
    nuxt.autoImportsAuthoritative ||
    nuxt.autoImports.has(name) ||
    nuxt.autoImportHasConfiguredResolver ||
    call.callee.type !== "Identifier" ||
    call.callee.name !== name ||
    localEvidence(source.program).binding(call.callee)
  )
    return null;
  const config = readNuxtConfigFile(ctx, sourceRoot(ctx, source.file));
  if (!config) return null;
  const modules = readExportedNuxtOption(config.file, config.text, "modules", undefined, true);
  const imports = readExportedNuxtOption(config.file, config.text, "imports");
  if (imports !== undefined && imports?.type !== "ObjectExpression") return null;
  for (const key of ["autoImport", "imports", "presets"]) {
    const option = readExportedNuxtOption(config.file, config.text, "imports", key);
    if (
      option !== undefined &&
      !(key === "autoImport" && option?.type === "Literal" && option.value === true)
    )
      return null;
  }
  return modules?.type === "ArrayExpression" &&
    modules.elements.some((entry) => entry?.type === "Literal" && entry.value === "@vueuse/nuxt")
    ? functionOwner(fn, call)
    : null;
}

export function isStoredFunction(
  ctx: RuleContext,
  source: Source,
  fn: FunctionNode,
  initialRender: boolean,
  shared?: { fn: FunctionNode; owner: Owner },
): boolean {
  if (!shared && !isHeldFunction(source, fn)) return false;
  let depth = 0;
  const activeDeclarations = new Set<Node>();
  const consumers: StorageConsumers = {
    returned(source, factory, path) {
      if (depth >= MAX_DEPTH) return "unknown";
      depth++;
      try {
        const computed = computedFor(source, factory);
        if (computed) return reach(source, computed, consumers, path, true);
        const owner = shared?.fn === factory ? shared.owner : functionOwner(factory);
        if (!owner) return "unknown";
        const trace: Trace = { ctx, seen: new Set(), hops: 0, storage: "factory" };
        // A use is a call of the factory, so its result holds the function at `path`.
        const resultReach = (use: Use | null): Reach => {
          if (!use) return "unknown";
          if (isClientOnlyPath(use.source.file)) return "stored";
          // A factory call the template renders runs during SSR; follow its result from there.
          if (use.rendered)
            return "type" in use.node && use.node.type === "CallExpression"
              ? reach(use.source, use.node, consumers, path)
              : "unknown";
          if (consumers.clientOnly(use.source, use.node)) return "stored";
          const computed = use.passed && computedFor(use.source, use.node);
          if (computed) return reach(use.source, computed, consumers, path, true);
          return use.passed ? "unknown" : reach(use.source, use.node, consumers, path);
        };
        const uses = function* (): Generator<Use | null> {
          yield* usesOf(trace, source, owner.name, owner.target);
          for (const consumer of exportedFunctionConsumers(ctx, source, owner, true)) {
            if (consumer.reexported || consumer.untraced) yield null;
            else for (const name of consumer.locals) yield* usesOf(trace, consumer.source, name);
          }
        };
        return joinReach(uses(), resultReach);
      } finally {
        depth--;
      }
    },
    template(source, name, path) {
      if (!source.template) return "stored";
      // The template trace follows named paths only; a spread lost where the function sits.
      if (!path) return "unknown";
      const marker = path.indexOf(GETTER_READ);
      const getter = marker !== -1;
      const uses: Use[] = [];
      templateUses(
        {
          ctx,
          seen: new Set(),
          hops: 0,
          storage: "result",
          renderedResult: (source, value, keys) =>
            reach(source, value, consumers, getter ? [...keys, GETTER_READ] : keys) === "called",
        },
        source,
        source.template.children,
        [
          {
            name,
            path: (getter ? path.slice(0, marker) : path).filter((key) => key !== GETTER_READ),
          },
        ],
        false,
        uses,
      );
      // A call node is a call of the stored function; anything else hands it on untraced.
      return joinReach(uses, (use): Reach => {
        if (isClientOnlyPath(use.source.file)) return "stored";
        if (use.rendered && use.invokedResult) return "called";
        if (getter) return "unknown";
        if (!("type" in use.node) || use.node.type !== "CallExpression" || use.passed)
          return "unknown";
        return !use.rendered && consumers.clientOnly(use.source, use.node) ? "stored" : "called";
      });
    },
    clientOnly(source, node) {
      if (isClientOnlyCallSite(ctx, source, node, initialRender)) return true;
      const owner = shared && nearestFunctionOrProgram(node);
      return owner?.type === "FunctionDeclaration" && declarationReach(source, owner) === "stored";
    },
  };
  return shared
    ? fn.type === "FunctionDeclaration" && declarationReach(source, fn) === "stored"
    : reach(source, fn, consumers) !== "called";

  function declarationReach(source: Source, declaration: FunctionNode): Reach {
    const { id } = declaration;
    if (!id || activeDeclarations.has(declaration) || activeDeclarations.size >= MAX_DEPTH)
      return "unknown";
    const evidence = localEvidence(source.program);
    const binding = evidence.binding(id);
    if (
      binding?.node !== id ||
      binding.written ||
      evidence.bindingWrites(binding).length ||
      functionOwner(declaration)?.exports.length
    )
      return "unknown";
    activeDeclarations.add(declaration);
    try {
      const references = joinReach(evidence.references(id).filter(isReference), (ref) =>
        reach(source, ref, consumers),
      );
      return !source.isModule && declaredAtTopLevel(id)
        ? joinReach([references, consumers.template(source, id.name, [])], (item) => item)
        : references;
    } finally {
      activeDeclarations.delete(declaration);
    }
  }

  function computedFor(source: Source, getter: Node) {
    let value = getter;
    for (
      let parent = parentOf(value);
      parent && expression(parent, true) === getter;
      parent = parentOf(value)
    )
      value = parent;
    const call = parentOf(value);
    return call?.type === "CallExpression" &&
      call.arguments[0] === value &&
      isVueCompositionCall(call, "computed", callerNuxt(ctx, source.file))
      ? call
      : null;
  }
}

export function provenBrowserGlobalSsrCaller(ctx: RuleContext, node: Node, graph?: ImportGraph) {
  const source = fileSource(ctx);
  if (!source) return undefined;
  return ssrCallSite(ctx, { source, node, callee: "" }, new Set(), 0, false, graph, true);
}

export function requiresNuxtSsrProof(ctx: RuleContext) {
  return (
    isClientPluginRegistration(ctx, ctx.file.path) ||
    (isNuxtStoryPath(ctx.file.relativePath) && !isExplicitPlugin(ctx))
  );
}

export function ssrImportPath(
  ctx: RuleContext,
  file: string,
  graph?: ImportGraph,
): ImportGraphEdge[] | undefined {
  const pending = [file];
  const nextEdge = new Map<string, ImportGraphEdge | undefined>([[file, undefined]]);
  for (const path of pending) {
    if (isClientOnlyPath(path)) continue;
    if (isNuxtSsrEntryPath(ctx, path)) {
      const imports = [];
      // Each stored edge imports the path it was stored under, so `to` is set.
      for (let edge = nextEdge.get(path); edge; edge = nextEdge.get(edge.to!)) imports.push(edge);
      return imports;
    }
    for (const edge of graph?.importersOf(path) ?? []) {
      if (
        edge.typeOnly ||
        edge.kind === "dynamic-import" ||
        edge.autoImportBundle === "nitro" ||
        nextEdge.has(edge.from)
      )
        continue;
      nextEdge.set(edge.from, edge);
      pending.push(edge.from);
    }
  }
  return undefined;
}

export function clientPluginEntryOwner(
  ctx: RuleContext,
  source: Source,
  fn: FunctionNode,
): Owner | null {
  if (!source.isModule) return null;
  const entry = expression(defaultExportOf(source.program), true);
  const wrapped =
    entry?.type === "CallExpression" &&
    isFrameworkApiReference(
      entry.callee,
      "defineNuxtPlugin",
      /^(?:#app(?:\/nuxt)?|nuxt\/app)$/,
      callerNuxt(ctx, source.file),
    );
  const plugin = wrapped ? expression(entry.arguments[0], true) : entry;
  const setup =
    plugin?.type === "ObjectExpression" && wrapped ? pluginProperty(plugin, "setup") : plugin;
  const owner = functionOwner(fn);
  const matches = (value: Node | null | undefined) => {
    const callback = expression(value, true);
    if (callback === fn) return true;
    if (callback?.type !== "Identifier" || !owner?.target) return false;
    const binding = localEvidence(source.program).binding(callback);
    return binding !== null && binding.node === owner.target && !binding.written;
  };
  const paths: string[][] = [];
  const registrationReferences = new Set<Node>();
  const register = (callback: Node | null | undefined, ...exportPaths: string[][]) => {
    if (!matches(callback)) return;
    paths.push(...exportPaths);
    const reference = expression(callback, true);
    if (reference?.type === "Identifier") registrationReferences.add(reference);
  };
  if (wrapped && plugin?.type === "ObjectExpression") {
    register(setup, [], ["setup"]);
    const hooks = pluginProperty(plugin, "hooks");
    if (hooks?.type === "ObjectExpression") {
      for (const property of hooks.properties) {
        const name = propertyName(property);
        if (
          name !== undefined &&
          property.type === "Property" &&
          pluginProperty(hooks, name) === property.value
        )
          register(property.value, ["hooks", name]);
      }
    }
  } else {
    register(setup, []);
  }
  if (!paths.length || !isClientPluginRegistration(ctx, source.file)) return null;
  return {
    name: owner?.name ?? fn.id?.name ?? "default",
    target: owner?.target ?? fn.id ?? fn,
    exports: [...new Set([...(owner?.exports ?? []), "default"])],
    exportPaths: { name: "default", paths },
    registrationReferences,
  };
}

export function findSsrCaller(
  ctx: RuleContext,
  source: Source,
  owner: Owner,
  visited: Set<string>,
  depth: number,
  initialRender: boolean,
  graph?: ImportGraph,
  positive = false,
): SsrCaller | null | undefined {
  const key = `${source.file}#${owner.target?.start ?? owner.name}`;
  if (depth > MAX_DEPTH) return undefined;
  if (visited.has(key)) return null;
  visited.add(key);
  const trace: Trace = {
    ctx,
    seen: new Set(),
    hops: 0,
    registrationReferences: owner.registrationReferences,
    positive,
  };
  let unresolved = false;
  for (const use of usesOf(trace, source, owner.name, owner.target)) {
    const found = ssrCallSite(ctx, use, visited, depth, initialRender, graph, positive);
    if (found) return found;
    unresolved ||= found === undefined;
  }
  for (const consumer of exportedFunctionConsumers(ctx, source, owner)) {
    const paths = owner.exportPaths?.name === consumer.name ? owner.exportPaths.paths : [[]];
    if (consumer.reexported) {
      const found = findSsrCaller(
        ctx,
        consumer.source,
        {
          name: `${consumer.reexported}#${consumer.name}`,
          exports: [consumer.reexported],
          exportPaths: { name: consumer.reexported, paths },
        },
        visited,
        depth + 1,
        initialRender,
        graph,
        positive,
      );
      if (found) return found;
      unresolved ||= found === undefined;
    }
    for (const local of consumer.locals) {
      for (const path of paths) {
        for (const use of usesOf(trace, consumer.source, local, undefined, path)) {
          const found = ssrCallSite(ctx, use, visited, depth, initialRender, graph, positive);
          if (found) return found;
          unresolved ||= found === undefined;
        }
      }
    }
  }
  return unresolved ? undefined : null;
}

function* exportedFunctionConsumers(
  ctx: RuleContext,
  source: Source,
  owner: Owner,
  includeUntraced = false,
) {
  if (!owner.exports.length || !source.isModule) return;
  const root = sourceRoot(ctx, source.file);
  const nuxt = callerNuxt(ctx, source.file);
  const publicNames = new Map(
    owner.exports.map((name) => [name, autoImportNames(ctx, source.file, root, name)]),
  );
  const names = owner.exports.filter((name) => name !== "default");
  const hasPublicNames = [...publicNames.values()].some((names) => names.length > 0);
  const mentions = new RegExp(
    `(?<![\\w$])(?:${[...names, ...[...publicNames.values()].flat(), moduleName(source.file)].map(escapeRegExp).join("|")})(?![\\w$])`,
  );
  const roots = new Set([root, ...registeredLayerRoots(ctx, nuxt)]);
  for (const file of new Set([...roots].flatMap((dir) => sourceFiles(ctx, dir)))) {
    if (file === source.file) continue;
    const text = ctx.fs.readText(file);
    if (
      !text ||
      !(mentions.test(text) || (includeUntraced && hasPublicNames && text.includes("#imports")))
    )
      continue;
    const caller = parsedSource(ctx, file, text);
    if (!caller) continue;
    const callerInventory = callerNuxt(ctx, file);
    const matchesImport = importMatcher(ctx, file, source.file, callerInventory);
    for (const name of owner.exports) {
      const reexported = caller.isModule && reexportedName(caller.program, name, matchesImport);
      const locals = importedNames(caller.program, name, matchesImport);
      let untraced = includeUntraced && hasNamespaceReference(caller, name, matchesImport);
      if (nuxt ? callerInventory === nuxt : sourceRoot(ctx, file) === root) {
        const matchesAutoImports = (id: string) => id === "#imports";
        for (const publicName of publicNames.get(name) ?? []) {
          locals.push(...importedNames(caller.program, publicName, matchesAutoImports));
          if (callerInventory?.autoImportEnabled && !declares(caller.program, publicName))
            locals.push(publicName);
          untraced ||=
            includeUntraced && hasNamespaceReference(caller, publicName, matchesAutoImports);
        }
      }
      if (reexported || locals.length || untraced)
        yield { source: caller, name, reexported, locals, untraced };
    }
  }
}

export function storageComposableCallSites(ctx: RuleContext, fn: Node) {
  const owner =
    functionOwner(fn) ??
    (parentOf(fn)?.type === "ExportDefaultDeclaration"
      ? { name: "default", exports: ["default"] }
      : null);
  const file = fileSource(ctx);
  if (!owner?.exports.length || !file) return undefined;
  const source: Source = { ...file, template: null, isModule: true };
  const trace: Trace = { ctx, seen: new Set(), hops: 0 };
  const sites = new Map<string, Use>();
  let partial = owner.target ? usesOf(trace, source, owner.name, owner.target).length > 0 : false;
  for (const consumer of exportedFunctionConsumers(ctx, source, owner, true)) {
    partial ||= Boolean(consumer.reexported || consumer.untraced) || consumer.source.isModule;
    for (const local of consumer.locals) {
      const { source: caller } = consumer;
      const binding = topLevelBinding(caller.program, local) ?? null;
      const evidence = localEvidence(caller.program);
      walk(caller.program, (node) => {
        if (
          node.type !== "Identifier" ||
          node.name !== local ||
          node === binding ||
          !isReference(node)
        )
          return;
        if ((evidence.binding(node)?.node ?? null) !== binding) return;
        const parent = parentOf(node);
        if (caller.isModule || parent?.type !== "CallExpression" || parent.callee !== node) {
          partial = true;
          return;
        }
        sites.set(`${caller.file}:${parent.start}`, {
          source: caller,
          node: parent,
          callee: local,
        });
      });
    }
  }
  return { sites: [...sites.values()], partial };
}
