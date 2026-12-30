import { dirname, isAbsolute, join, relative, resolve } from "pathe";
import type ts from "typescript";
import type { RuleContext } from "../../../core/index.js";
import { loadVueCompilerSfc } from "../../../core/internal/lazy-parsers.js";
import {
  loadProjectTypeScript,
  recordMissingTypeScript,
} from "../../../core/internal/project-typescript.js";
import { parseTypeConfig, typeFiles } from "../../../core/internal/typescript-config.js";
import {
  matchViteAlias,
  readStaticViteAliases,
  type StaticViteAlias,
} from "../../../core/internal/vite-aliases.js";

type TypeScriptModule = typeof ts;

interface TypeProject {
  config: string;
  references: string[];
  files: Set<string>;
  declarations: string[];
  incomplete: boolean;
}

export function envTypeProjects(ctx: RuleContext): TypeProject[] {
  const root = resolve(ctx.project.root);
  const file = resolve(root, ctx.file.path);
  let directory = dirname(file);
  const ts = loadProjectTypeScript(root, ctx.fs);
  const visited = new Set<string>();
  const containingProjects = (config: string): TypeProject[] => {
    if (visited.has(config)) return [];
    visited.add(config);
    // Without the project's TypeScript no config can be read, so any declaration may be missing.
    if (!ts && ctx.fs.stat(config)?.isFile()) {
      recordMissingTypeScript(ctx.project, ctx.file.path);
      return [
        { config, references: [], files: new Set([file]), declarations: [], incomplete: true },
      ];
    }
    const project = ts && readTypeProject(ctx, ts, config);
    if (!project) return [];
    const referenced = project.references.flatMap(containingProjects);
    return project.files.has(file) ? [project, ...referenced] : referenced;
  };
  for (;;) {
    const projects = containingProjects(join(directory, "tsconfig.json"));
    if (projects.length) return projects;
    const appProjects = containingProjects(join(directory, "tsconfig.app.json"));
    if (appProjects.length) return appProjects;
    if (directory === root) return [];
    const parent = dirname(directory);
    const fromRoot = relative(root, parent);
    if (parent === directory || isAbsolute(fromRoot) || /^\.\.(?:\/|$)/.test(fromRoot)) return [];
    directory = parent;
  }
}

function readTypeProject(
  ctx: RuleContext,
  ts: TypeScriptModule,
  config: string,
): TypeProject | null {
  const key = `vite:env-type-project:${config}`;
  const cached = ctx.cache.get<TypeProject | null>(key);
  if (cached !== undefined) return cached;
  const project = loadTypeProject(ctx, ts, config);
  ctx.cache.set(key, project);
  return project;
}

function loadTypeProject(
  ctx: RuleContext,
  ts: TypeScriptModule,
  config: string,
): TypeProject | null {
  if (!ctx.fs.stat(config)?.isFile()) return null;
  const directory = dirname(config);
  const reads = typeFiles(ctx.fs);
  const { readFile, fileExists, directoryExists, realpath, entries } = reads;
  const parsed = parseTypeConfig(ts, config, reads);
  if (!parsed) return null;
  const options = { ...parsed.options, noEmit: true, noLib: true, allowNonTsExtensions: true };
  const vueFiles = new Map<string, string>();
  const scriptSources = new Map<string, string>();
  const vueAliasTargets = new Set<string>();
  let incomplete = false;
  const resolutionHost: ts.ModuleResolutionHost = {
    readFile,
    directoryExists,
    realpath,
    fileExists(file) {
      if (fileExists(file)) return true;
      if (!file.endsWith(".d.vue.ts")) return false;
      const vueFile = `${file.slice(0, -".d.vue.ts".length)}.vue`;
      if (!fileExists(vueFile)) return false;
      vueFiles.set(file, vueFile);
      return true;
    },
  };
  const resolutionCache = ts.createModuleResolutionCache(directory, (file) => file, options);
  const aliasCacheKey = `vite:env-type-project:aliases:${ctx.project.root}`;
  const resolveViteVueAlias = (specifier: string) => {
    let aliases = ctx.cache.get<StaticViteAlias[]>(aliasCacheKey);
    if (!aliases) {
      aliases = readStaticViteAliases(ctx.fs, ctx.project.root);
      ctx.cache.set(aliasCacheKey, aliases);
    }
    const path = matchViteAlias(aliases, specifier)?.path;
    if (path?.endsWith(".vue")) return resolve(path);
  };
  const host: ts.CompilerHost = {
    // Only imports and references matter here, and TypeScript still reads JSDoc in JavaScript files.
    jsDocParsingMode: ts.JSDocParsingMode.ParseForTypeInfo,
    readFile,
    fileExists,
    directoryExists,
    realpath,
    getDirectories: (dir) => entries(dir).directories,
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (file) => file,
    getNewLine: () => "\n",
    getCurrentDirectory: () => directory,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    writeFile: () => {},
    resolveModuleNameLiterals(literals, containingFile, redirectedReference, options, source) {
      return literals.map((literal) => {
        const result = ts.resolveModuleName(
          literal.text,
          containingFile,
          options,
          resolutionHost,
          resolutionCache,
          redirectedReference,
          ts.getModeForUsageLocation(source, literal, options),
        );
        const resolved = result.resolvedModule;
        if (!resolved) {
          if (literal.text.endsWith(".vue")) {
            const vueFile = resolveViteVueAlias(literal.text);
            if (vueFile) vueAliasTargets.add(vueFile);
            else incomplete = true;
          } else if (scriptSources.get(containingFile) === literal.text) {
            incomplete = true;
          }
          return result;
        }
        const vueFile = vueFiles.get(resolved.resolvedFileName);
        if (!vueFile) return result;
        return {
          ...result,
          resolvedModule: { ...resolved, resolvedFileName: vueFile, extension: ts.Extension.Ts },
        };
      });
    },
    getSourceFile(file, target) {
      const text = readFile(file);
      if (text === undefined) return undefined;
      if (!file.endsWith(".vue")) return importsSourceFile(ts, file, text, target);
      return vueSourceFile(ts, file, text, target, scriptSources);
    },
  };
  const program = ts.createProgram(parsed.fileNames, options, host);
  const sources = program.getSourceFiles();
  const files = new Set(sources.map(({ fileName }) => resolve(fileName)));
  for (const target of vueAliasTargets) {
    if (!files.has(target)) incomplete = true;
  }
  return {
    config,
    references: (parsed.projectReferences ?? []).map((reference) =>
      ts.resolveProjectReferencePath(reference),
    ),
    files,
    incomplete,
    declarations: sources
      .filter(({ isDeclarationFile }) => isDeclarationFile)
      .map(({ fileName }) => fileName),
  };
}

/**
 * A source with only the syntax that decides which files a program loads. The program keeps every
 * source until it is complete, and full syntax trees of all dependencies can fill the heap.
 */
function importsSourceFile(
  typescript: typeof ts,
  file: string,
  text: string,
  target: ts.ScriptTarget | ts.CreateSourceFileOptions,
  scriptKind?: ts.ScriptKind,
): ts.SourceFile {
  const source = typescript.createSourceFile(file, text, target, false, scriptKind);
  // TypeScript also loads `require` calls and JSDoc imports of JavaScript files.
  const isJavaScript = source.flags & typescript.NodeFlags.JavaScriptFile;
  if (!source.statements.length || isJavaScript) return source;
  // Leading comments hold the reference directives and JSX pragmas.
  const kept = [text.slice(0, source.statements[0].getStart(source))];
  if (typescript.isExternalModule(source)) kept.push("export {}");
  for (const statement of source.statements) {
    const code = text.slice(statement.getStart(source), statement.end);
    if (
      typescript.isExportDeclaration(statement) ||
      typescript.isModuleDeclaration(statement) ||
      /\bimport\b/.test(code)
    )
      kept.push(code);
  }
  return typescript.createSourceFile(file, kept.join("\n;"), target, false, scriptKind);
}

/** The script blocks of a Vue SFC as one TypeScript source, so its imports and types resolve. */
function vueSourceFile(
  typescript: typeof ts,
  file: string,
  text: string,
  target: ts.ScriptTarget | ts.CreateSourceFileOptions,
  scriptSources: Map<string, string>,
): ts.SourceFile {
  const { descriptor } = loadVueCompilerSfc().parse(text, {
    filename: file,
    sourceMap: false,
    // Leaves template expressions unparsed.
    templateParseOptions: { prefixIdentifiers: false },
  });
  const blocks = [descriptor.script, descriptor.scriptSetup];
  const script = blocks.flatMap((block) => (block ? [block.content] : []));
  const src = descriptor.script?.src;
  if (src) {
    const specifier = src.replace(/(?<!\.d)\.ts$/, ".js").replace(/\.tsx$/, ".jsx");
    scriptSources.set(file, specifier);
    script.push(`import ${JSON.stringify(specifier)};`);
  }
  const generic = descriptor.scriptSetup?.attrs.generic;
  if (typeof generic === "string" && generic)
    script.push(`type __DoctorSfcGeneric<${generic}> = never;`);
  const jsx = blocks.some((block) => block?.lang === "tsx" || block?.lang === "jsx");
  return importsSourceFile(
    typescript,
    file,
    script.join("\n"),
    target,
    jsx ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS,
  );
}
