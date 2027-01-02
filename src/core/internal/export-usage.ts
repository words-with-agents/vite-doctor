import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "pathe";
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
  RuleFileSystem,
  NuxtProjectInfo,
} from "../primitives.js";
import type { ProjectInfo } from "../project-info.js";
import { projectOwnedAutoImports } from "./auto-import-edges.js";
import { appAliases } from "./nuxt-import-paths.js";
import { loadProjectTypeScript, recordMissingTypeScript } from "./project-typescript.js";
import { VITE_CONFIG_FILES } from "./vite-config-file.js";
import { isRecord } from "./utils.js";
import {
  packageEntryCoverage,
  packageEntryStatus,
  type EntrySourceCandidates,
} from "./package-entries.js";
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
const POSSIBLE_LOADER =
  /\b(?:import|export|meta|require|mock|unmock|doMock|doUnmock|importActual|importMock|importOriginal|requireActual|requireMock|createMockFromModule|setMock|deepUnmock|dontMock)\b|\\u/;
const ASSET =
  /\.(?:css|scss|sass|less|styl|stylus|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|wasm)$/i;

function nonCodeImport(specifier: string): boolean {
  if (!/^(?:\.\.?\/|\/)/.test(specifier)) return false;
  const [path, query] = specifier.split("?", 2);
  return query === "raw" || query === "url" || (!query && ASSET.test(path));
}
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

interface IndexedExportUsage extends ExportUsage {
  hasTestTypeReference: boolean;
}

interface InternalExportUsageIndex extends ExportUsageIndex {
  of(file: string, name: string): IndexedExportUsage;
}

const indexes = new WeakMap<ScanSession, InternalExportUsageIndex>();

const openFileChecks = new WeakMap<ExportUsageIndex, (file: string) => boolean>();

/**
 * Whether something about `file` itself, such as an importer Doctor cannot see, leaves each of its
 * exports open. `of` lists the importers before it can say so; this does not read them.
 */
export function everyExportIsOpen(index: ExportUsageIndex, file: string): boolean {
  return openFileChecks.get(index)?.(file) ?? false;
}

/** How the run's exports are used, built once from the import graph and the importers' source. */
export function exportUsageInventory(
  session: ScanSession,
  graph: ImportGraph,
): InternalExportUsageIndex {
  let index = indexes.get(session);
  if (!index) indexes.set(session, (index = createIndex(session, graph)));
  return index;
}

interface ParsedImporter {
  text: string;
  ast: ScriptScope["ast"];
  references: Map<string, (Identifier | "write")[]>;
  jsxNames: Set<string>;
}

interface Slot {
  file: string;
  name: string;
}

function visitTestImports(
  file: string,
  text: string,
  readSpecifier: (specifier: string, typeOnly: boolean) => void,
  markOpen: () => void,
  mode: "test" | "tracked" | "untracked",
) {
  const parsed = analyzeScript(text, scopeDialect(file));
  if (!parsed) return markOpen();
  const readSource = (node: Node | null | undefined, typeOnly = false) => {
    const source = staticString(node);
    if (source !== undefined) readSpecifier(source, typeOnly);
    else markOpen();
  };
  walk(parsed.ast, (node) => {
    if (node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration") {
      const kind = node.type === "ImportDeclaration" ? node.importKind : node.exportKind;
      if (mode === "test" || (mode === "untracked" && kind !== "type"))
        readSpecifier(node.source.value, kind === "type");
    } else if (node.type === "ExportNamedDeclaration" && node.source) {
      if (mode === "test" || (mode === "untracked" && node.exportKind !== "type"))
        readSpecifier(node.source.value, node.exportKind === "type");
    } else if (node.type === "ImportExpression") {
      if (mode !== "tracked") readSource(node.source);
    } else if (node.type === "TSImportType") {
      if (mode === "test") readSource(node.source, true);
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

// Keep the imported bindings, without retaining the scope manager for every file.
function importReferences(scope: ScriptScope) {
  const references = new Map<string, (Identifier | "write")[]>();
  const moduleScope = scope.scopeManager.globalScope?.childScopes.find(
    (scope) => scope.type === "module",
  );
  for (const statement of scope.ast.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const { local } of statement.specifiers) {
      const variable = moduleScope?.set.get(local.name);
      if (!variable) continue;
      const uses: (Identifier | "write")[] = [];
      for (const reference of variable.references) {
        if (!reference.isValueReference) continue;
        if (reference.isWrite()) {
          uses.push("write");
          break;
        }
        const identifier = scopeNode(reference.identifier);
        if (identifier.type === "Identifier") uses.push(identifier);
      }
      references.set(local.name, uses);
    }
  }
  return references;
}

function createIndex(session: ScanSession, graph: ImportGraph): InternalExportUsageIndex {
  const fs = session.ruleInputs.frame().fs;
  const registered = { paths: [] as string[], segments: new Set<string>() };
  const parsed = new Map<string, ParsedImporter | null>();
  const testImported = new Set<string>();
  const testTypeImported = new Set<string>();
  let hasUnseenTestTypeReference = false;
  const fileReasons = new Map<string, ExportUsageOpenReason[]>();
  const entries = new Map<string, ExportUsage["entry"]>();
  const entryCandidates: EntrySourceCandidates = new Map();
  const usages = new Map<string, IndexedExportUsage>();
  const facts = new Map(session.facts.map((fact) => [fact.path, fact]));
  const { registryByProject, registeredSlots } = autoImportBindings(session);

  const { external, runtimeKnown } = externalImportLookup(
    resolve(session.root),
    fs,
    session.project,
  );
  const tracked = new Set(graph.files);
  let hasUnseenImporter =
    session.facts.some((fact) => fact.dynamicImports.some((item) => item.source === null)) ||
    graph.edges.some(
      (edge) =>
        !edge.typeOnly &&
        edge.kind !== "auto-import" &&
        !(edge.to && /^\.\.?\//.test(edge.specifier) && runtimeKnown(edge.from, edge.specifier)) &&
        !(nonCodeImport(edge.specifier) && runtimeKnown(edge.from, edge.specifier)) &&
        !external(edge.from, edge.specifier),
    );
  const markUnseenImporter = () => {
    hasUnseenImporter = true;
  };
  const testFiles = new Set(
    TEST_FILES.flatMap((pattern) => fs.glob(pattern, { exclude: ["**/node_modules/**"] })),
  );
  const testFilePaths = new Set([...testFiles].map((file) => relative(session.root, file)));
  const graphIndex = createGraphIndex(session, fs);
  const factsById = new Map(session.facts.map((fact) => [fact.fileId, fact.path]));
  // A specifier that names a project file marks that file as imported; one that resolves to
  // nothing Doctor can see and is no dependency could be any file, even in another package.
  const readTestSpecifier = (file: string, specifier: string, typeOnly: boolean) => {
    const markUnresolved = () => {
      if (typeOnly) hasUnseenTestTypeReference = true;
      else markUnseenImporter();
    };
    if (!runtimeKnown(file, specifier)) {
      markUnresolved();
      return;
    }
    const target = graphIndex.resolveImport({ path: file }, specifier);
    if (target !== undefined) {
      (typeOnly ? testTypeImported : testImported).add(factsById.get(target)!);
      return;
    }
    if (isLocalSpecifier(specifier)) {
      const base = relative(session.root, resolve(dirname(file), specifier));
      if (specifier.startsWith(".") && importCandidates(base).some((c) => testFilePaths.has(c)))
        return;
    } else {
      const name = packageNameFromSpecifier(specifier);
      if (isNodeBuiltin(name)) return;
    }
    if (runtimeKnown(file, specifier) && nonCodeImport(specifier)) return;
    if (!external(file, specifier)) markUnresolved();
  };
  for (const file of new Set([...graph.files, ...testFiles])) {
    const text = session.ruleInputs.text(file);
    if (text && REGISTERS_IMPORTS.test(text)) registerPaths(registered, file, text);
    // Every export is already open, so parsing more importers could not change an answer.
    if (hasUnseenImporter) continue;
    if (testFiles.has(file)) {
      if (text === undefined) markUnseenImporter();
      else if (text)
        visitTestImports(
          file,
          text,
          (source, typeOnly) => readTestSpecifier(file, source, typeOnly),
          markUnseenImporter,
          "test",
        );
      continue;
    }
    if (!SCRIPT_FILE.test(file) || !text || !POSSIBLE_LOADER.test(text)) continue;
    visitTestImports(
      file,
      text,
      (source) => {
        if (!external(file, source)) hasUnseenImporter = true;
      },
      markUnseenImporter,
      "tracked",
    );
  }
  if (!hasUnseenImporter) {
    for (const file of fs.glob("**/*.{vue,html,ts,tsx,mts,cts,js,jsx,mjs,cjs}", {
      exclude: ["**/node_modules/**", "**/dist/**", "**/coverage/**"],
    })) {
      if (tracked.has(file) || testFiles.has(file) || /\.d\.[cm]?ts$/.test(file)) continue;
      const source = fs.readText(file);
      if (
        source !== undefined &&
        !POSSIBLE_LOADER.test(source) &&
        !/<script\b[^>]*\bsrc\s*=/i.test(source)
      )
        continue;
      if (source === undefined || !SCRIPT_FILE.test(file)) hasUnseenImporter = true;
      else
        visitTestImports(
          file,
          source,
          (specifier) => {
            if (
              !(runtimeKnown(file, specifier) && nonCodeImport(specifier)) &&
              !external(file, specifier)
            )
              hasUnseenImporter = true;
          },
          markUnseenImporter,
          "untracked",
        );
      if (hasUnseenImporter) break;
    }
  }

  const parse = (file: string): ParsedImporter | undefined => {
    const known = parsed.get(file);
    if (known !== undefined) return known ?? undefined;
    const text =
      SCRIPT_FILE.test(file) && session.handlesByPath.has(file)
        ? session.ruleInputs.text(file)
        : undefined;
    const scope = text === undefined ? null : analyzeScript(text, scopeDialect(file));
    let result: ParsedImporter | null = null;
    if (scope && text !== undefined) {
      const jsxNames = new Set<string>();
      walk(scope.ast, (node, parent) => {
        if (parent) setParent(node, parent);
        if (node.type === "JSXIdentifier") jsxNames.add(node.name);
      });
      result = { text, ast: scope.ast, references: importReferences(scope), jsxNames };
    }
    parsed.set(file, result);
    return result ?? undefined;
  };

  const reasonsOfFile = (file: string): readonly ExportUsageOpenReason[] => {
    let reasons = fileReasons.get(file);
    if (reasons) return reasons;
    reasons = [];
    const coverage = packageEntryCoverage(fs, session.root, file, entryCandidates);
    const status = packageEntryStatus(fs, session.root, file, entryCandidates);
    entries.set(file, status === "entry" ? status : coverage.entry);
    if (coverage.entry === "entry" || status === "entry") reasons.push("public-entry");
    else {
      if (coverage.deepImportsPossible) reasons.push("public-subpath");
      if (status === "unknown") reasons.push("unknown-package");
    }
    if (graph.restrictedSourceSelection || testImported.has(file) || hasUnseenImporter)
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
    const statements = script.ast.body;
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

  const index: InternalExportUsageIndex = {
    of(file, name) {
      const key = slotKey({ file, name });
      let usage = usages.get(key);
      if (!usage) usages.set(key, (usage = collectUsage({ file, name })));
      return usage;
    },
  };
  openFileChecks.set(index, (file) => reasonsOfFile(file).length > 0);
  return index;

  function collectUsage(start: Slot): IndexedExportUsage {
    const importers: ExportImporter[] = [];
    const calls: ExportCall[] = [];
    const reExports: Array<{ file: string; name: string }> = [];
    const open = new Set<ExportUsageOpenReason>();
    const seen = new Set<string>();
    const pending: Slot[] = [start];
    let hasTestTypeReference = hasUnseenTestTypeReference;
    seen.add(slotKey(start));
    const visit = (slot: Slot) => {
      const key = slotKey(slot);
      if (seen.has(key)) return;
      seen.add(key);
      reExports.push(slot);
      pending.push(slot);
    };
    for (let slot = pending.shift(); slot; slot = pending.shift()) {
      if (testTypeImported.has(slot.file)) hasTestTypeReference = true;
      for (const reason of reasonsOfFile(slot.file)) open.add(reason);
      if (registeredSlots.has(slotKey(slot))) open.add("auto-import-path");
      const specifiersByImporter = new Map<string, Set<string>>();
      for (const edge of graph.importersOf(slot.file)) {
        if (edge.typeOnly) continue;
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
          const declaration = facts
            .get(importer)
            ?.imports.find(
              (fact) =>
                specifiers.has(fact.source) &&
                fact.runtimeImportedNames?.some((name) => name === null || name === slot.name),
            );
          if (declaration)
            importers.push({ file: importer, kind: "import", range: declaration.range });
          open.add("unseen-importer");
          continue;
        }
        const { text } = file;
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
      hasTestTypeReference,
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

function isEmptyViteConfig(file: string, fs: RuleFileSystem): boolean {
  const text = fs.readText(file);
  const program = text === undefined ? undefined : analyzeScript(text, scopeDialect(file))?.ast;
  const statement = program?.body[0];
  return (
    program?.body.length === 1 &&
    statement?.type === "ExportDefaultDeclaration" &&
    statement.declaration.type === "ObjectExpression" &&
    statement.declaration.properties.length === 0
  );
}

function externalImportLookup(root: string, fs: RuleFileSystem, project: ProjectInfo) {
  const configFiles = [
    ...VITE_CONFIG_FILES,
    ...VITE_CONFIG_FILES.map((name) => name.replace(/^vite/, "vitest")),
    ...VITE_CONFIG_FILES.map((name) => name.replace(/^vite/, "nuxt")),
  ];
  const directoryAliases = new Map<string, readonly string[] | null>();
  const aliasesIn = (directory: string): readonly string[] | null => {
    const cached = directoryAliases.get(directory);
    if (cached !== undefined) return cached;
    let aliases: string[] | null = [];
    const manifest = fs.readJson(join(directory, "package.json"));
    if (
      configFiles.some((name) => {
        const file = resolve(directory, name);
        return (
          fs.exists(file) &&
          (!VITE_CONFIG_FILES.some((vite) => vite === name) || !isEmptyViteConfig(file, fs))
        );
      }) ||
      (isRecord(manifest) && isRecord(manifest.browser))
    )
      aliases = null;
    else {
      for (const path of fs.glob("{tsconfig,jsconfig}*.json", { cwd: directory })) {
        const ts = loadProjectTypeScript(directory, fs);
        if (!ts) {
          recordMissingTypeScript(project, relative(root, path));
          aliases = null;
          break;
        }
        const config = ts.readConfigFile(path, (file) => fs.readText(file));
        if (config.error) {
          aliases = null;
          break;
        }
        const parsed = ts.parseJsonConfigFileContent(
          config.config,
          {
            useCaseSensitiveFileNames: true,
            readDirectory: () => [],
            fileExists: (file) => fs.stat(file)?.isFile() ?? false,
            readFile: (file) => fs.readText(file),
          },
          directory,
          undefined,
          path,
        );
        if (
          parsed.options.baseUrl ||
          parsed.errors.some((item) => item.code !== 18002 && item.code !== 18003)
        ) {
          aliases = null;
          break;
        }
        aliases.push(...Object.keys(parsed.options.paths ?? {}));
      }
    }
    directoryAliases.set(directory, aliases);
    return aliases;
  };

  const runtimeKnown = (file: string, specifier: string) => {
    let directory = dirname(file);
    while (directory === root || directory.startsWith(`${root}/`)) {
      const aliases = aliasesIn(directory);
      if (
        !aliases ||
        aliases.some((alias) => {
          const star = alias.indexOf("*");
          if (star === -1) return alias === specifier;
          const prefix = alias.slice(0, star);
          const suffix = alias.slice(star + 1);
          return (
            specifier.length >= prefix.length + suffix.length &&
            specifier.startsWith(prefix) &&
            specifier.endsWith(suffix)
          );
        })
      )
        return false;
      if (directory === root) break;
      directory = dirname(directory);
    }
    return true;
  };
  const external = (file: string, specifier: string) => {
    if (!runtimeKnown(file, specifier)) return false;
    if (specifier.startsWith("node:") && isBuiltin(specifier)) return true;
    if (!/^(?:@[\w.-]+\/)?[\w][\w.-]*(?:\/[\w.-]+)*$/.test(specifier)) return false;
    const req = createRequire(file);
    try {
      const target = req.resolve(specifier);
      const real = isAbsolute(target) ? fs.realpath(target) : undefined;
      return real !== undefined && real.split("/").includes("node_modules");
    } catch {
      // ESM-only packages whose `exports` omit `require`/`default` fail CJS `require.resolve`.
    }
    const pkgName = packageNameFromSpecifier(specifier);
    const subpath = specifier === pkgName ? "." : `./${specifier.slice(pkgName.length + 1)}`;
    for (const base of req.resolve.paths(pkgName) ?? []) {
      const pkgDir = resolve(base, pkgName);
      if (!fs.stat(pkgDir)?.isDirectory()) continue;
      const manifest = fs.readJson(resolve(pkgDir, "package.json"));
      if (!isRecord(manifest)) return false;
      const target = resolveEsmExportTarget(manifest.exports, subpath);
      if (!target?.startsWith("./") || target.split("/").includes("..")) return false;
      const resolved = resolve(pkgDir, target);
      if (!fs.stat(resolved)?.isFile()) return false;
      const real = fs.realpath(resolved);
      return real !== undefined && real.split("/").includes("node_modules");
    }
    return false;
  };
  return { external, runtimeKnown };
}

const ESM_CONDITIONS = new Set(["import", "node", "default", "module", "browser"]);

function resolveConditionTarget(value: unknown): string | null | undefined {
  if (value === null || typeof value === "string") return value;
  if (Array.isArray(value)) {
    let fallback: null | undefined = value.length === 0 ? null : undefined;
    for (const item of value) {
      const resolved = resolveConditionTarget(item);
      if (typeof resolved === "string") return resolved;
      if (resolved === null) fallback = null;
    }
    return fallback;
  }
  if (!isRecord(value)) return undefined;
  for (const [key, entry] of Object.entries(value)) {
    if (!ESM_CONDITIONS.has(key)) continue;
    const resolved = resolveConditionTarget(entry);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

function resolveEsmExportTarget(exports: unknown, subpath: string): string | null | undefined {
  if (exports == null) return undefined;
  if (typeof exports === "string" || Array.isArray(exports))
    return subpath === "." ? resolveConditionTarget(exports) : undefined;
  if (!isRecord(exports)) return undefined;
  const keys = Object.keys(exports);
  if (!keys.some((key) => key.startsWith(".")))
    return subpath === "." ? resolveConditionTarget(exports) : undefined;
  if (Object.hasOwn(exports, subpath)) return resolveConditionTarget(exports[subpath]);
  const patterns = keys
    .filter((key) => key.startsWith(".") && key.includes("*"))
    .map((key) => {
      const star = key.indexOf("*");
      return { key, prefix: key.slice(0, star), suffix: key.slice(star + 1) };
    })
    .sort((a, b) => b.prefix.length - a.prefix.length || b.key.length - a.key.length);
  for (const { key, prefix, suffix } of patterns) {
    if (
      subpath.length >= prefix.length + suffix.length &&
      subpath.startsWith(prefix) &&
      subpath.endsWith(suffix)
    ) {
      const match = subpath.slice(prefix.length, subpath.length - suffix.length);
      const target = resolveConditionTarget(exports[key]);
      return target?.replaceAll("*", match);
    }
  }
  return undefined;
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
  const { ast } = file;
  const open: ExportUsageOpenReason[] = [];
  const scan: ImporterScan = { open, kind: "import" };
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
    const references = file.references.get(local.name);
    if (!references) return open.push("unseen-importer");
    for (const reference of references) {
      if (reference === "write") return open.push("used-as-value");
      useOf(reference, member);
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
