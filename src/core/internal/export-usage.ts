import { basename, dirname, extname, join, relative, resolve } from "pathe";
import {
  importedName,
  memberName,
  moduleExportName,
  parentOf,
  scopeNode,
  setParent,
  staticString,
  walk,
  type Node,
  type NodeOf,
} from "../ast.js";
import type {
  ExportCall,
  ExportImporter,
  ExportUsage,
  ExportUsageIndex,
  ExportUsageOpenReason,
  ImportGraph,
  NuxtProjectInfo,
} from "../primitives.js";
import { projectOwnedAutoImports } from "./auto-import-edges.js";
import { appAliases } from "./nuxt-import-paths.js";
import { packageEntryCoverage } from "./package-entries.js";
import type { ScanSession } from "./scan-session.js";
import { analyzeScript, scopeDialect, type ScriptScope } from "./script-scope.js";
import { createGraphIndex } from "./workspace-graph-index.js";
import { projectNuxtInventories } from "./workspace-nuxt.js";
import {
  importCandidates,
  isLocalSpecifier,
  isNodeBuiltin,
  packageNameFromSpecifier,
} from "./workspace-dependencies.js";

type Call = NodeOf<"CallExpression">;
type Identifier = NodeOf<"Identifier">;

const SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const LOADER = /import\.meta\.glob|\brequire\s*\(/;
const LITERAL_REQUIRE = /\brequire\s*\(\s*(["'])([^"'`]+)\1\s*\)/g;
// Doctor leaves test files out of the graph, so a test that names a module counts as an importer it
// cannot read: `import`, `vi.mock` and `require` all take a module specifier.
const TEST_FILES = [
  "**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
  "**/{test,tests,__tests__,test-utils}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
];
const VITEST_MODULE_METHODS = new Set([
  "mock",
  "unmock",
  "doMock",
  "doUnmock",
  "importActual",
  "importMock",
]);
const JEST_MODULE_METHODS = new Set([
  "mock",
  "unmock",
  "doMock",
  "doUnmock",
  "dontMock",
  "deepUnmock",
  "setMock",
  "requireActual",
  "requireMock",
  "createMockFromModule",
]);
const REGISTERS_IMPORTS =
  /\baddImports(?:Dir|Sources)?\b|["'`]imports:(?:extend|dirs|sources)["'`]/;
const STRING_LITERAL = /["'`]([^"'`\n$]+)["'`]/g;

const indexes = new WeakMap<ScanSession, ExportUsageIndex>();

/** How the run's exports are used, built once from the import graph and the importers' source. */
export function exportUsageInventory(session: ScanSession, graph: ImportGraph): ExportUsageIndex {
  let index = indexes.get(session);
  if (!index) indexes.set(session, (index = createIndex(session, graph)));
  return index;
}

interface ParsedImporter {
  scope: ScriptScope;
  jsxNames: Set<string>;
}

interface Slot {
  file: string;
  name: string;
}

function visitTestImports(
  file: string,
  text: string,
  readSpecifier: (specifier: string) => void,
  markOpen: () => void,
) {
  const parsed = analyzeScript(text, scopeDialect(file));
  if (!parsed) return markOpen();
  const readSource = (node: Node | null | undefined) => {
    const source = staticString(node);
    if (source !== undefined) readSpecifier(source);
    else markOpen();
  };
  walk(parsed.ast, (node) => {
    if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") {
      readSpecifier(node.source.value);
    } else if (node.type === "ExportNamedDeclaration" && node.source) {
      readSpecifier(node.source.value);
    } else if (node.type === "ImportExpression" || node.type === "TSImportType") {
      readSource(node.source);
    } else if (node.type === "TSExternalModuleReference") {
      readSource(node.expression);
    } else if (node.type === "CallExpression") {
      const { callee, arguments: args } = node;
      if (callee.type === "Identifier" && callee.name === "require") {
        readSource(args[0]);
      } else if (callee.type === "MemberExpression") {
        const method = memberName(callee);
        const receiver = callee.object;
        if (method === "require" && receiver.type === "Identifier" && receiver.name === "module") {
          readSource(args[0]);
        } else if (
          (method === "glob" || method === "globEager") &&
          receiver.type === "MetaProperty" &&
          receiver.meta.name === "import" &&
          receiver.property.name === "meta"
        ) {
          markOpen();
        } else if (method !== undefined && receiver.type === "Identifier") {
          const methods =
            receiver.name === "vi" || receiver.name === "vitest"
              ? VITEST_MODULE_METHODS
              : receiver.name === "jest"
                ? JEST_MODULE_METHODS
                : undefined;
          if (methods?.has(method) && args[0]?.type !== "ImportExpression") readSource(args[0]);
        }
      }
    }
  });
}

function createIndex(session: ScanSession, graph: ImportGraph): ExportUsageIndex {
  const fs = session.ruleInputs.frame().fs;
  const unresolvedSegments = new Set<string>();
  const openPackages = new Set<string>();
  const registered = { paths: [] as string[], segments: new Set<string>() };
  const packageRoots = new Map<string, string>();
  const parsed = new Map<string, ParsedImporter | null>();
  const testImported = new Set<string>();
  const fileReasons = new Map<string, ExportUsageOpenReason[]>();
  const entries = new Map<string, ExportUsage["entry"]>();
  const usages = new Map<string, ExportUsage>();
  const facts = new Map(session.facts.map((fact) => [fact.path, fact]));
  const { registryByProject, registeredSlots } = autoImportBindings(session);

  const packageRoot = (file: string): string => {
    const start = dirname(file);
    const known = packageRoots.get(start);
    if (known !== undefined) return known;
    const root = resolve(session.root);
    let dir = start;
    while (dir.startsWith(root) && !fs.stat(join(dir, "package.json"))?.isFile()) {
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    packageRoots.set(start, dir);
    return dir;
  };

  for (const edge of graph.edges)
    if (!edge.to && !edge.typeOnly && edge.kind !== "auto-import")
      unresolvedSegments.add(lastSegment(edge.specifier));
  for (const fact of session.facts)
    if (fact.dynamicImports.some((item) => item.source === null))
      openPackages.add(packageRoot(fact.path));
  const testFiles = new Set(
    TEST_FILES.flatMap((pattern) => fs.glob(pattern, { exclude: ["**/node_modules/**"] })),
  );
  const testFilePaths = new Set([...testFiles].map((file) => relative(session.root, file)));
  const graphIndex = createGraphIndex(session, fs);
  const factsById = new Map(session.facts.map((fact) => [fact.fileId, fact.path]));
  // A specifier that names a project file marks that file as imported; one that resolves to
  // nothing Doctor can see and is no dependency could be any file, so it opens the test's package.
  const readTestSpecifier = (file: string, specifier: string) => {
    const target = graphIndex.resolveImport({ path: file }, specifier);
    if (target !== undefined) {
      testImported.add(factsById.get(target)!);
      return;
    }
    if (isLocalSpecifier(specifier)) {
      const base = relative(session.root, resolve(dirname(file), specifier));
      if (specifier.startsWith(".") && importCandidates(base).some((c) => testFilePaths.has(c)))
        return;
    } else {
      const name = packageNameFromSpecifier(specifier);
      if (isNodeBuiltin(name) || graphIndex.packageDeps().all.has(name)) return;
    }
    unresolvedSegments.add(lastSegment(specifier));
    openPackages.add(packageRoot(file));
  };
  for (const file of new Set([...graph.files, ...testFiles])) {
    if (!SCRIPT_FILE.test(file)) continue;
    const text = session.handlesByPath.get(file)?.text ?? fs.readText(file);
    if (text && REGISTERS_IMPORTS.test(text)) registerPaths(registered, file, text);
    if (testFiles.has(file)) {
      const markOpen = () => openPackages.add(packageRoot(file));
      if (text === undefined) markOpen();
      else if (text)
        visitTestImports(file, text, (source) => readTestSpecifier(file, source), markOpen);
      continue;
    }
    if (!text || !LOADER.test(text)) continue;
    // A literal `require("./x")` names its target; anything else could load any file in the package.
    for (const literal of text.matchAll(LITERAL_REQUIRE))
      unresolvedSegments.add(lastSegment(literal[2]));
    if (LOADER.test(text.replace(LITERAL_REQUIRE, ""))) openPackages.add(packageRoot(file));
  }

  const parse = (file: string): ParsedImporter | undefined => {
    const known = parsed.get(file);
    if (known !== undefined) return known ?? undefined;
    const text = SCRIPT_FILE.test(file) ? session.handlesByPath.get(file)?.text : undefined;
    const scope = text === undefined ? null : analyzeScript(text, scopeDialect(file));
    let result: ParsedImporter | null = null;
    if (scope) {
      const jsxNames = new Set<string>();
      walk(scope.ast, (node, parent) => {
        if (parent) setParent(node, parent);
        if (node.type === "JSXIdentifier") jsxNames.add(node.name);
      });
      result = { scope, jsxNames };
    }
    parsed.set(file, result);
    return result ?? undefined;
  };

  const reasonsOfFile = (file: string): readonly ExportUsageOpenReason[] => {
    let reasons = fileReasons.get(file);
    if (reasons) return reasons;
    reasons = [];
    const coverage = packageEntryCoverage(fs, session.root, file);
    entries.set(file, coverage.entry);
    if (coverage.entry === "entry") reasons.push("public-entry");
    else if (coverage.deepImportsPossible) reasons.push("public-subpath");
    else if (coverage.entry === "unknown") reasons.push("unknown-package");
    const name = basename(file, extname(file));
    if (
      graph.restrictedSourceSelection ||
      openPackages.has(packageRoot(file)) ||
      testImported.has(file) ||
      unresolvedSegments.has(name) ||
      (name === "index" && unresolvedSegments.has(basename(dirname(file))))
    )
      reasons.push("unseen-importer");
    reasons.push(...autoImportReasons(session, file, registered));
    fileReasons.set(file, reasons);
    return reasons;
  };

  const bindings = new Map<string, ResolvedBinding>();
  const rootBindings = new Map<string, ResolvedBinding>();
  function resolveBinding(slot: Slot): ResolvedBinding {
    const key = slotKey(slot);
    const known = rootBindings.get(key);
    if (known !== undefined) return known;
    const walk = { active: new Set<string>(), cutoffs: 0 };
    const result = resolveExport(slot.file, slot.name, walk);
    if (walk.cutoffs > 0) rootBindings.set(key, result);
    return result;
  }

  function resolveExport(
    file: string,
    name: string,
    walk: { active: Set<string>; cutoffs: number },
  ): ResolvedBinding {
    const key = slotKey({ file, name });
    if (walk.active.has(key)) {
      walk.cutoffs++;
      return null;
    }
    const known = bindings.get(key);
    if (known !== undefined) return known;
    const cutoffsBefore = walk.cutoffs;
    walk.active.add(key);
    try {
      const result = readExport(file, name, walk);
      if (walk.cutoffs === cutoffsBefore) bindings.set(key, result);
      return result;
    } finally {
      walk.active.delete(key);
    }
  }

  function readExport(
    file: string,
    name: string,
    walk: { active: Set<string>; cutoffs: number },
  ): ResolvedBinding {
    const fact = facts.get(file);
    const script = parse(file);
    if (!fact || !script) return false;
    const targetOf = (source: string) =>
      graph
        .importsOf(file)
        .find(
          (edge) =>
            edge.specifier === source &&
            !edge.typeOnly &&
            (edge.kind === "re-export" || edge.kind === "import"),
        )?.to;
    const follow = (source: string, imported: string) => {
      const target = targetOf(source);
      return target ? resolveExport(target, imported, walk) : false;
    };
    const namespaceOf = (source: string) => {
      const target = targetOf(source);
      return target ? JSON.stringify([target]) : false;
    };
    const statements = script.scope.ast.body;
    for (const statement of statements)
      if (
        statement.type === "ExportAllDeclaration" &&
        statement.exportKind !== "type" &&
        statement.exported &&
        moduleExportName(statement.exported) === name
      )
        return namespaceOf(statement.source.value);
    const explicit = fact.exports.find(
      (item) =>
        item.name === name &&
        item.kind === "value" &&
        (item.name !== "*" || item.localName !== undefined),
    );
    if (explicit) {
      const local = explicit.localName ?? name;
      if (explicit.source) return follow(explicit.source, local);
      if (explicit.localName !== undefined)
        for (const statement of statements) {
          if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
          const imported = statement.specifiers.find((specifier) => specifier.local.name === local);
          if (imported?.type === "ImportNamespaceSpecifier")
            return namespaceOf(statement.source.value);
          if (imported?.type === "ImportDefaultSpecifier")
            return follow(statement.source.value, "default");
          if (imported?.type === "ImportSpecifier" && imported.importKind !== "type")
            return follow(statement.source.value, importedName(imported));
        }
      return slotKey({ file, name: local });
    }
    if (name === "default") return null;
    let found: string | null = null;
    for (const statement of statements) {
      if (
        statement.type !== "ExportAllDeclaration" ||
        statement.exportKind === "type" ||
        statement.exported
      )
        continue;
      const candidate = follow(statement.source.value, name);
      if (candidate === false || (candidate !== null && found !== null && found !== candidate))
        return false;
      if (candidate !== null) found = candidate;
    }
    return found;
  }

  return {
    of(file, name) {
      const key = slotKey({ file, name });
      let usage = usages.get(key);
      if (!usage) usages.set(key, (usage = collectUsage({ file, name })));
      return usage;
    },
  };

  function collectUsage(start: Slot): ExportUsage {
    const importers: ExportImporter[] = [];
    const calls: ExportCall[] = [];
    const reExports: Array<{ file: string; name: string }> = [];
    const open = new Set<ExportUsageOpenReason>();
    const seen = new Set<string>();
    const pending: Slot[] = [start];
    seen.add(slotKey(start));
    const visit = (slot: Slot) => {
      const key = slotKey(slot);
      if (seen.has(key)) return;
      seen.add(key);
      reExports.push(slot);
      pending.push(slot);
    };
    for (let slot = pending.shift(); slot; slot = pending.shift()) {
      for (const reason of reasonsOfFile(slot.file)) open.add(reason);
      if (registeredSlots.has(slotKey(slot))) open.add("auto-import-path");
      const specifiersByImporter = new Map<string, Set<string>>();
      for (const edge of graph.importersOf(slot.file)) {
        if (edge.typeOnly || edge.from === slot.file) continue;
        if (edge.kind === "auto-import") {
          const nuxt = session.handlesByPath.get(edge.from)?.project.nuxt;
          const registry = nuxt && registryByProject.get(nuxt);
          const binding =
            registry &&
            edge.autoImportBundle &&
            registry[edge.autoImportBundle]?.get(edge.specifier);
          if (
            !binding ||
            binding.file !== facts.get(slot.file)?.fileId ||
            binding.sourceName !== slot.name
          )
            continue;
          importers.push({ file: edge.from, kind: edge.kind, range: edge.range });
          open.add("auto-import-path");
          continue;
        }
        if (edge.kind === "dynamic-import") {
          importers.push({ file: edge.from, kind: edge.kind, range: edge.range });
          open.add("dynamic-import");
          continue;
        }
        const specifiers = specifiersByImporter.get(edge.from) ?? new Set();
        specifiersByImporter.set(edge.from, specifiers.add(edge.specifier));
      }
      for (const [importer, specifiers] of specifiersByImporter) {
        const file = parse(importer);
        if (!file) {
          const handle = session.handlesByPath.get(importer);
          if (handle?.isVueSfc) {
            const declaration = handle.scriptAst?.body.find(
              (statement) =>
                statement.type === "ImportDeclaration" &&
                statement.importKind !== "type" &&
                specifiers.has(statement.source.value) &&
                statement.specifiers.some((binding) => importsSlot(binding, slot.name)),
            );
            if (declaration)
              importers.push({
                file: importer,
                kind: "import",
                range: session.helpers.rangeFromOffsets(
                  importer,
                  handle.text,
                  declaration.start,
                  declaration.end,
                ),
              });
          }
          open.add("unseen-importer");
          continue;
        }
        const text = session.handlesByPath.get(importer)!.text; // `parse` read this file's handle
        const found = scanImporter(
          importer,
          file,
          specifiers,
          slot,
          calls,
          (name) => visit({ file: importer, name }),
          () => {
            const exported = resolveBinding({ file: importer, name: slot.name });
            if (exported === false) return exported;
            if (exported === null) return null;
            const source = resolveBinding(slot);
            return source === false ? false : source === exported ? exported : null;
          },
          (node) => session.helpers.rangeFromOffsets(importer, text, node.start, node.end),
        );
        for (const reason of found.open) open.add(reason);
        if (found.range) importers.push({ file: importer, kind: found.kind, range: found.range });
      }
    }
    return {
      file: start.file,
      name: start.name,
      entry: entries.get(start.file) ?? "unknown",
      importers,
      calls,
      reExports,
      open: [...open],
    };
  }
}

function importsSlot(binding: NodeOf<"ImportDeclaration">["specifiers"][number], name: string) {
  if (binding.type === "ImportNamespaceSpecifier") return true;
  if (binding.type === "ImportSpecifier" && binding.importKind === "type") return false;
  return importedName(binding) === name;
}

type ResolvedBinding = string | null | false;

function slotKey(slot: Slot): string {
  return JSON.stringify([slot.file, slot.name]);
}

function autoImportBindings(session: ScanSession) {
  const projects = projectNuxtInventories(session.project);
  type BundleRegistries = Partial<
    Record<"nuxt" | "nitro", ReturnType<typeof projectOwnedAutoImports>["owned"]>
  >;
  const registryByProject = new Map<NuxtProjectInfo, BundleRegistries>();
  const registeredSlots = new Set<string>();
  if (projects.length) {
    const facts = new Map(session.facts.map((fact) => [fact.fileId, fact]));
    const index = createGraphIndex(session, session.ruleInputs.frame().fs);
    for (const project of projects) {
      const bundles = {
        nuxt: project.runtimeAutoImportEntries,
        nitro:
          project.nitroAutoImports?.enabled !== false
            ? project.nitroAutoImports?.entries
            : undefined,
      };
      const registries: BundleRegistries = {};
      for (const bundle of ["nuxt", "nitro"] as const) {
        const entries = bundles[bundle];
        if (!entries) continue;
        const aliases = bundle === "nuxt" ? appAliases(project) : [];
        const { owned } = projectOwnedAutoImports(
          entries,
          aliases,
          (path) => index.resolveFile(path),
          facts,
        );
        registries[bundle] = owned;
        for (const binding of owned.values()) {
          const fact = facts.get(binding.file);
          if (fact) registeredSlots.add(slotKey({ file: fact.path, name: binding.sourceName }));
        }
      }
      registryByProject.set(project, registries);
    }
  }
  return { registryByProject, registeredSlots };
}

function lastSegment(specifier: string): string {
  const parts = specifier
    .replace(/[?#].*$/, "")
    .split("/")
    .filter(Boolean);
  const last = parts.at(-1) ?? "";
  return (last === "index" ? (parts.at(-2) ?? last) : last).replace(/\.[cm]?[jt]sx?$/, "");
}

/** The paths a module hands to `addImports`, `addImportsDir` and the `imports:*` hooks. */
function registerPaths(
  registered: { paths: string[]; segments: Set<string> },
  file: string,
  text: string,
): void {
  for (const literal of text.matchAll(STRING_LITERAL)) {
    const value = literal[1];
    if (value.startsWith(".")) registered.paths.push(resolve(dirname(file), value));
    else if (/^[@~#]\/|^\/|\//.test(value)) registered.segments.add(lastSegment(value));
  }
}

function autoImportReasons(
  session: ScanSession,
  file: string,
  registered: { paths: string[]; segments: Set<string> },
): ExportUsageOpenReason[] {
  const reasons: ExportUsageOpenReason[] = [];
  const nuxt = session.handlesByPath.get(file)?.project.nuxt;
  if (nuxt) {
    const server = nuxt.layers.some((layer) =>
      file.startsWith(`${resolve(layer.root, layer.serverDir ?? "server")}/`),
    );
    const nitro = nuxt.nitroAutoImports;
    const unproven = server
      ? nitro?.enabled !== false && !nitro?.authoritative
      : nuxt.autoImportEnabled && (!nuxt.autoImportsAuthoritative || !nuxt.manifest?.isCurrent);
    if (unproven || session.project.evidenceGaps?.some((gap) => gap.source === "vite-doctor/nuxt"))
      reasons.push("auto-import-registry-missing");
    if (scannedDirs(session, nuxt).some((dir) => file.startsWith(`${dir}/`)))
      reasons.push("auto-import-directory");
  }
  const stem = file.replace(/\.[cm]?[jt]sx?$/, "");
  const named = registered.paths.some((path) => {
    const base = path.replace(/\.[cm]?[jt]sx?$/, "");
    return stem === base || stem === `${base}/index` || file.startsWith(`${path}/`);
  });
  if (named || registered.segments.has(lastSegment(file))) reasons.push("auto-import-path");
  return reasons;
}

/** The directories whose exports Nuxt or Nitro inject into other files by name. */
function scannedDirs(session: ScanSession, nuxt: NuxtProjectInfo): string[] {
  const shared = nuxt.layers.flatMap((layer) => {
    const dir = resolve(layer.root, layer.sharedDir ?? "shared");
    return [`${dir}/utils`, `${dir}/types`];
  });
  return [
    ...(nuxt.manifest?.importsDirs ?? []),
    ...(nuxt.nitroAutoImports?.scanDirs ?? []),
    ...shared,
  ].map((dir) => resolve(session.root, dir));
}

interface ImporterScan {
  open: ExportUsageOpenReason[];
  kind: ExportImporter["kind"];
  range?: ExportImporter["range"];
}

/** Reads one importer's statements for `slot`, recording its calls and the names it re-exports. */
function scanImporter(
  path: string,
  file: ParsedImporter,
  specifiers: ReadonlySet<string>,
  slot: Slot,
  calls: ExportCall[],
  forward: (name: string) => void,
  resolveStar: () => ResolvedBinding,
  rangeOf: (node: Node) => ExportImporter["range"],
): ImporterScan {
  const { ast } = file.scope;
  const open: ExportUsageOpenReason[] = [];
  const scan: ImporterScan = { open, kind: "import" };
  const moduleScope = file.scope.scopeManager.globalScope?.childScopes.find(
    (scope) => scope.type === "module",
  );
  const record = (call: Call) => {
    if (call.arguments.some((argument) => argument.type === "SpreadElement"))
      open.push("spread-call");
    else calls.push({ file: path, call, program: ast });
  };
  const useOf = (reference: Identifier, member?: string) => {
    const parent = parentOf(reference);
    if (parent?.type === "TSTypeQuery" || parent?.type === "TSQualifiedName") return;
    // The other half of `import { x }` and `export { x }` is a name, not a use.
    if (
      parent?.type === "ImportSpecifier" ||
      (parent?.type === "ExportSpecifier" &&
        parent.exported === reference &&
        parent.local !== reference)
    )
      return;
    if (member === undefined) {
      const call = calledAs(reference);
      if (call) return record(call);
      if (parent?.type === "ExportSpecifier" && parent.local === reference) {
        if (parent.exportKind !== "type") forward(moduleExportName(parent.exported));
        return;
      }
      if (parent?.type === "ExportDefaultDeclaration") return forward("default");
      return open.push("used-as-value");
    }
    if (parent?.type !== "MemberExpression" || parent.object !== reference || parent.computed)
      return open.push("used-as-value");
    if (parent.property.type !== "Identifier") return open.push("used-as-value");
    if (parent.property.name !== member) return;
    const call = calledAs(parent);
    return call ? record(call) : open.push("used-as-value");
  };
  const bind = (local: Identifier, member?: string) => {
    if (file.jsxNames.has(local.name)) return open.push("used-as-value");
    const variable = moduleScope?.set.get(local.name);
    if (!variable) return open.push("unseen-importer");
    for (const reference of variable.references) {
      if (!reference.isValueReference) continue;
      if (reference.isWrite()) return open.push("used-as-value");
      const identifier = scopeNode(reference.identifier);
      if (identifier.type === "Identifier") useOf(identifier, member);
    }
  };
  for (const statement of ast.body) {
    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type" || !specifiers.has(statement.source.value)) continue;
      for (const specifier of statement.specifiers) {
        if (!importsSlot(specifier, slot.name)) continue;
        scan.range ??= rangeOf(statement);
        bind(
          specifier.local,
          specifier.type === "ImportNamespaceSpecifier" ? slot.name : undefined,
        );
      }
    } else if (statement.type === "ExportNamedDeclaration") {
      if (statement.exportKind === "type" || !statement.source) continue;
      if (!specifiers.has(statement.source.value)) continue;
      for (const specifier of statement.specifiers)
        if (specifier.exportKind !== "type" && moduleExportName(specifier.local) === slot.name) {
          scan.kind = "re-export";
          scan.range ??= rangeOf(statement);
          forward(moduleExportName(specifier.exported));
        }
    } else if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind === "type" || !specifiers.has(statement.source.value)) continue;
      if (statement.exported) open.push("unseen-importer");
      else if (slot.name !== "default") {
        const binding = resolveStar();
        if (binding === false) open.push("unseen-importer");
        if (!binding) continue;
        scan.kind = "re-export";
        scan.range ??= rangeOf(statement);
        forward(slot.name);
      }
    }
  }
  return scan;
}

/** The call whose callee is `node`, looking through `!`. */
function calledAs(reference: Node): Call | undefined {
  let node = reference;
  let parent = parentOf(node);
  while (parent?.type === "TSNonNullExpression") {
    node = parent;
    parent = parentOf(node);
  }
  return parent?.type === "CallExpression" && parent.callee === node ? parent : undefined;
}
