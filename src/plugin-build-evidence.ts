import { isBuiltin } from "node:module";
import { decodedMappings, TraceMap } from "@jridgewell/trace-mapping";
import { dirname, isAbsolute, relative, resolve } from "pathe";
import type { Plugin } from "vite";
import type { Node } from "./core/ast.js";
import { walkAstFacts } from "./core/internal/facts.js";
import { analyzeScript, scopeDialect } from "./core/internal/script-scope.js";
import type { ViteBuildEnvironment } from "./rule-packs/vite/rules/build-evidence.js";

type GenerateBundle = NonNullable<Plugin["generateBundle"]>;
type GenerateHook = Extract<GenerateBundle, (...args: never[]) => unknown>;
type Graph = ThisParameterType<GenerateHook>;
type Output = Parameters<GenerateHook>[0];
type Bundle = Parameters<GenerateHook>[1];
type Chunk = Extract<Bundle[string], { type: "chunk" }>;

const BROWSER_STUB = "__vite-browser-external";
const PRELOAD_CALLBACK = /^\(?\(\)\s*=>\s*/;
type ImportUse = { specifier: string; start: number; dynamic: boolean };

function isBrowserStub(id: string) {
  return id === BROWSER_STUB || id.startsWith(`${BROWSER_STUB}:`);
}

/** The modules of each chunk that import a browser stub, with the ids they import. */
export function browserStubImporters(
  graph: Graph,
  bundle: Bundle,
  resolutions: ReadonlyMap<string, string> | undefined,
) {
  const importers = new Map<string, Map<string, readonly string[]>>();
  const stubImporters = new Set<string>();
  for (const [key, resolvedId] of resolutions ?? [])
    if (isBrowserStub(resolvedId)) stubImporters.add(key.slice(0, key.indexOf("\0")));
  const chunks = Object.values(bundle).filter((item) => item.type === "chunk");
  if (!stubImporters.size || !chunks.some((chunk) => chunk.moduleIds.some(isBrowserStub)))
    return importers;
  for (const chunk of chunks) {
    const candidates = new Map<string, readonly string[]>();
    for (const moduleId of chunk.moduleIds) {
      if (!stubImporters.has(moduleId)) continue;
      if (!isAbsolute(moduleId) || !/\.[cm]?[jt]sx?$/.test(moduleId)) continue;
      const info = graph.getModuleInfo(moduleId);
      const imports = info ? [...info.importedIds, ...info.dynamicallyImportedIds] : [];
      if (imports.some(isBrowserStub)) candidates.set(moduleId, imports);
    }
    if (candidates.size) importers.set(chunk.fileName, candidates);
  }
  return importers;
}

export function collectBuildEnvironment(
  graph: Graph,
  output: Output,
  bundle: Bundle,
  root: string,
  name: string,
  privateMaps: boolean,
  resolutions: ReadonlyMap<string, string> | undefined,
  importers: ReturnType<typeof browserStubImporters>,
) {
  const id = (file: string) => {
    if (!isAbsolute(file)) return file;
    const path = relative(root, file);
    return path.startsWith("../") || isAbsolute(path) ? file : path;
  };
  const environment: ViteBuildEnvironment = {
    name,
    consumer: "client",
    chunks: [],
    entries: [],
    importers: Object.create(null),
    browserStubReads: [],
  };
  const chunks = Object.values(bundle).filter((item) => item.type === "chunk");
  const stubChunks = new Map(
    chunks.flatMap((chunk) => {
      const stubs = chunk.moduleIds.filter(isBrowserStub);
      return stubs.length ? [[chunk.fileName, stubs] as const] : [];
    }),
  );
  const outputDir = output.dir ?? dirname(output.file ?? resolve(root, "dist/index.js"));
  const missingMapIds = new Set<string>();
  for (const chunk of chunks) {
    const candidates = importers.get(chunk.fileName);
    // Rolldown serializes and parses the whole map on the first read, so read it only for a candidate.
    const map = candidates ? chunk.map : undefined;
    const mapFile = chunk.sourcemapFileName ?? `${chunk.fileName}.map`;
    if (privateMaps) {
      if (chunk.sourcemapFileName) delete bundle[chunk.sourcemapFileName];
      chunk.sourcemapFileName = null;
      chunk.map = null;
    }
    if (!candidates || !resolutions) continue;
    if (!map) {
      for (const moduleId of candidates.keys()) missingMapIds.add(id(moduleId));
      continue;
    }
    environment.browserStubReads.push(
      ...traceReads(
        chunk,
        map,
        resolve(outputDir, mapFile),
        candidates,
        stubChunks,
        id,
        resolutions,
      ),
    );
  }
  if (!environment.browserStubReads.length && !missingMapIds.size)
    return { environment, missingMapIds };
  for (const chunk of chunks) {
    environment.chunks.push({
      fileName: chunk.fileName,
      isEntry: chunk.isEntry,
      modules: chunk.moduleIds.map(id),
    });
    if (chunk.isEntry && chunk.facadeModuleId) environment.entries.push(id(chunk.facadeModuleId));
    for (const moduleId of chunk.moduleIds) {
      const info = graph.getModuleInfo(moduleId);
      if (info)
        environment.importers[id(moduleId)] = [...info.importers, ...info.dynamicImporters].map(id);
    }
  }
  return { environment, missingMapIds };
}

function traceReads(
  chunk: Chunk,
  map: NonNullable<Chunk["map"]>,
  mapFile: string,
  candidates: ReadonlyMap<string, readonly string[]>,
  stubChunks: Map<string, string[]>,
  id: (file: string) => string,
  resolutions: ReadonlyMap<string, string>,
) {
  if (map.version !== 3) return [];
  const trace = new TraceMap({ ...map, version: 3 });
  const sources = trace.sources.map((source, index) => {
    const file = resolve(dirname(mapFile), trace.sourceRoot ?? "", source ?? "");
    const text = trace.sourcesContent?.[index];
    if (!text || !candidates.has(file)) return;
    return { file, lines: lineStarts(text), uses: importUses(text, file) };
  });
  if (!sources.some((source) => source?.uses.size)) return [];
  const matches: Array<{ line: number; column: number; file: string; use: ImportUse }> = [];
  for (const [line, segments] of decodedMappings(trace).entries()) {
    for (const segment of segments) {
      if (segment.length === 1) continue;
      const [column, index, sourceLine, sourceColumn] = segment;
      const source = sources[index];
      const use = source?.uses.get(source.lines[sourceLine] + sourceColumn);
      if (source && use) matches.push({ line, column, file: source.file, use });
    }
  }
  // A builtin import the bundler dropped has no mapping left, so the chunk needs no parse.
  if (!matches.length) return [];
  const generated = analyzeScript(chunk.code, "jsx");
  if (!generated) return [];
  const lines = lineStarts(chunk.code);
  // A bad map can name a line the chunk lacks, or a column past the end of its line.
  const offsets = matches
    .map(({ line, column }) => lines[line] + column)
    .filter((offset) => !Number.isNaN(offset))
    .sort((a, b) => a - b);
  // An identifier is a read because of its own statement, so scope analysis can skip the others.
  // Oxc starts `@decorator export class` after the decorator, so a statement owns the gap before it.
  let next = 0;
  generated.ast.body = generated.ast.body.filter(({ end }) => {
    const first = next;
    while (offsets[next] < end) next++;
    return next > first;
  });
  const reads = new Set(
    [...generated.references.values()]
      .filter((ref) => ref.isRead())
      .map((ref) => ref.identifier.range[0]),
  );
  const dynamic = new Map<number, string[]>();
  walkAstFacts(generated.ast, (expression) => {
    if (expression.type !== "ImportExpression") return;
    const source = importString(expression.source);
    if (!source?.startsWith(".")) return;
    const target = relative(".", resolve(dirname(chunk.fileName), source));
    const stubs = stubChunks.get(target);
    if (stubs && chunk.dynamicImports.includes(target)) dynamic.set(expression.start, stubs);
  });
  const traced = new Map<string, { file: string; use: ImportUse; stubs?: string[] }>();
  for (const { line, column, file, use } of matches) {
    let start = lines[line] + column;
    // Vite wraps a dynamic import in a preload callback, and the map can point at the callback.
    if (use.dynamic)
      start += PRELOAD_CALLBACK.exec(chunk.code.slice(start, start + 16))?.[0].length ?? 0;
    if (!(use.dynamic ? dynamic : reads).has(start)) continue;
    traced.set(`${file}\0${use.start}`, { file, use, stubs: dynamic.get(start) });
  }
  return [...traced.values()].flatMap(({ file, use, stubs }) => {
    const resolvedId = resolutions.get(`${file}\0${use.specifier}`);
    if (
      !resolvedId ||
      !isBrowserStub(resolvedId) ||
      !candidates.get(file)?.includes(resolvedId) ||
      (stubs && !stubs.includes(resolvedId))
    )
      return [];
    return [{ id: id(file), chunk: chunk.fileName, specifier: use.specifier, start: use.start }];
  });
}

function importUses(text: string, file: string): Map<number, ImportUse> {
  const uses = new Map<number, ImportUse>();
  const scope = analyzeScript(text, scopeDialect(file));
  if (!scope) return uses;
  for (const reference of scope.references.values()) {
    if (!reference.isRead() || !reference.isValueReference) continue;
    const definition = reference.resolved?.defs[0];
    if (definition?.type !== "ImportBinding" || definition.parent.type !== "ImportDeclaration")
      continue;
    const { source, range, importKind } = definition.parent;
    if (
      importKind === "type" ||
      (definition.node.type === "ImportSpecifier" && definition.node.importKind === "type")
    )
      continue;
    if (typeof source.value !== "string" || !isBuiltin(source.value)) continue;
    uses.set(reference.identifier.range[0], {
      specifier: source.value,
      start: range[0],
      dynamic: false,
    });
  }
  walkAstFacts(scope.ast, (expression) => {
    if (expression.type !== "ImportExpression") return;
    const specifier = importString(expression.source);
    if (specifier && isBuiltin(specifier))
      uses.set(expression.start, { specifier, start: expression.start, dynamic: true });
  });
  return uses;
}

function importString(node: Node): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && !node.expressions.length)
    return node.quasis[0]?.value.cooked ?? undefined;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g))
    starts.push(match.index + match[0].length);
  return starts;
}
