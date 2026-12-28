import { extname, normalize } from "pathe";
import type { RuleFileSystem } from "../primitives.js";
import { loadVueCompilerSfc } from "./lazy-parsers.js";
import {
  loadProjectTypeScript,
  projectFrame,
  type ProjectCompilers,
  type ProjectTS,
} from "./project-typescript.js";

type Compiler = ReturnType<typeof loadVueCompilerSfc>;
type CompileOptions = NonNullable<Parameters<Compiler["compileScript"]>[1]>;

/** A type file Vue's compiler holds parsed, and what a component that uses it depends on. */
interface TypeFile {
  /** Rule inputs read to resolve an import to this file and to load it. */
  inputs: Set<string>;
  /** Files loaded with it: Vue merges `export *` targets once and never names them again. */
  loads: Set<string>;
}

// Syntax trees take far more memory than their text, so a run drops them all past this size.
const TYPE_TEXT_CHAR_BUDGET = 6_000_000;

/**
 * The type files Vue's compiler keeps parsed between the components of one Doctor Run. Only the
 * component that loads a file reads it, so later ones replay its Rule inputs into their own log.
 */
let owner: ProjectCompilers | undefined;
const shared = {
  root: "",
  files: new Map<string, TypeFile>(),
  configs: new Map<string, string[]>(),
  chars: 0,
};

/** Drops the parsed type files, so the next compile sees edits. */
export function releaseProjectTypes(): void {
  if (shared.files.size || shared.configs.size) {
    const { invalidateTypeCache } = loadVueCompilerSfc();
    for (const file of shared.files.keys()) invalidateTypeCache(file);
    for (const file of shared.configs.keys()) invalidateTypeCache(file);
  }
  shared.files.clear();
  shared.configs.clear();
  shared.chars = 0;
  owner = undefined;
}

function ownTypes(compilers: ProjectCompilers | undefined, root: string): void {
  const sameTypes =
    compilers !== undefined &&
    owner === compilers &&
    shared.chars <= TYPE_TEXT_CHAR_BUDGET &&
    (shared.root === root ||
      (shared.files.size > 0 && compilers.resolve(shared.root) === compilers.resolve(root)));
  if (!sameTypes) releaseProjectTypes();
  owner = compilers;
  shared.root = root;
}

/** One component's compile: its file reads, attributed to the type files they load. */
class ScriptCompile {
  private readonly log: string[];
  /** Where the reads of the current import start in the log. */
  private mark: number;
  private configMark = 0;
  private config = "";
  private inTypeScript = false;
  private loading = "";
  private readonly barrels: TypeFile[] = [];
  private typescript?: ProjectTS;

  constructor(
    private readonly fs: RuleFileSystem,
    private readonly root: string,
    private readonly missing?: () => void,
  ) {
    this.log = projectFrame(fs)?.log ?? [];
    this.mark = this.log.length;
  }

  readonly host: NonNullable<CompileOptions["fs"]> = {
    fileExists: (path) => {
      const exists = this.fs.stat(path)?.isFile() ?? false;
      if (this.inTypeScript) return exists;
      if (path === declarationOf(this.loading)) this.attribute(this.loading);
      else if (exists) this.resolved(path);
      return exists;
    },
    readFile: (path) => {
      const text = this.fs.readText(path);
      if (this.inTypeScript) return text;
      shared.chars += text?.length ?? 0;
      if (path === declarationOf(this.loading)) {
        this.attribute(this.loading);
      } else {
        const file = this.attribute(path);
        this.loading = path;
        // A comment can hide the star after either keyword, so replay those imports too.
        if (text && /\bexport\s*(?:type\s*)?(?:\*|\/[*/])/.test(text)) this.barrels.push(file);
      }
      return text;
    },
    realpath: (path) => {
      const real = this.fs.realpath(path) ?? path;
      if (!this.inTypeScript) this.resolved(real);
      return real;
    },
  };

  /** Credits the reads since the last import to `path`. */
  private attribute(path: string): TypeFile {
    const key = normalize(path);
    let file = shared.files.get(key);
    if (!file) shared.files.set(key, (file = { inputs: new Set(), loads: new Set() }));
    for (const input of this.log.slice(this.mark)) file.inputs.add(input);
    this.mark = this.log.length;
    return file;
  }

  private resolved(path: string): void {
    this.attribute(path);
    // Which import of a barrel this is stays unknown, so every later one counts as its own.
    for (const barrel of this.barrels) barrel.loads.add(normalize(path));
  }

  /** The project's `typescript`, reporting its reads for one module lookup at a time. */
  typescriptMember(key: string | symbol): unknown {
    this.typescript ??= loadProjectTypeScript(this.root, this.fs);
    const ts = this.typescript;
    if (!ts) {
      this.missing?.();
      throw new Error("Project TypeScript is unavailable");
    }
    // A shared lookup cache would answer a later component without the reads its result depends on.
    if (key === "createModuleResolutionCache") return () => undefined;
    if (key === "findConfigFile") {
      return (...args: Parameters<typeof ts.findConfigFile>) => {
        this.inTypeScript = true;
        this.log.push(`c:${this.root}`);
        const config = ts.findConfigFile(...args);
        this.config = config ?? "";
        this.configMark = this.log.length;
        return config;
      };
    }
    if (key === "resolveModuleName") {
      return (...args: Parameters<typeof ts.resolveModuleName>) => {
        const known = shared.configs.get(this.config);
        if (known) this.log.push(...known);
        else if (this.config) shared.configs.set(this.config, this.log.slice(this.configMark));
        try {
          return ts.resolveModuleName(...args);
        } finally {
          this.inTypeScript = false;
        }
      };
    }
    return Reflect.get(ts, key);
  }

  /** Logs the inputs of the type files this component used, or of every one when unknown. */
  replay(used: Iterable<string> = shared.files.keys()): void {
    const seen = new Set<string>();
    const pending = [...used];
    for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
      if (seen.has(path)) continue;
      seen.add(path);
      const file = shared.files.get(path);
      if (!file) continue;
      for (const input of file.inputs) {
        // Each root has its own compiler check.
        this.log.push(input.startsWith("c:") ? `c:${this.root}` : input);
      }
      pending.push(...file.loads);
    }
  }
}

/** The declaration file Vue looks for next to a type source that is not a script, such as `Foo.vue`. */
function declarationOf(path: string): string | undefined {
  if (!path || /\.[cm]?[tj]sx?$/.test(path)) return undefined;
  const extension = extname(path);
  return `${path.slice(0, -extension.length)}.d${extension}.ts`;
}

// Vue caches the first module returned by registerTS. Forward its reads to the
// current synchronous compilation, including when that project lacks TypeScript.
let active: ScriptCompile | undefined;
// SAFETY: Vue only reads module members, and the proxy forwards each read to the active compiler.
const facade = new Proxy({} as NonNullable<ProjectTS>, {
  get(_, key) {
    if (!active) throw new Error("Project TypeScript is unavailable");
    return active.typescriptMember(key);
  },
});

/**
 * Compiles a component's script against the project's files and TypeScript. `read` runs before
 * the compile ends, for callers that resolve more types from it.
 */
export function compileProjectScript<T>(
  fs: RuleFileSystem,
  root: string,
  descriptor: Parameters<Compiler["compileScript"]>[0],
  options: Omit<CompileOptions, "fs">,
  read: (compiled: ReturnType<Compiler["compileScript"]>, options: CompileOptions) => T,
  missing?: () => void,
): T {
  const compiler = loadVueCompilerSfc();
  compiler.registerTS(() => facade);
  ownTypes(projectFrame(fs)?.compilers, root);
  const compile = new ScriptCompile(fs, root, missing);
  const compileOptions = { ...options, fs: compile.host };
  const previous = active;
  active = compile;
  let used: Iterable<string> | undefined;
  try {
    const compiled = compiler.compileScript(descriptor, compileOptions);
    const result = read(compiled, compileOptions);
    used = compiled.deps ?? [];
    return result;
  } finally {
    active = previous;
    compile.replay(used);
  }
}
