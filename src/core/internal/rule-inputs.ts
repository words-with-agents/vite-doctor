import { globSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { getHeapStatistics } from "node:v8";
import { basename, dirname, resolve } from "pathe";
import type { RuleCache, RuleDirEntry, RuleFileStat, RuleFileSystem } from "../primitives.js";
import { ProjectCompilers, bindProjectCompilers } from "./project-typescript.js";
import { textDigest } from "./cache-store-format.js";
import { globProjectTree } from "./project-files.js";

type EntryKind = "file" | "directory" | "symlink" | "other";

interface Entry {
  kind: Exclude<EntryKind, "symlink">;
  size: number;
  mtimeMs: number;
}

// Workspace Rules each read the whole project in the same order, so a budget smaller than the
// project's text evicts every file before its next read. 128 MB holds large monorepos, and a small
// heap gets a share it can spare. Each worker thread has its own heap limit and its own budget.
const MAX_TEXT_CACHE_BYTES = 128_000_000;
const TEXT_CACHE_HEAP_SHARE = 1 / 16;

export function textCacheBudget(heapLimit = getHeapStatistics().heap_size_limit): number {
  return Math.min(MAX_TEXT_CACHE_BYTES, heapLimit * TEXT_CACHE_HEAP_SHARE);
}

/** V8 stores a string with any character outside Latin-1 in two bytes per character. */
function heapBytes(text: string): number {
  return Buffer.byteLength(text) === text.length ? text.length : text.length * 2;
}

/**
 * Rule inputs are the files, directory listings, and path facts Rules read through `ctx.fs`.
 * Each input has a stable id (`<kind>:<absolute path or pattern>`), and every read is answered
 * once per Doctor Run so all Rules observe the same file system.
 */
export class RuleInputs {
  readonly compilers = new ProjectCompilers();
  readonly root: string;
  private readonly texts = new Map<string, string | undefined>();
  private readonly evictedTextHashes = new Map<string, string>();
  private knownHash?: (path: string) => string | undefined;
  private textBytes = 0;
  private readonly entries = new Map<string, Entry | undefined>();
  private readonly dirs = new Map<string, RuleDirEntry[] | undefined>();
  private readonly realpaths = new Map<string, string | undefined>();
  private readonly globs = new Map<string, string[]>();
  private readonly memory = new Map<string, unknown>();
  private readonly memoryInputs = new Map<string, readonly string[]>();
  private readonly knownText: (path: string) => string | undefined;
  private readonly onStaleRead?: () => void;
  private readonly hidden = new Map<string, Set<string>>();

  constructor(
    root: string,
    knownText: (path: string) => string | undefined = () => undefined,
    cacheDirectory?: string,
    onStaleRead?: () => void,
    private readonly textBudget = textCacheBudget(),
  ) {
    this.root = resolve(root);
    this.knownText = knownText;
    this.onStaleRead = onStaleRead;
    // Doctor's own cache directory changes when Doctor writes it, so listings leave it out
    // instead of making every Rule that walks the project depend on it.
    if (cacheDirectory) {
      const owned = ["doctor", ".vite-doctor"].includes(basename(dirname(cacheDirectory)))
        ? dirname(cacheDirectory)
        : cacheDirectory;
      for (const path of new Set([cacheDirectory, owned])) {
        const names = this.hidden.get(dirname(path)) ?? new Set();
        names.add(basename(path));
        this.hidden.set(dirname(path), names);
      }
    }
  }

  /**
   * One Rule's view of the run: its reads are logged in the order they happen. A `scope` keeps
   * `ctx.cache` values apart for Rules that see a different Project Inventory, such as a Nuxt
   * workspace package with its own inventory.
   */
  frame(scope?: string): RuleInputFrame {
    return new RuleInputFrame(this, scope);
  }

  /** A source may have been hashed and released before its first read through ctx.fs. */
  bindKnownHash(knownHash: (path: string) => string | undefined): void {
    this.knownHash = knownHash;
  }

  analyzedTextHash(path: string): string | undefined {
    return (
      this.evictedTextHashes.get(path) ??
      (this.texts.has(path) ? textDigest(this.texts.get(path)) : undefined)
    );
  }

  hasText(path: string): boolean {
    return this.texts.has(path);
  }

  text(path: string): string | undefined {
    if (this.texts.has(path)) {
      const cached = this.texts.get(path);
      this.texts.delete(path);
      this.texts.set(path, cached);
      return cached;
    }
    const loaded = this.knownText(path);
    let text = loaded;
    if (text === undefined) {
      try {
        text = readFileSync(path, "utf8");
      } catch {
        text = undefined;
      }
    }
    const previousHash =
      this.evictedTextHashes.get(path) ??
      (loaded === undefined ? this.knownHash?.(path) : undefined);
    if (previousHash !== undefined && textDigest(text) !== previousHash) this.onStaleRead?.();
    this.texts.set(path, text);
    if (text) this.textBytes += heapBytes(text);
    while (this.textBytes > this.textBudget && this.texts.size > 1) {
      const oldest = this.texts.keys().next().value;
      if (oldest === undefined) break;
      const value = this.texts.get(oldest);
      this.texts.delete(oldest);
      if (value) this.textBytes -= heapBytes(value);
      if (!this.evictedTextHashes.has(oldest)) {
        this.evictedTextHashes.set(oldest, textDigest(value));
      }
    }
    return text;
  }

  entry(path: string): Entry | undefined {
    if (this.entries.has(path)) return this.entries.get(path);
    let entry: Entry | undefined;
    try {
      const stats = statSync(path, { throwIfNoEntry: false });
      if (stats)
        entry = {
          kind: stats.isFile() ? "file" : stats.isDirectory() ? "directory" : "other",
          size: stats.size,
          mtimeMs: stats.mtimeMs,
        };
    } catch {
      entry = undefined;
    }
    this.entries.set(path, entry);
    return entry;
  }

  dir(path: string): RuleDirEntry[] | undefined {
    if (this.dirs.has(path)) return this.dirs.get(path);
    let entries: RuleDirEntry[] | undefined;
    const hidden = this.hidden.get(path);
    try {
      entries = readdirSync(path, { withFileTypes: true })
        .filter((dirent) => !hidden?.has(dirent.name))
        .map((dirent) =>
          dirEntry(
            dirent.name,
            dirent.isFile()
              ? "file"
              : dirent.isDirectory()
                ? "directory"
                : dirent.isSymbolicLink()
                  ? "symlink"
                  : "other",
          ),
        );
    } catch {
      entries = undefined;
    }
    this.dirs.set(path, entries);
    return entries;
  }

  realpath(path: string): string | undefined {
    if (this.realpaths.has(path)) return this.realpaths.get(path);
    let real: string | undefined;
    try {
      real = realpathSync(path);
    } catch {
      real = undefined;
    }
    this.realpaths.set(path, real);
    return real;
  }

  glob(id: string): string[] {
    let matches = this.globs.get(id);
    if (!matches) {
      // Boundary: glob ids are written as `cwd\0pattern\0...exclude`.
      const [cwd, pattern, ...exclude] = id.split("\0") as [string, string, ...string[]];
      try {
        matches =
          globProjectTree(cwd, pattern, exclude) ??
          globSync(pattern, { cwd, exclude }).map((match) => resolve(cwd, match));
      } catch {
        matches = [];
      }
      this.globs.set(id, matches);
    }
    return matches;
  }

  remembered(key: string): { value: unknown; inputs: readonly string[] } | undefined {
    if (!this.memory.has(key)) return undefined;
    return { value: this.memory.get(key), inputs: this.memoryInputs.get(key) ?? [] };
  }

  remember(key: string, value: unknown, inputs: readonly string[]): void {
    this.memory.set(key, value);
    this.memoryInputs.set(key, inputs);
  }
}

export class RuleInputFrame {
  /** Input ids in read order; memory hits append the inputs of the remembered value. */
  readonly log: string[] = [];
  private builtFs?: RuleFileSystem;
  private builtCache?: RuleCache;

  constructor(
    private readonly inputs: RuleInputs,
    private readonly scope?: string,
  ) {}

  // Every Rule gets a frame for every file, and few of them read an input, so both are built on
  // first use.
  get fs(): RuleFileSystem {
    if (!this.builtFs) {
      this.builtFs = createRuleFileSystem(this.inputs, this.log);
      bindProjectCompilers(this.builtFs, this.inputs.compilers, this.log);
    }
    return this.builtFs;
  }

  get cache(): RuleCache {
    return (this.builtCache ??= createRuleCache(this.inputs, this.log, this.scope));
  }

  /** Unique input ids this frame depended on, in first-read order. */
  readInputs(): string[] {
    return [...new Set(this.log)];
  }
}

function createRuleCache(inputs: RuleInputs, log: string[], scope?: string): RuleCache {
  const misses = new Map<string, number>();
  const scoped = (key: string) => (scope === undefined ? key : `${scope}\0${key}`);
  return {
    get: <T>(rawKey: string) => {
      const key = scoped(rawKey);
      const remembered = inputs.remembered(key);
      if (!remembered) {
        if (!misses.has(key)) misses.set(key, log.length);
        return undefined;
      }
      for (const input of remembered.inputs) log.push(input);
      // SAFETY: The Rule must read each scoped key with the same type it used to store the value.
      return remembered.value as T;
    },
    // A value is attributed the inputs read since this frame missed its key, which is where a
    // Rule computes what it is about to remember.
    set: <T>(rawKey: string, value: T): void => {
      const key = scoped(rawKey);
      const from = misses.get(key);
      if (from === undefined) return;
      misses.delete(key);
      inputs.remember(key, value, [...new Set(log.slice(from))]);
    },
  };
}

function createRuleFileSystem(inputs: RuleInputs, log: string[]): RuleFileSystem {
  const absolute = (path: string) => resolve(inputs.root, path);
  const entry = (path: string) => {
    log.push(`e:${path}`);
    return inputs.entry(path);
  };
  const dir = (path: string) => {
    log.push(`d:${path}`);
    return inputs.dir(path);
  };
  const text = (path: string) => {
    log.push(`t:${path}`);
    return inputs.text(path);
  };
  return {
    readText(path) {
      return text(absolute(path));
    },
    readJson(path) {
      const value = text(absolute(path));
      if (value === undefined) return undefined;
      try {
        const parsed: unknown = JSON.parse(value);
        return parsed;
      } catch {
        return undefined;
      }
    },
    exists(path) {
      return entry(absolute(path)) !== undefined;
    },
    stat(path) {
      const target = absolute(path);
      const found = entry(target);
      if (!found) return undefined;
      const stat: RuleFileStat = {
        isFile: () => found.kind === "file",
        isDirectory: () => found.kind === "directory",
        get size() {
          log.push(`z:${target}`);
          return found.size;
        },
        get mtimeMs() {
          log.push(`m:${target}`);
          return found.mtimeMs;
        },
      };
      return stat;
    },
    readDir(path) {
      return dir(absolute(path));
    },
    readDirRecursive(path) {
      const base = absolute(path);
      const top = dir(base);
      if (!top) return undefined;
      const results: string[] = [];
      const queue: Array<{ path: string; relative: string; entries: RuleDirEntry[] }> = [
        { path: base, relative: "", entries: top },
      ];
      for (let index = 0; index < queue.length; index++) {
        const current = queue[index];
        for (const child of current.entries) {
          const relativePath = current.relative ? `${current.relative}/${child.name}` : child.name;
          results.push(relativePath);
          const childPath = `${current.path}/${child.name}`;
          const isDirectory =
            child.isDirectory() ||
            (child.isSymbolicLink() && entry(childPath)?.kind === "directory");
          if (!isDirectory) continue;
          const entries = dir(childPath);
          if (entries) queue.push({ path: childPath, relative: relativePath, entries });
        }
      }
      return results;
    },
    realpath(path) {
      const target = absolute(path);
      log.push(`r:${target}`);
      return inputs.realpath(target);
    },
    glob(pattern, options = {}) {
      const id = [absolute(options.cwd ?? "."), pattern, ...(options.exclude ?? [])].join("\0");
      log.push(`g:${id}`);
      return inputs.glob(id);
    },
  };
}

function dirEntry(name: string, kind: EntryKind): RuleDirEntry {
  return {
    name,
    isFile: () => kind === "file",
    isDirectory: () => kind === "directory",
    isSymbolicLink: () => kind === "symlink",
  };
}
