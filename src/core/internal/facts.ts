import { readFileSync } from "node:fs";
import type { SFCDescriptor } from "@vue/compiler-sfc";
import { relative } from "pathe";
import type {
  DoctorHelpers,
  DoctorRule,
  DynamicImportFact,
  ExportFact,
  FileFacts,
  ImportFact,
  ReExportFact,
  TypeReferenceFact,
  SourceFileHandle,
  TemplateFact,
  TemplateRootNode,
} from "../primitives.js";
import { parseSfcFile, parseVueScriptsResult } from "./sfc.js";
import { langFromFile, parseScriptResult } from "./script.js";
import type { ScriptProgram } from "../syntax-types.js";
import type { ScanFileEntry } from "./source-inventory.js";
import { markSession, runsFileRules, type ScanSession } from "./scan-session.js";
import { pushDiagnostic } from "./diagnostics.js";
import { nativeMatch, sha256 } from "./utils.js";
import { getNodeVisitorKeys } from "./visitor-keys.js";
import type { Declaration } from "oxc-parser";
import {
  importedName,
  isNode,
  moduleExportName,
  patternNames,
  staticString,
  type Node,
} from "../ast.js";
import type { EvidenceGap } from "./cache-store.js";
import { isCachedFileFacts } from "./cached-file-facts.js";
import { createComponentFactsCollector } from "./component-facts.js";
import { collectFileMetrics } from "./file-metrics.js";
import { projectWorkspacePackages } from "./applicability.js";
import { workspaceProjectView } from "./workspace-nuxt.js";
import { owningWorkspacePackage } from "./workspace-packages.js";

interface ParsedSource {
  sfc: SourceFileHandle["sfc"];
  scriptAst: ScriptProgram | null;
  templateAst: TemplateRootNode | null;
  shape: number;
  gaps: EvidenceGap[];
}

const sourceShapeFlags = { sfc: 1, script: 2, template: 4, noScript: 8, noTemplate: 16 };

interface SourceState {
  session: ScanSession;
  entry: ScanFileEntry;
  text?: string;
  parsed?: ParsedSource;
  facts?: FileFacts;
  cachedFacts?: () => Omit<FileFacts, "fileId"> | undefined;
  /** Undefined until a file that deferred parsing is parsed. */
  shape?: number;
  cachedGaps?: readonly EvidenceGap[];
  reportGaps?: boolean;
  pins: number;
  fileId: number;
}

const sourceStates = new WeakMap<SourceFileHandle, SourceState>();

export async function parseSourceFiles(session: ScanSession): Promise<void> {
  const started = performance.now();
  let fileId = 0;
  for (const file of session.files) {
    const handle = await prepareSourceFile(session, file, fileId++);
    session.handles.push(handle);
    session.handlesByPath.set(handle.path, handle);
    if (handle.isVueSfc && sourceShape(handle) === 0 && !handle.text.trim()) {
      reportEmptySfc(session, handle);
      releaseSourceFile(handle);
    }
  }
  for (const file of session.testFiles) {
    const handle = await prepareSourceFile(session, file, fileId++);
    session.testHandles.push(handle);
    session.handlesByPath.set(handle.path, handle);
  }
  markSession(session, "parse", started);
}

/** Whether a handle is test code, which only Rules with `meta.includeTestFiles` analyze. */
export function isTestFileHandle(handle: SourceFileHandle): boolean {
  return sourceStates.get(handle)?.entry.testFile === true;
}

function reportEmptySfc(session: ScanSession, handle: SourceFileHandle): void {
  pushDiagnostic(session, {
    ruleId: "doctor/inventory/empty-sfc",
    severity: "warn",
    category: "inventory",
    file: handle.path,
    why: `${handle.relativePath} is an empty Vue single-file component. Vue's SFC compiler rejects a component without a <template> or <script>, so any build that compiles it fails.`,
    suggestion:
      "Delete the file if the component is no longer needed, or give it a <template> or <script> block.",
    evidence: [{ kind: "facts", summary: "The file contains only whitespace." }],
    confidence: "proven",
    analysisPhase: "file",
  });
}

/**
 * A file whose content a previous run analyzed reuses its cached shape, parser evidence, and
 * File Facts; its text and ASTs load only if a Rule has to run on it again.
 */
async function prepareSourceFile(
  session: ScanSession,
  file: ScanFileEntry,
  fileId: number,
): Promise<SourceFileHandle> {
  const absolute = file.path;
  const content = session.cache.fileHash(absolute) ?? readContent(absolute);
  const cached = session.cache.file(absolute, content.hash, entryKey(file));
  if (cached) {
    addEvidenceGaps(session, cached.gaps);
    return createSourceHandle(session, file, content.hash, {
      session,
      entry: file,
      shape: cached.shape,
      cachedGaps: cached.gaps,
      cachedFacts: () => cached.facts(),
      pins: 0,
      fileId,
    });
  }
  // A scoped run reports nothing from a file outside its scope, so it parses one only when a
  // project-scoped Rule or an analysis needs it; its parser evidence would not be reported.
  if (session.scopedReport && !file.reportEligibility)
    return createSourceHandle(session, file, content.hash, {
      session,
      entry: file,
      pins: 0,
      fileId,
    });
  const text = content.text ?? readFileSync(absolute, "utf8");
  const isEmptyVue = absolute.endsWith(".vue") && !text.trim();
  // When file Rules run, parse each file once right before its Rules run and release its AST right
  // after, instead of holding every file's AST and source text in memory across the whole scan.
  if (runsFileRules(session.options) && !isEmptyVue)
    return createSourceHandle(session, file, content.hash, {
      session,
      entry: file,
      reportGaps: true,
      pins: 0,
      fileId,
    });
  const parsed = await parseSource(file, text, content.hash);
  addEvidenceGaps(session, parsed.gaps);
  const state: SourceState = {
    session,
    entry: file,
    text,
    parsed,
    shape: parsed.shape,
    cachedGaps: parsed.gaps,
    pins: 0,
    fileId,
  };
  const handle = createSourceHandle(session, file, content.hash, state);
  state.facts = createFileFacts(session, file, fileId, text, content.hash, parsed);
  session.cache.recordFile(
    absolute,
    content.hash,
    entryKey(file),
    parsed.shape,
    parsed.gaps,
    state.facts,
  );
  state.parsed = undefined;
  state.text = undefined;
  return handle;
}

function readContent(path: string): { hash: string; text: string } {
  const text = readFileSync(path, "utf8");
  return { hash: sha256(text), text };
}

function entryKey(file: ScanFileEntry): string {
  return JSON.stringify([file.displayPath, file.sourceKind, file.moduleName ?? null]);
}

/** Returns a file's source text only if it is already loaded in memory. */
export function loadedSourceText(handle: SourceFileHandle | undefined): string | undefined {
  return handle ? sourceStates.get(handle)?.text : undefined;
}

/** Whether a file's ASTs are currently parsed and held in memory. */
export function hasLoadedSourceAst(handle: SourceFileHandle | undefined): boolean {
  return Boolean(handle && sourceStates.get(handle)?.parsed);
}

/** Keeps a file's loaded ASTs and text alive until the returned releaser runs. */
export function pinSourceFile(handle: SourceFileHandle): () => void {
  const state = sourceStates.get(handle);
  if (!state) return () => {};
  state.pins += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.pins -= 1;
    if (state.pins === 0) {
      state.parsed = undefined;
      state.text = undefined;
    }
  };
}

/** Releases a file's parsed ASTs and source text when no caller has pinned it. */
export function releaseSourceFile(handle: SourceFileHandle): void {
  const state = sourceStates.get(handle);
  if (!state || state.pins > 0) return;
  state.parsed = undefined;
  state.text = undefined;
}

/** Loads the ASTs of a file prepared from the cache or deferred during discovery. */
export async function loadSourceFile(handle: SourceFileHandle): Promise<void> {
  const state = sourceStates.get(handle);
  if (!state || state.parsed) return;
  state.parsed = await parseSource(state.entry, handle.text, handle.hash);
  state.cachedGaps ??= state.parsed.gaps;
  if (state.reportGaps) {
    state.reportGaps = false;
    addEvidenceGaps(state.session, state.parsed.gaps);
  }
  if (state.shape !== undefined) return;
  state.shape = state.parsed.shape;
  state.facts = createFileFacts(
    state.session,
    state.entry,
    state.fileId,
    handle.text,
    handle.hash,
    state.parsed,
  );
  state.session.cache.recordFile(
    handle.path,
    handle.hash,
    entryKey(state.entry),
    state.shape,
    state.parsed.gaps,
    state.facts,
  );
}

export function canRunRuleOnFile(rule: DoctorRule, file: SourceFileHandle): boolean {
  return matchesRuleSource(rule, file, false);
}

export function hasRuleSourceCoverage(rule: DoctorRule, file: SourceFileHandle): boolean {
  return matchesRuleSource(rule, file, true);
}

function matchesRuleSource(
  rule: DoctorRule,
  file: SourceFileHandle,
  allowAbsentSyntax: boolean,
): boolean {
  if (rule.meta.sourceKinds && !rule.meta.sourceKinds.includes(file.sourceKind)) return false;
  const requires = rule.meta.requires;
  if (!requires) return true;
  const shape = sourceShape(file) ?? 0;
  const { sfc, script, template, noScript, noTemplate } = sourceShapeFlags;
  if (requires.sfc && !(shape & sfc)) return false;
  if (requires.template && !(shape & (template | (allowAbsentSyntax ? noTemplate : 0))))
    return false;
  if (requires.script && !(shape & (script | (allowAbsentSyntax ? noScript : 0)))) return false;
  return true;
}

/**
 * Syntax availability and proven absence, known without parsing cached files.
 * Undefined for a file a scoped run has not parsed yet.
 */
export function sourceShape(handle: SourceFileHandle): number | undefined {
  const state = sourceStates.get(handle);
  return state ? state.shape : 0;
}

/** Whether the file has a parsed script AST, answered from its cached shape without re-parsing. */
export function hasParsedScript(handle: SourceFileHandle): boolean {
  const state = sourceStates.get(handle);
  if (state?.shape !== undefined) return (state.shape & sourceShapeFlags.script) !== 0;
  return handle.scriptAst?.type === "Program";
}

export function sourceHasParserGap(handle: SourceFileHandle): boolean {
  const state = sourceStates.get(handle);
  const gaps = state?.parsed?.gaps ?? state?.cachedGaps;
  return (
    gaps?.some((gap) => gap.source === "script-parser" || gap.source === "vue-sfc-parser") ?? false
  );
}

/** File Facts for every source file, computing the ones the cache could not provide. */
export async function sourceFacts(session: ScanSession): Promise<FileFacts[]> {
  const facts: FileFacts[] = [];
  for (const handle of session.handles) {
    const hadParsed = Boolean(sourceStates.get(handle)?.parsed);
    if (!handle.facts) await loadSourceFile(handle);
    facts.push(handle.facts ?? recomputeFacts(session, handle));
    if (!hadParsed) releaseSourceFile(handle);
  }
  return facts;
}

/** File Facts of a parsed file whose cached shape was reused but whose cached facts were not. */
function recomputeFacts(session: ScanSession, handle: SourceFileHandle): FileFacts {
  const state = sourceStates.get(handle);
  if (!state?.parsed) throw new Error(`Doctor read ${handle.relativePath} before parsing it.`);
  state.facts = createFileFacts(
    session,
    state.entry,
    state.fileId,
    handle.text,
    handle.hash,
    state.parsed,
  );
  session.cache.recordFile(
    handle.path,
    handle.hash,
    entryKey(state.entry),
    state.shape ?? 0,
    state.parsed.gaps,
    state.facts,
  );
  return state.facts;
}

function reusableFacts(facts: unknown, file: ScanFileEntry, hash: string): facts is FileFacts {
  return (
    isCachedFileFacts(facts) &&
    facts.fileHash === hash &&
    facts.path === file.path &&
    facts.relativePath === file.displayPath &&
    facts.sourceKind === file.sourceKind &&
    facts.moduleName === file.moduleName
  );
}

function createSourceHandle(
  session: ScanSession,
  file: ScanFileEntry,
  hash: string,
  state: SourceState,
): SourceFileHandle {
  const absolute = file.path;
  const parsed = () => {
    if (!state.parsed) {
      if (state.pins > 0 && !handle.isVueSfc && state.shape !== undefined) {
        state.parsed = parseScriptSourceSync(state.entry, handle.text);
        state.cachedGaps ??= state.parsed.gaps;
      } else {
        throw new Error(`Doctor read ${file.displayPath} before parsing it.`);
      }
    }
    return state.parsed;
  };
  const project =
    session.project.workspaceNuxt || session.project.workspaceRuntimeGraphs
      ? workspaceProjectView(
          session.project,
          owningWorkspacePackage(projectWorkspacePackages(session.project), file.displayPath),
        )
      : session.project;
  const handle: SourceFileHandle = {
    path: absolute,
    relativePath: file.displayPath,
    sourceKind: file.sourceKind,
    moduleName: file.moduleName,
    get text() {
      if (state.text !== undefined) return state.text;
      const text = readFileSync(absolute, "utf8");
      if (sha256(text) !== hash) session.cache.invalidateRun();
      return (state.text = text);
    },
    hash,
    isVueSfc: absolute.endsWith(".vue"),
    get scriptAst() {
      return parsed().scriptAst;
    },
    get templateAst() {
      return handle.isVueSfc ? parsed().templateAst : null;
    },
    get sfc() {
      return handle.isVueSfc ? parsed().sfc : undefined;
    },
    get facts() {
      if (state.facts) return state.facts;
      const cached = state.cachedFacts?.();
      const facts = cached && { ...cached, fileId: state.fileId };
      if (!facts || !reusableFacts(facts, file, hash)) return undefined;
      return (state.facts = facts);
    },
    project,
    matches(this: SourceFileHandle, pattern) {
      return nativeMatch(this.relativePath, pattern);
    },
    inAppDir(this: SourceFileHandle, dir) {
      const appDir = project.nuxt?.appDir ? relative(session.root, project.nuxt.appDir) : "app";
      return this.relativePath.startsWith(`${appDir}/${dir}/`);
    },
    isModuleSource(this: SourceFileHandle) {
      return this.sourceKind === "module";
    },
  };
  sourceStates.set(handle, state);
  return handle;
}

function parseScriptSourceSync(file: ScanFileEntry, text: string): ParsedSource {
  const absolute = file.path;
  const gaps: EvidenceGap[] = [];
  const parsedScript = text.trim()
    ? parseScriptResult(absolute, text, langFromFile(absolute), { astType: "ts" })
    : undefined;
  if (
    parsedScript?.errors.length &&
    parsedScript.incomplete &&
    ["js", "jsx", "ts", "tsx"].includes(detectLang(absolute))
  ) {
    gaps.push({
      source: "script-parser",
      message: `Cannot parse ${file.displayPath}: ${parsedScript.errors.join("; ")}. Check the source syntax and parser support, then rerun Doctor.`,
      files: [absolute],
    });
  }
  const scriptAst = parsedScript?.ast ?? null;
  const shape =
    (scriptAst ? sourceShapeFlags.script : 0) | (!parsedScript ? sourceShapeFlags.noScript : 0);
  return { sfc: undefined, scriptAst, templateAst: null, shape, gaps };
}

async function parseSource(file: ScanFileEntry, text: string, hash: string): Promise<ParsedSource> {
  const absolute = file.path;
  const isVueSfc = absolute.endsWith(".vue");
  if (!isVueSfc) return parseScriptSourceSync(file, text);
  const gaps: EvidenceGap[] = [];
  if (!text.trim()) return { sfc: undefined, scriptAst: null, templateAst: null, shape: 0, gaps };
  const sfc = await parseOptionalSfc(absolute, text, hash);
  if (sfc?.errors.length) {
    gaps.push({
      source: "vue-sfc-parser",
      message: `Cannot fully parse ${file.displayPath}: ${sfc.errors.join("; ")}. Check the component syntax and parser support, then rerun Doctor.`,
      files: [absolute],
    });
  }
  const parsedScript = parseVueScriptsResult(absolute, sfc?.descriptor, text);
  if (parsedScript.errors.length && parsedScript.incomplete) {
    gaps.push({
      source: "script-parser",
      message: `Cannot parse ${file.displayPath}: ${parsedScript.errors.join("; ")}. Check the source syntax and parser support, then rerun Doctor.`,
      files: [absolute],
    });
  }
  const scriptAst = parsedScript.ast ?? null;
  const templateAst = sfc?.getTemplateAst() ?? null;
  const descriptor = sfc?.errors.length === 0 ? sfc.descriptor : undefined;
  const scriptAbsent = descriptor && !descriptor.script && !descriptor.scriptSetup;
  const shape =
    (sfc ? sourceShapeFlags.sfc : 0) |
    (scriptAst ? sourceShapeFlags.script : 0) |
    (templateAst ? sourceShapeFlags.template : 0) |
    (scriptAbsent ? sourceShapeFlags.noScript : 0) |
    (descriptor && !descriptor.template ? sourceShapeFlags.noTemplate : 0);
  return { sfc, scriptAst, templateAst, shape, gaps };
}

function addEvidenceGaps(session: ScanSession, gaps: readonly EvidenceGap[]): void {
  if (gaps.length)
    session.project.evidenceGaps = [...(session.project.evidenceGaps ?? []), ...gaps];
}

async function parseOptionalSfc(
  absolute: string,
  text: string,
  hash: string,
): Promise<Awaited<ReturnType<typeof parseSfcFile>> | undefined> {
  try {
    return await parseSfcFile(absolute, text, hash);
  } catch (error) {
    if (isModuleNotFound(error)) return undefined;
    throw error;
  }
}

function isModuleNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND";
}

function createFileFacts(
  session: ScanSession,
  file: ScanFileEntry,
  fileId: number,
  text: string,
  hash: string,
  { scriptAst, templateAst, sfc }: ParsedSource,
): FileFacts {
  const imports: ImportFact[] = [];
  const exports: ExportFact[] = [];
  const reExports: ReExportFact[] = [];
  const dynamicImports: DynamicImportFact[] = [];
  const typeReferences: TypeReferenceFact[] = [];
  const calls: Array<{ name: string; range?: ReturnType<DoctorHelpers["rangeFromOffsets"]> }> = [];
  const macros: Array<{ name: string; range?: ReturnType<DoctorHelpers["rangeFromOffsets"]> }> = [];
  const templateRefs: TemplateFact[] = [];
  const rangeOf = (start: number, end: number) =>
    session.helpers.rangeFromOffsets(file.path, text, start, end);
  const component =
    sfc && (scriptAst || templateAst)
      ? // Boundary: `SourceFileHandle["sfc"].descriptor` is `unknown`; `parseSfcFile` builds it with compiler-sfc.
        createComponentFactsCollector(sfc.descriptor as SFCDescriptor, scriptAst, rangeOf)
      : undefined;

  if (scriptAst) {
    walkAstFacts(scriptAst, (node) => {
      component?.visitScript(node);
      const range = () => nodeRange(session, file.path, text, node);
      if (
        (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
        typeof node.source?.value === "string"
      ) {
        reExports.push({
          source: node.source.value,
          typeOnly: node.exportKind === "type",
          ...(node.type === "ExportNamedDeclaration" &&
            node.specifiers.length > 0 &&
            node.specifiers.every((specifier) => specifier.exportKind === "type") && {
              inlineTypeOnly: true,
            }),
          range: range(),
        });
      }
      collectTypeReferences(node, typeReferences);
      if (node.type === "ImportDeclaration") {
        imports.push({
          source: node.source.value,
          specifiers: node.specifiers.map((specifier) => specifier.local.name),
          kind: node.importKind === "type" ? "type" : "value",
          ...(file.path.endsWith(".vue") && {
            runtimeImportedNames:
              node.importKind === "type"
                ? []
                : node.specifiers.flatMap<string | null>((specifier) =>
                    specifier.type === "ImportNamespaceSpecifier"
                      ? [null]
                      : specifier.type === "ImportSpecifier" && specifier.importKind === "type"
                        ? []
                        : [importedName(specifier)],
                  ),
          }),
          ...(node.specifiers.length > 0 &&
            node.specifiers.every(
              (specifier) =>
                specifier.type === "ImportSpecifier" && specifier.importKind === "type",
            ) && { inlineTypeOnly: true }),
          range: range(),
        });
      } else if (node.type === "ExportNamedDeclaration") {
        const source = node.source?.value || undefined;
        for (const specifier of node.specifiers) {
          exports.push({
            name: moduleExportName(specifier.exported),
            localName: moduleExportName(specifier.local),
            source,
            kind: node.exportKind === "type" || specifier.exportKind === "type" ? "type" : "value",
            range: nodeRange(session, file.path, text, specifier),
          });
        }
        if (node.declaration)
          collectDeclarationExports(session, file.path, text, node.declaration, exports);
      } else if (node.type === "ExportDefaultDeclaration") {
        exports.push({ name: "default", kind: "value", range: range() });
      } else if (node.type === "ExportAllDeclaration") {
        exports.push({
          name: "*",
          kind: node.exportKind === "type" ? "type" : "value",
          source: node.source.value,
          range: range(),
        });
      } else if (node.type === "ImportExpression") {
        dynamicImports.push({ source: staticString(node.source) ?? null, range: range() });
      } else if (node.type === "CallExpression") {
        const name = session.helpers.getCalleeName(node);
        if (name) {
          const fact = { name, range: range() };
          calls.push(fact);
          if (
            /^(defineProps|defineEmits|defineModel|defineExpose|defineOptions|withDefaults)$/.test(
              name,
            )
          )
            macros.push(fact);
        }
        if (name === "import")
          dynamicImports.push({
            source: staticString(node.arguments.at(0)) ?? null,
            range: range(),
          });
      }
    });
  }

  const visitAttribute = (name: string, value: string | undefined, start: number, end: number) => {
    if (name === "ref" || name === "key")
      templateRefs.push({ name, value, range: rangeOf(start, end) });
  };
  // Every template belongs to an SFC, so the Component Facts walk is the only template walk.
  const componentFacts = component?.finish(templateAst, visitAttribute);

  return {
    fileId,
    path: file.path,
    relativePath: file.displayPath,
    sourceKind: file.sourceKind,
    moduleName: file.moduleName,
    lang: detectLang(file.path),
    fileHash: hash,
    sfc: sfc?.blockHashes,
    imports,
    exports,
    reExports,
    dynamicImports,
    typeReferences,
    calls,
    templateRefs,
    macros,
    diagnosticsHints: [],
    ...(componentFacts && { component: componentFacts }),
    ...(scriptAst && { metrics: collectFileMetrics(scriptAst, text) }),
  };
}

/** The exports a file names only as types, which stay declared even when nothing calls them. */
function collectTypeReferences(node: Node, references: TypeReferenceFact[]) {
  if (node.type === "ImportDeclaration") {
    for (const binding of node.specifiers) {
      if (binding.type === "ImportSpecifier") {
        if (node.importKind === "type" || binding.importKind === "type")
          references.push({ source: node.source.value, name: importedName(binding) });
      } else if (node.importKind === "type" && binding.type === "ImportNamespaceSpecifier") {
        references.push({ source: node.source.value });
      }
    }
  } else if (node.type === "ExportNamedDeclaration" && node.source) {
    for (const binding of node.specifiers) {
      if (node.exportKind === "type" || binding.exportKind === "type")
        references.push({ source: node.source.value, name: moduleExportName(binding.local) });
    }
  } else if (node.type === "ExportAllDeclaration" && node.exportKind === "type") {
    references.push({ source: node.source.value });
  } else if (node.type === "TSImportType") {
    const source = staticString(node.source);
    if (source === undefined) return;
    let name = node.qualifier;
    while (name?.type === "TSQualifiedName") name = name.left;
    references.push({ source, name: name?.name });
  }
}

function collectDeclarationExports(
  session: ScanSession,
  file: string,
  text: string,
  node: Declaration,
  exports: ExportFact[],
) {
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "ClassDeclaration" ||
    node.type === "TSEnumDeclaration" ||
    node.type === "TSModuleDeclaration"
  ) {
    const name = node.id?.type === "Identifier" ? node.id.name : undefined;
    if (name)
      exports.push({
        name,
        localName: name,
        kind: node.declare ? "type" : "value",
        range: nodeRange(session, file, text, node),
      });
  } else if (node.type === "VariableDeclaration") {
    for (const declaration of node.declarations) {
      for (const name of patternNames(declaration.id))
        exports.push({
          name,
          localName: name,
          kind: node.declare ? "type" : "value",
          range: nodeRange(session, file, text, declaration),
        });
    }
  } else if (node.type === "TSTypeAliasDeclaration" || node.type === "TSInterfaceDeclaration") {
    exports.push({
      name: node.id.name,
      localName: node.id.name,
      kind: "type",
      range: nodeRange(session, file, text, node),
    });
  }
}

/**
 * Visits `root` and every node below it, children in visitor-key order. File Facts keep the order
 * this walk gives, which differs from the source order `walk` in core/ast.ts uses.
 */
export function walkAstFacts(root: unknown, visit: (node: Node) => void) {
  if (!isNode(root)) return;
  visit(root);
  for (const key of getNodeVisitorKeys(root)) {
    const value: unknown = Reflect.get(root, key);
    if (Array.isArray(value)) {
      for (const child of value) walkAstFacts(child, visit);
    } else walkAstFacts(value, visit);
  }
}

function nodeRange(session: ScanSession, file: string, source: string, node: Node) {
  return session.helpers.rangeFromOffsets(file, source, node.start, node.end);
}

function detectLang(file: string): FileFacts["lang"] {
  if (file.endsWith(".vue")) return "vue";
  if (file.endsWith(".tsx")) return "tsx";
  if (file.endsWith(".jsx")) return "jsx";
  if (file.endsWith(".ts") || file.endsWith(".mts") || file.endsWith(".cts")) return "ts";
  if (file.endsWith(".js") || file.endsWith(".mjs") || file.endsWith(".cjs")) return "js";
  if (file.endsWith(".mdc")) return "mdc";
  if (file.endsWith(".md")) return "md";
  return "unknown";
}
