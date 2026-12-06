import { createRequire, isBuiltin } from "node:module";
import { basename, dirname, extname, isAbsolute, resolve } from "pathe";
import {
  calleeName,
  importedName,
  moduleExportName,
  parentOf,
  patternNames,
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
  RuleFileSystem,
} from "../primitives.js";
import { loadTypeScript } from "./lazy-parsers.js";
import { packageEntryStatus } from "./package-entries.js";
import type { ScanSession } from "./scan-session.js";
import { parseScriptResult } from "./script.js";
import { analyzeScript, scopeDialect, type ScriptScope } from "./script-scope.js";
import { VITE_CONFIG_FILES } from "./vite-config-file.js";

type Call = NodeOf<"CallExpression">;
type Identifier = NodeOf<"Identifier">;

const SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const IMPORT_GLOB = /\bimport\s*\.\s*meta\s*\.\s*glob\b/;
const LOADER = /\bimport\s*\.\s*meta\s*\.\s*glob\b|\brequire\s*\(/;
const LITERAL_REQUIRE = /\brequire\s*\(\s*(["'])([^"'`]+)\1\s*\)/g;
const POSSIBLE_IMPORT =
  /\b(?:import|require|mock|doMock|importActual|importOriginal)\b|\bfrom\s*["'`]/;
const LOAD_CALLS = new Set(["require", "mock", "doMock", "importActual", "importOriginal"]);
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

function createIndex(session: ScanSession, graph: ImportGraph): ExportUsageIndex {
  const fs = session.ruleInputs.frame().fs;
  const unresolvedSegments = new Set<string>();
  const registered = { paths: [] as string[], segments: new Set<string>() };
  const parsed = new Map<string, ParsedImporter | null>();
  const fileReasons = new Map<string, ExportUsageOpenReason[]>();
  const usages = new Map<string, ExportUsage>();

  for (const edge of graph.edges)
    if (!edge.to && !edge.typeOnly && edge.kind !== "auto-import")
      unresolvedSegments.add(lastSegment(edge.specifier));
  let hasUnseenImporter = session.facts.some((fact) =>
    fact.dynamicImports.some((item) => item.source === null),
  );
  for (const file of graph.files) {
    const text = session.handlesByPath.get(file)?.text;
    if (!text) continue;
    if (REGISTERS_IMPORTS.test(text)) registerPaths(registered, file, text);
    if (!LOADER.test(text)) continue;
    for (const literal of text.matchAll(LITERAL_REQUIRE)) {
      if (literal[2].startsWith(".")) unresolvedSegments.add(lastSegment(literal[2]));
      else hasUnseenImporter = true;
    }
    if (LOADER.test(text.replace(LITERAL_REQUIRE, ""))) hasUnseenImporter = true;
  }
  if (!hasUnseenImporter) {
    const tracked = new Set(graph.files);
    const external = externalImportLookup(session.root, fs);
    hasUnseenImporter = fs
      .glob("**/*.{vue,html,ts,tsx,mts,cts,js,jsx,mjs,cjs}", {
        exclude: ["**/node_modules/**", "**/dist/**", "**/coverage/**"],
      })
      .some((file) => {
        if (tracked.has(file) || /\.d\.[cm]?ts$/.test(file)) return false;
        const source = fs.readText(file);
        if (source === undefined) return true;
        if (file.endsWith(".html"))
          return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].some(
            ([, script]) => POSSIBLE_IMPORT.test(script),
          );
        if (!POSSIBLE_IMPORT.test(source)) return false;
        if (!SCRIPT_FILE.test(file) || IMPORT_GLOB.test(source)) return true;
        const { ast, errors } = parseScriptResult(file, source, undefined, { astType: "ts" });
        if (!ast || errors.length) return true;
        let unseen = false;
        const check = (specifier: string | undefined) => {
          if (!specifier || !external(file, specifier)) unseen = true;
        };
        walk(ast, (node) => {
          if (unseen) return;
          if (node.type === "ImportDeclaration") {
            if (node.importKind !== "type") check(node.source.value);
          } else if (
            node.type === "ExportNamedDeclaration" ||
            node.type === "ExportAllDeclaration"
          ) {
            if (node.source && node.exportKind !== "type") check(node.source.value);
          } else if (node.type === "ImportExpression") {
            check(staticString(node.source));
          } else if (node.type === "TSExternalModuleReference") {
            check(staticString(node.expression));
          } else if (node.type === "CallExpression") {
            const name = calleeName(node);
            if (
              name === "glob" &&
              node.callee.type === "MemberExpression" &&
              node.callee.object.type === "MetaProperty"
            )
              unseen = true;
            if (name && LOAD_CALLS.has(name)) check(staticString(node.arguments[0]));
          }
        });
        return unseen;
      });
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
    const status = packageEntryStatus(fs, session.root, file);
    if (status === "entry") reasons.push("public-entry");
    else if (status === "unknown") reasons.push("unknown-package");
    const name = basename(file, extname(file));
    if (
      hasUnseenImporter ||
      unresolvedSegments.has(name) ||
      (name === "index" && unresolvedSegments.has(basename(dirname(file))))
    )
      reasons.push("unseen-importer");
    reasons.push(...autoImportReasons(session, file, registered));
    fileReasons.set(file, reasons);
    return reasons;
  };

  return {
    of(file, name) {
      const key = JSON.stringify([file, name]);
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
    seen.add(JSON.stringify([start.file, start.name]));
    const visit = (slot: Slot) => {
      const key = JSON.stringify([slot.file, slot.name]);
      if (seen.has(key)) return;
      seen.add(key);
      reExports.push(slot);
      pending.push(slot);
    };
    for (let slot = pending.shift(); slot; slot = pending.shift()) {
      for (const reason of reasonsOfFile(slot.file)) open.add(reason);
      const specifiersByImporter = new Map<string, Set<string>>();
      for (const edge of graph.importersOf(slot.file)) {
        if (edge.typeOnly || edge.from === slot.file) continue;
        if (edge.kind === "auto-import") {
          if (edge.specifier !== slot.name) continue;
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
          (node) => session.helpers.rangeFromOffsets(importer, text, node.start, node.end),
        );
        for (const reason of found.open) open.add(reason);
        if (found.range) importers.push({ file: importer, kind: found.kind, range: found.range });
      }
    }
    return {
      file: start.file,
      name: start.name,
      entry: entryOf(reasonsOfFile(start.file)),
      importers,
      calls,
      reExports,
      open: [...open],
    };
  }
}

function entryOf(reasons: readonly ExportUsageOpenReason[]): ExportUsage["entry"] {
  if (reasons.includes("public-entry")) return "entry";
  return reasons.includes("unknown-package") ? "unknown" : "internal";
}

function externalImportLookup(root: string, fs: RuleFileSystem) {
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
    if (configFiles.some((name) => fs.exists(resolve(directory, name)))) aliases = null;
    else {
      for (const path of fs.glob("{tsconfig,jsconfig}*.json", { cwd: directory })) {
        const ts = loadTypeScript();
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

  return (file: string, specifier: string) => {
    const builtin = specifier.startsWith("node:") && isBuiltin(specifier);
    if (!builtin && !/^(?:@[\w.-]+\/)?[\w][\w.-]*(?:\/[\w.-]+)*$/.test(specifier)) return false;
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
    if (builtin) return true;
    try {
      const target = createRequire(file).resolve(specifier);
      const real = isAbsolute(target) ? fs.realpath(target) : undefined;
      return real !== undefined && real.split("/").includes("node_modules");
    } catch {
      return false;
    }
  };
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
        if (specifier.type === "ImportSpecifier" && specifier.importKind === "type") continue;
        const named =
          specifier.type === "ImportDefaultSpecifier"
            ? "default"
            : specifier.type === "ImportSpecifier"
              ? importedName(specifier)
              : undefined;
        if (named !== undefined && named !== slot.name) continue;
        scan.range ??= rangeOf(statement);
        bind(specifier.local, named === undefined ? slot.name : undefined);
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
        const shadow = explicitExport(ast.body, slot.name);
        if (shadow === "value") continue;
        if (
          shadow === "uncertain" ||
          ast.body.some(
            (other) =>
              other !== statement &&
              other.type === "ExportAllDeclaration" &&
              !other.exported &&
              other.exportKind !== "type" &&
              other.source.value !== statement.source.value,
          )
        ) {
          open.push("unseen-importer");
          continue;
        }
        scan.kind = "re-export";
        scan.range ??= rangeOf(statement);
        forward(slot.name);
      }
    }
  }
  return scan;
}

function explicitExport(body: ParsedImporter["scope"]["ast"]["body"], name: string) {
  for (const statement of body) {
    if (
      statement.type === "ExportAllDeclaration" &&
      statement.exportKind !== "type" &&
      statement.exported &&
      moduleExportName(statement.exported) === name
    )
      return "value";
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") continue;
    if (
      statement.specifiers.some(
        (specifier) =>
          specifier.exportKind !== "type" && moduleExportName(specifier.exported) === name,
      )
    )
      return "uncertain";
    const declaration = statement.declaration;
    if (!declaration || ("declare" in declaration && declaration.declare)) continue;
    if (declaration.type === "VariableDeclaration") {
      if (declaration.declarations.some((item) => patternNames(item.id).includes(name)))
        return "value";
    } else if (
      (declaration.type === "FunctionDeclaration" ||
        declaration.type === "ClassDeclaration" ||
        declaration.type === "TSEnumDeclaration" ||
        declaration.type === "TSModuleDeclaration") &&
      declaration.id?.type === "Identifier" &&
      declaration.id.name === name
    )
      return "value";
  }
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
