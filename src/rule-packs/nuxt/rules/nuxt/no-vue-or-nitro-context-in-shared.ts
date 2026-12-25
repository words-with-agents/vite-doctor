import { builtinModules } from "node:module";
import type { Expression } from "oxc-parser";
import { relative, resolve } from "pathe";
import type { ComponentUsageGraph, ImportGraph, RuleContext } from "../../../../core/index.js";
import {
  isTransformedAppFile,
  runtimeReadFilter,
  runtimeReads,
} from "../../../../core/internal/auto-import-edges.js";
import {
  analyzeScript,
  analyzeVueScriptBlocks,
  scopeDialect,
} from "../../../../core/internal/script-scope.js";
import { scriptNodesOfType } from "../../../../core/internal/script-index.js";
import { loadVueCompilerSfc } from "../../../../core/internal/lazy-parsers.js";
import { createVueScriptForParsing, templateUsedImports } from "../../../../core/internal/sfc.js";
import {
  readStaticConfigOptions,
  staticOptionValue,
} from "../../../nitro/rules/nitro-static-config.js";
import { isNuxtAppSource } from "./nuxt-app-binding.js";
import { excludesRuntime, scriptParents } from "./runtime-branches.js";
import { NUXT_AUTO_IMPORTS, createRule, namePattern, report } from "./shared.js";
import {
  boundaryFile,
  importSource,
  importVisitor,
  isTypeOnly,
  layerFor,
  resolveSpecifier,
  rootLayer,
  sideOf,
  TEST_FILE,
  type BoundaryFile,
  type ImportNode,
} from "./import-boundaries.js";
import {
  importedName,
  moduleExportName,
  parentOf,
  type Node,
  type NodeOf,
  staticString,
  TYPE_AND_PARENS,
  unwrapExpression,
} from "../../../../core/ast.js";

const RULE_ID = "nuxt/shared/no-vue-or-nitro-context-in-shared";
const RUNTIME_PACKAGES = new Set(["vue", "nuxt", "nuxt/app", "h3", "nitropack"]);
const RUNTIME_ALIASES = /^(?:#app|#imports|#ui|nitropack\/runtime|nitro)(?:\/|$)/;
const VUE_PRESET_NAMES =
  "withCtx withDirectives withKeys withMemo withModifiers withScopeId onActivated onBeforeMount onBeforeUnmount onBeforeUpdate onDeactivated onErrorCaptured onMounted onRenderTracked onRenderTriggered onServerPrefetch onUnmounted onUpdated computed customRef isProxy isReactive isReadonly isRef markRaw proxyRefs reactive readonly ref shallowReactive shallowReadonly shallowRef toRaw toRef toRefs triggerRef unref watch watchEffect watchPostEffect watchSyncEffect onWatcherCleanup isShallow effect effectScope getCurrentScope onScopeDispose defineComponent defineAsyncComponent resolveComponent getCurrentInstance h inject hasInjectionContext nextTick provide toValue useModel useAttrs useCssModule useCssVars useSlots useTransitionState useId useTemplateRef useShadowRoot".split(
    " ",
  );
// Bare names that browser polyfill packages also publish, such as `events` or `buffer`; only
// their `node:` form is unambiguous.
const POLYFILLED = new Set(
  "assert buffer console constants crypto domain events http https os path punycode process querystring stream string_decoder sys timers tty url util vm zlib".split(
    " ",
  ),
);
const NODE_BUILTINS = new Set(builtinModules.filter((name) => !POLYFILLED.has(name)));

type Problem = {
  severity?: "warn" | "error";
  source: Node;
  message: string;
  suggestion: string;
};

const IMPORT_TYPES = [
  "ImportDeclaration",
  "ExportAllDeclaration",
  "ExportNamedDeclaration",
  "ImportExpression",
] as const;

export const noVueOrNitroContextInShared = createRule({
  meta: {
    id: RULE_ID,
    title: "Keep shared code runtime-neutral",
    category: "architecture",
    severity: "error",
    confidence: "heuristic-medium",
    fixable: "suggestion",
    docsUrl: "https://nuxt.com/docs/4.x/directory-structure/shared#usage",
    cacheScope: "none",
    requires: { script: true, nuxt: true, crossFile: true },
  },
  async create(ctx) {
    const importer = boundaryFile(ctx);
    if (importer?.side !== "shared" || /\.d\.[cm]?ts$/.test(ctx.file.path)) return;
    const script = ctx.file.scriptAst;
    const hasNodeDependency =
      scriptNodesOfType(script, "MemberExpression").some(isProcessEnvMember) ||
      hasRuntimeImport(script, isNodeImport);
    const hasConfigRead =
      !ctx.file.path.endsWith(".vue") &&
      scriptNodesOfType(script, "CallExpression").some(isRuntimeConfigCall) &&
      hasAppConfigAutoImport(ctx, importer.file);
    const graph =
      hasNodeDependency ||
      hasConfigRead ||
      hasRuntimeImport(script, (specifier) => isAppImport(ctx, specifier, importer))
        ? await ctx.inventory.importGraph()
        : undefined;
    const browserReachable =
      hasNodeDependency && graph && (await hasBrowserImporter(ctx, graph, importer));
    const loadedByAppEntry = hasConfigRead && graph && isStaticAppDependency(ctx, graph, importer);
    const nodeProblems: Problem[] = [];
    const appImports: { source: Expression; specifier: string }[] = [];
    const emit = ({ source, message, suggestion, severity = "error" }: Problem) =>
      report(ctx, source, RULE_ID, message, suggestion, { severity });

    const visitImport = (node: ImportNode) => {
      const source = importSource(node);
      if (!source) return;
      const specifier = staticString(source);
      if (!specifier || isTypeOnly(node)) return;
      if (isRuntimePackage(specifier)) {
        if (specifier === "h3" && importsOnlyH3CreateError(node)) return;
        emit({
          source,
          message: `shared/ code imports ${specifier}, which needs the Vue app or the Nitro runtime. shared/ code should be usable by both without that context.`,
          suggestion:
            "Move Vue composables to app/composables/, Nitro utilities to server/utils/, or keep shared/ pure.",
        });
      } else if (isNodeImport(specifier)) {
        nodeProblems.push({
          source,
          message: `shared/ code imports the Node API ${specifier}, which is not available when the app bundle runs in the browser.`,
          suggestion:
            "Move code that needs Node to server/utils/, or pass its result into the shared function.",
        });
      } else if (isAppImport(ctx, specifier, importer)) {
        appImports.push({ source, specifier });
      }
    };

    const visitEnv = (source: NodeOf<"MemberExpression">) => {
      if (!isProcessEnvRead(ctx, source)) return;
      nodeProblems.push({
        source,
        message:
          "shared/ code reads process.env, which holds the server's environment on the server and is empty or replaced at build time in the browser.",
        suggestion:
          "Pass the value in as a parameter, and read it with useRuntimeConfig() in app/ or server/ code.",
      });
    };

    const finish = () => {
      if (!graph) return;
      const firstProblem = nodeProblems.at(0);
      if (firstProblem && browserReachable) {
        for (const problem of nodeProblems) emit(problem);
      } else if (firstProblem) {
        report(
          ctx,
          firstProblem.source,
          RULE_ID,
          "shared/ code uses Node APIs or reads process.env. Doctor found no app importer reachable from a browser entry in this run.",
          "Move this code to server/utils/, or pass the values into a runtime-neutral shared helper.",
          { severity: "warn" },
        );
      }
      const edges = graph.importsOf(importer.file);
      for (const { source, specifier } of appImports) {
        const target = edges.find((edge) => edge.specifier === specifier && !edge.typeOnly)?.to;
        if (!target || !needsFrameworkRuntime(ctx, graph, target)) continue;
        emit({
          source,
          message: `shared/ code imports ${specifier}, which depends on the Vue app or Nitro runtime.`,
          suggestion: "Move the code both sides need into shared/, or keep the caller in app/.",
        });
      }
    };

    const visitCall = (node: NodeOf<"CallExpression" | "NewExpression">) => {
      const name = ctx.helpers.getCalleeName(node);
      if (!name || !NUXT_AUTO_IMPORTS.has(name)) return;
      const eagerConfigRead =
        loadedByAppEntry &&
        node.type === "CallExpression" &&
        isRuntimeConfigCall(node) &&
        !ctx.helpers.hasLocalBinding(node.callee) &&
        isModuleEvaluation(node);
      emit({
        severity: name === "useRuntimeConfig" && !eagerConfigRead ? "warn" : "error",
        source: node,
        message: eagerConfigRead
          ? "The Nuxt app statically imports this shared module, so useRuntimeConfig() runs before the client app exists."
          : "shared/ code should not call Nuxt app composables or Nitro context helpers.",
        suggestion:
          "Move context-aware logic into app/ or server/ and keep shared/ utilities pure.",
      });
    };
    return {
      ...importVisitor(visitImport),
      MemberExpression: visitEnv,
      CallExpression: visitCall,
      NewExpression: visitCall,
      "Program:exit": finish,
    };
  },
});

function isRuntimeConfigCall(node: NodeOf<"CallExpression">) {
  return (
    !node.optional && node.callee.type === "Identifier" && node.callee.name === "useRuntimeConfig"
  );
}

function hasAppConfigAutoImport(ctx: RuleContext, file: string) {
  const nuxt = ctx.project.nuxt;
  if (!nuxt || !isTransformedAppFile(file, nuxt) || appAutoImportsDisabled(ctx, nuxt)) return false;
  if (/@(?:unimport|imports)-disable\b/.test(ctx.file.text)) return false;
  const entry = nuxt.autoImports.get("useRuntimeConfig");
  if (!entry) return !nuxt.autoImportsAuthoritative;
  return (
    !entry.type &&
    entry.name === "useRuntimeConfig" &&
    (isNuxtAppSource(entry.from, "nuxt") || (entry.from === "#imports" && entry.kind === "nuxt"))
  );
}

function isStaticAppDependency(ctx: RuleContext, graph: ImportGraph, importer: BoundaryFile) {
  const root = rootLayer(ctx);
  const appDir = root.srcDir ?? root.root;
  const entries = new Set([resolve(appDir, "app.vue"), resolve(appDir, "App.vue")]);
  const paths = [importer.file];
  const visited = new Set(paths);
  for (const file of paths) {
    for (const edge of graph.importersOf(file)) {
      if (
        (edge.kind !== "import" && edge.kind !== "re-export") ||
        edge.typeOnly ||
        edge.inlineTypeOnly ||
        edge.clientReachable === false ||
        visited.has(edge.from) ||
        /\.(?:server|island)\.[^/]+$/.test(edge.from) ||
        sideOf(edge.from, layerFor(ctx, edge.from, importer.layers)) === "server"
      )
        continue;
      if (
        edge.kind === "import" &&
        (!edge.range || !retainedStaticImports(ctx, edge.from).has(edge.range.start))
      )
        continue;
      if (entries.has(edge.from)) return true;
      visited.add(edge.from);
      paths.push(edge.from);
    }
  }
  return false;
}

function retainedStaticImports(ctx: RuleContext, file: string): ReadonlySet<number> {
  const key = `${RULE_ID}:retained-static-imports:${file}`;
  const cached = ctx.cache.get<ReadonlySet<number>>(key);
  if (cached) return cached;
  const retained = new Set<number>();
  ctx.cache.set(key, retained);
  const text = ctx.fs.readText(file);
  if (!text) return retained;
  const descriptor = file.endsWith(".vue")
    ? loadVueCompilerSfc().parse(text, { filename: file }).descriptor
    : undefined;
  const typescript = descriptor
    ? [descriptor.script, descriptor.scriptSetup].some((block) => /^tsx?$/.test(block?.lang ?? ""))
    : /\.[cm]?tsx?$/.test(file);
  const scope = descriptor
    ? analyzeVueScriptBlocks(descriptor, text)
    : analyzeScript(text, scopeDialect(file));
  if (!scope) return retained;
  const moduleScope = scope.scopeManager.scopes.find((item) => item.type === "module");
  const isRuntimeRead = runtimeReadFilter(scope);
  const templateCandidates: { start: number; names: string[] }[] = [];
  for (const node of scope.ast.body) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") continue;
    const names = node.specifiers
      .filter(
        (specifier) => specifier.type !== "ImportSpecifier" || specifier.importKind !== "type",
      )
      .map((specifier) => specifier.local.name);
    if (
      !node.specifiers.length ||
      (!typescript && names.length > 0) ||
      names.some((name) => moduleScope?.set.get(name)?.references.some(isRuntimeRead))
    )
      retained.add(node.start);
    else if (descriptor && names.length) templateCandidates.push({ start: node.start, names });
  }
  if (descriptor && templateCandidates.length) {
    const used = templateUsedImports({ file, descriptor }, [
      ...new Set(templateCandidates.flatMap(({ names }) => names)),
    ]);
    for (const { start, names } of templateCandidates)
      if (names.some((name) => used.has(name))) retained.add(start);
  }
  return retained;
}

function isModuleEvaluation(node: Node) {
  for (let parent = parentOf(node); parent; node = parent, parent = parentOf(parent)) {
    switch (parent.type) {
      case "Program":
        return true;
      case "VariableDeclarator":
        if (parent.init !== node) return false;
        break;
      case "LogicalExpression":
        if (parent.left !== node) return false;
        break;
      case "ConditionalExpression":
        if (parent.test !== node) return false;
        break;
      case "CallExpression":
      case "MemberExpression":
        if (parent.optional) return false;
        break;
      case "VariableDeclaration":
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
      case "ExpressionStatement":
      case "AwaitExpression":
      case "BinaryExpression":
      case "UnaryExpression":
      case "SequenceExpression":
      case "TemplateLiteral":
        break;
      default:
        if (unwrapExpression(parent, TYPE_AND_PARENS) === parent) return false;
    }
  }
  return false;
}

function hasRuntimeImport(
  script: RuleContext["file"]["scriptAst"],
  matches: (specifier: string) => boolean,
) {
  return scriptNodesOfType(script, ...IMPORT_TYPES).some((node) => {
    const specifier = staticString(importSource(node));
    return !!specifier && !isTypeOnly(node) && matches(specifier);
  });
}

function isAppImport(ctx: RuleContext, specifier: string, importer: BoundaryFile) {
  const resolved = resolveSpecifier(ctx, specifier, importer);
  return !!resolved && sideOf(resolved, layerFor(ctx, resolved, importer.layers)) === "app";
}

async function hasBrowserImporter(ctx: RuleContext, graph: ImportGraph, importer: BoundaryFile) {
  const { root, nuxt } = ctx.project;
  const manifest = nuxt?.manifest;
  const browserEntries = new Set<string>();
  const serverPlugins = new Set<string>();
  if (manifest?.isCurrent) {
    for (const { file, mode } of manifest.resolvedPlugins ?? [])
      (mode === "server" ? serverPlugins : browserEntries).add(resolve(root, file));
    for (const { file, mode } of manifest.pages ?? [])
      if (file && mode !== "server") browserEntries.add(resolve(root, file));
    for (const file of manifest.resolvedMiddleware ?? []) browserEntries.add(resolve(root, file));
    const registrations = manifest.resolvedComponents ?? [...(nuxt?.components.values() ?? [])];
    const globalNames = new Set(
      registrations.filter((entry) => entry.global).map(({ name }) => name),
    );
    for (const { name, file, mode } of registrations)
      if ((mode === "all" || mode === "client") && globalNames.has(name))
        browserEntries.add(resolve(root, file));
  }
  if (browserEntries.has(importer.file)) return true;
  const paths = [importer.file];
  const visited = new Set(paths);
  const visit = (from: string) => {
    if (
      visited.has(from) ||
      serverPlugins.has(from) ||
      /\.(?:server|island)(?:\.global)?\.[^/]+$/.test(from)
    )
      return false;
    if (TEST_FILE.test(relative(root, from))) return false;
    const layer = layerFor(ctx, from, importer.layers);
    if (sideOf(from, layer) === "server") return false;
    if (browserEntries.has(from) || isConventionalBrowserEntry(from, layer)) return true;
    visited.add(from);
    paths.push(from);
    return false;
  };
  let components: ComponentUsageGraph | undefined;
  for (const file of paths) {
    for (const edge of graph.importersOf(file)) {
      if (edge.typeOnly || edge.clientReachable === false || visited.has(edge.from)) continue;
      const { from, range } = edge;
      if (edge.kind === "dynamic-import" && range && serverOnlyImports(ctx, from).has(range.start))
        continue;
      if (visit(from)) return true;
    }
    if (file.endsWith(".vue")) {
      components ??= await ctx.inventory.componentUsage();
      for (const edge of components.components.get(file)?.callers ?? []) {
        if (edge.nuxtRuntimeBinding && edge.nuxtMode !== "server" && visit(edge.from)) return true;
      }
    }
  }
  return false;
}

function isConventionalBrowserEntry(file: string, layer: BoundaryFile["layer"]) {
  const srcDir = layer.srcDir;
  const dirs = srcDir ? [srcDir] : [resolve(layer.root, "app"), layer.root];
  return dirs.some((dir) => {
    const path = relative(dir, file);
    return (
      /^(?:(?:app|error)\.vue|(?:pages|layouts)\/.+\.vue)$/.test(path) ||
      /^(?:plugins\/(?:[^/]+\/index|[^/]+)|middleware\/[^/]+)\.[cm]?[jt]sx?$/.test(path)
    );
  });
}

function serverOnlyImports(ctx: RuleContext, file: string): Set<number> {
  const key = `${RULE_ID}:server-only-imports:${file}`;
  const cached = ctx.cache.get<Set<number>>(key);
  if (cached) return cached;
  const serverOnly = new Set<number>();
  ctx.cache.set(key, serverOnly);
  const text = ctx.fs.readText(file);
  if (!text) return serverOnly;
  const script = file.endsWith(".vue")
    ? createVueScriptForParsing(
        loadVueCompilerSfc().parse(text, { filename: file }).descriptor,
        text,
      )
    : undefined;
  const scope = analyzeScript(
    script?.text ?? text,
    scopeDialect(file, script?.lang === "jsx" || script?.lang === "tsx"),
  );
  if (!scope) return serverOnly;
  const parents = scriptParents(scope);
  for (const node of scriptNodesOfType(scope.ast, "ImportExpression"))
    if (excludesRuntime(parents, node, scope, "client", () => false)) serverOnly.add(node.start);
  return serverOnly;
}

function needsFrameworkRuntime(ctx: RuleContext, graph: ImportGraph, root: string): boolean {
  const paths = [root];
  const visited = new Set(paths);
  for (const file of paths) {
    if (file.endsWith(".vue") || callsContextHelper(ctx, file)) return true;
    for (const edge of graph.importsOf(file)) {
      if (edge.typeOnly) continue;
      if (isRuntimePackage(edge.specifier)) return true;
      if (!edge.to || visited.has(edge.to)) continue;
      visited.add(edge.to);
      paths.push(edge.to);
    }
  }
  return false;
}

function callsContextHelper(ctx: RuleContext, file: string): boolean {
  const nuxt = ctx.project.nuxt;
  if (!nuxt || !isTransformedAppFile(file, nuxt)) return false;
  if (appAutoImportsDisabled(ctx, nuxt)) return false;
  const key = `${RULE_ID}:framework-auto-imports`;
  let names = ctx.cache.get<{ pattern: RegExp; values: Set<string> }>(key);
  if (!names) {
    const entries = nuxt.runtimeAutoImportEntries ?? nuxt.autoImportEntries ?? [];
    const registry = new Map(
      entries.filter((entry) => !entry.type).map((entry) => [entry.as ?? entry.name, entry]),
    );
    const values = new Set(
      nuxt.autoImportsAuthoritative ? [] : [...NUXT_AUTO_IMPORTS, ...VUE_PRESET_NAMES],
    );
    if (nuxt.autoImportsAuthoritative || !nuxt.manifest?.hasManifest) {
      for (const [name, entry] of registry) {
        if (
          isRuntimePackage(entry.from) ||
          /(?:^|\/)node_modules\/(?:vue|nuxt|h3|nitropack)(?:\/|$)/.test(entry.from)
        )
          values.add(name);
      }
    }
    if (!values.size) return false;
    names = { pattern: namePattern([...values]), values };
    ctx.cache.set(key, names);
  }
  const text = ctx.fs.readText(file);
  if (!text || /@(?:unimport|imports)-disable\b/.test(text)) return false;
  if (!text.includes("\\u") && !names.pattern.test(text)) return false;
  const scope = analyzeScript(text, scopeDialect(file));
  return (
    !!scope && runtimeReads(scope).some((reference) => names.values.has(reference.identifier.name))
  );
}

function appAutoImportsDisabled(
  ctx: RuleContext,
  nuxt: NonNullable<RuleContext["project"]["nuxt"]>,
) {
  return nuxt.autoImportsAuthoritative
    ? !nuxt.autoImportEnabled
    : staticOptionValue(
        readStaticConfigOptions(ctx, "nuxt"),
        (path) => path.join(".") === "imports.autoImport",
      ) === false;
}

function isRuntimePackage(specifier: string) {
  return RUNTIME_PACKAGES.has(specifier) || RUNTIME_ALIASES.test(specifier);
}

function importsOnlyH3CreateError(node: ImportNode) {
  if (node.type === "ImportDeclaration") {
    return (
      node.specifiers.length > 0 &&
      node.specifiers.every(
        (specifier) =>
          specifier.type === "ImportSpecifier" &&
          (specifier.importKind === "type" || importedName(specifier) === "createError"),
      )
    );
  }
  return (
    node.type === "ExportNamedDeclaration" &&
    node.specifiers.length > 0 &&
    node.specifiers.every(
      (specifier) =>
        specifier.exportKind === "type" || moduleExportName(specifier.local) === "createError",
    )
  );
}

function isNodeImport(specifier: string) {
  return specifier.startsWith("node:") || NODE_BUILTINS.has(specifier);
}

function isProcessEnvMember(node: NodeOf<"MemberExpression">) {
  return (
    (node.computed ? staticString(node.property) : node.property.name) === "env" &&
    node.object.type === "Identifier" &&
    node.object.name === "process"
  );
}

// `process.env.NODE_ENV` is replaced at build time on both sides.
function isProcessEnvRead(ctx: RuleContext, node: NodeOf<"MemberExpression">) {
  if (!isProcessEnvMember(node)) return false;
  if (ctx.helpers.isTypeOnlyContext(node) || ctx.helpers.hasLocalBinding(node.object)) return false;
  const parent = node.parent ?? parentOf(node);
  const access = parent?.type === "MemberExpression" && parent.object === node ? parent : node;
  if (isWriteOnly(access)) return false;
  return access === node || node.computed || access.computed || access.property.name !== "NODE_ENV";
}

function isWriteOnly(node: Node) {
  const parent = node.parent ?? parentOf(node);
  return (
    (parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=") ||
    (parent?.type === "UnaryExpression" && parent.operator === "delete" && parent.argument === node)
  );
}
