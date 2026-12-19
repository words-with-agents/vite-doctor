import { dirname, isAbsolute, join, relative, resolve } from "pathe";
import type { RuleContext } from "../../../core/index.js";
import { isRecord } from "../../../core/internal/utils.js";
import { v4CandidateEvidence } from "./scale.js";

/** What a Tailwind stylesheet and its imports declare, read without Tailwind's compiler. */
export interface NativeThemeRead {
  /** Color token names from `@theme` blocks, such as `primary` for `--color-primary`. */
  tokens: Set<string>;
  /** Names the stylesheet and its local imports declare through `@utility`. */
  utilities: Map<string, string[]>;
  /** Class selectors written in the stylesheet and its local imports. */
  classes: Set<string>;
  /** Every stylesheet read, in import order. */
  files: string[];
  /** Whether a read stylesheet imports Tailwind. */
  tailwind: boolean;
  /** The `prefix(...)` the Tailwind import sets. */
  prefix: string | null;
}

interface NativeProject {
  dir: string;
  file: string | null;
  root: string;
  cssFile: string | null;
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  "public",
  ".next",
  ".git",
  ".turbo",
  ".registry",
]);
const darkPrelude =
  /\.dark(?![\w-])|prefers-color-scheme\s*:\s*dark|data-(?:theme|mode)=["']?dark|@variant\s+dark\b/;
const importHead = /@import\s+(?:url\(\s*)?["']([^"']+)["']/g;

/** Reads the project's Tailwind theme through `ctx.fs`, so Doctor records each stylesheet as a Rule input. */
export function nativeThemeFor(ctx: RuleContext, fromFile: string): NativeTheme {
  const key = `design-system:native-theme:${dirname(fromFile)}`;
  let theme = ctx.cache.get<NativeTheme>(key);
  if (!theme) {
    theme = new NativeTheme(ctx, fromFile);
    ctx.cache.set(key, theme);
  }
  return theme;
}

export class NativeTheme {
  readonly #ctx: RuleContext;
  readonly #fromFile: string;
  readonly #reads = new Map<string, NativeThemeRead>();
  #themeFile: string | null | undefined;

  constructor(ctx: RuleContext, fromFile: string) {
    this.#ctx = ctx;
    this.#fromFile = fromFile;
  }

  /** The stylesheet that holds the file's Tailwind theme. */
  get themeFile(): string | null {
    if (this.#themeFile !== undefined) return this.#themeFile;
    const project = this.#project();
    if (!project) return (this.#themeFile = null);
    if (project.cssFile && this.#ctx.fs.stat(project.cssFile)?.isFile())
      return (this.#themeFile = project.cssFile);
    const found = this.#discover(project.root);
    return (this.#themeFile = found);
  }

  /** The color token names the theme declares, or null when it declares none. */
  get colorTokens(): Set<string> | null {
    const file = this.themeFile;
    if (!file) return null;
    const { tokens } = this.read(file);
    return tokens.size ? tokens : null;
  }

  read(cssFile: string): NativeThemeRead {
    const cached = this.#reads.get(cssFile);
    if (cached) return cached;
    const read: NativeThemeRead = {
      tokens: new Set(),
      utilities: new Map(),
      classes: new Set(),
      files: [],
      tailwind: false,
      prefix: null,
    };
    this.#readStylesheet(cssFile, new Set(), read, false);
    this.#reads.set(cssFile, read);
    return read;
  }

  /** Tailwind v4's verdict on a class against the theme file, as Doctor's scale reading asks it. */
  candidates() {
    const file = this.themeFile;
    return file ? v4CandidateEvidence(this.#ctx, file) : undefined;
  }

  #project(): NativeProject | null {
    const fs = this.#ctx.fs;
    const start = dirname(resolve(this.#ctx.project.root, this.#fromFile));
    const componentsJson = this.#findUp(start, "components.json");
    if (componentsJson) {
      const json = fs.readJson(componentsJson);
      if (isRecord(json)) {
        const css = isRecord(json.tailwind) ? json.tailwind.css : undefined;
        const dir = dirname(componentsJson);
        return {
          dir,
          file: componentsJson,
          root: this.#packageRoot(dir) ?? dir,
          cssFile: typeof css === "string" && css ? resolve(dir, css) : null,
        };
      }
    }
    const root = this.#packageRoot(start);
    return root ? { dir: root, file: null, root, cssFile: null } : null;
  }

  #packageRoot(from: string): string | null {
    const file = this.#findUp(from, "package.json");
    return file ? dirname(file) : null;
  }

  #findUp(from: string, name: string): string | null {
    const boundary = resolve(this.#ctx.project.root);
    let dir = from;
    for (let depth = 0; depth < 32; depth++) {
      const candidate = join(dir, name);
      if (this.#ctx.fs.stat(candidate)?.isFile()) return candidate;
      const parent = dirname(dir);
      if (parent === dir || dir === boundary) return null;
      dir = parent;
    }
    return null;
  }

  #discover(root: string): string | null {
    const files: string[] = [];
    this.#cssFilesUnder(root, 0, files);
    let best: { file: string; tokens: number; depth: number } | null = null;
    for (const file of files.toSorted()) {
      const read = this.read(file);
      if (!read.tailwind) continue;
      const tokens = read.tokens.size;
      const depth = relative(root, file).split("/").length;
      if (!best || tokens > best.tokens || (tokens === best.tokens && depth < best.depth))
        best = { file, tokens, depth };
    }
    return best?.file ?? null;
  }

  #cssFilesUnder(dir: string, depth: number, out: string[]) {
    if (depth > 5 || out.length > 200) return;
    for (const entry of this.#ctx.fs.readDir(dir) ?? []) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) this.#cssFilesUnder(full, depth + 1, out);
      } else if (entry.name.endsWith(".css")) out.push(full);
    }
  }

  #readStylesheet(cssFile: string, seen: Set<string>, read: NativeThemeRead, fromPackage: boolean) {
    if (seen.has(cssFile) || seen.size > 64) return;
    seen.add(cssFile);
    read.files.push(cssFile);
    const css = this.#ctx.fs.readText(cssFile);
    if (css === undefined) return;
    for (const [name, properties] of parseUtilities(css)) read.utilities.set(name, properties);
    for (const name of parseClassSelectors(css)) read.classes.add(name);
    if (!fromPackage) read.prefix ??= parseTailwindPrefix(css);
    for (const spec of parseImports(css)) {
      if (spec === "tailwindcss" || spec.startsWith("tailwindcss/")) read.tailwind = true;
      const target = this.#resolveImport(dirname(cssFile), spec);
      if (target) this.#readStylesheet(target, seen, read, fromPackage || isPackageFile(target));
    }
    if (!fromPackage) applyTokenDeclarations(parseDeclarations(css), read.tokens);
  }

  #resolveImport(base: string, spec: string): string | null {
    const fs = this.#ctx.fs;
    const real = (file: string) => fs.realpath(file) ?? file;
    const stylesheetAt = (dir: string, name: string) => {
      const file = join(dir, name);
      for (const candidate of [file, `${file}.css`, join(file, "index.css")])
        if (fs.stat(candidate)?.isFile()) return candidate;
      return null;
    };
    if (spec.startsWith(".") || isAbsolute(spec)) {
      const file = resolve(base, spec);
      const found = stylesheetAt(dirname(file), spec.split("/").at(-1) ?? "");
      return found ? real(found) : null;
    }
    const match = /^(@[^/]+\/[^/]+|[^/]+)(?:\/(.*))?$/.exec(spec);
    if (!match) return null;
    const [, name, subpath] = match;
    let dir = base;
    let packageDir: string | null = null;
    for (let depth = 0; depth < 32 && !packageDir; depth++) {
      const candidate = join(dir, "node_modules", name);
      if (fs.stat(join(candidate, "package.json"))?.isFile()) packageDir = candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    if (!packageDir) return null;
    const manifest = fs.readJson(join(packageDir, "package.json"));
    const exported = isRecord(manifest) ? manifest.exports : undefined;
    if (subpath) {
      const target = isRecord(exported) ? styleTarget(exported[`./${subpath}`]) : null;
      const file = target ? join(packageDir, target) : join(packageDir, subpath);
      const found = target
        ? fs.stat(file)?.isFile()
          ? file
          : null
        : stylesheetAt(dirname(file), subpath.split("/").at(-1) ?? "");
      return found ? real(found) : null;
    }
    const rootTarget =
      typeof exported === "string"
        ? exported
        : isRecord(exported)
          ? styleTarget(exported["."] ?? exported)
          : null;
    if (rootTarget && fs.stat(join(packageDir, rootTarget))?.isFile())
      return real(join(packageDir, rootTarget));
    const style = isRecord(manifest) ? manifest.style : undefined;
    const main = isRecord(manifest) ? manifest.main : undefined;
    for (const target of [style, typeof main === "string" && main.endsWith(".css") ? main : null]) {
      if (typeof target === "string" && fs.stat(join(packageDir, target))?.isFile())
        return real(join(packageDir, target));
    }
    const index = stylesheetAt(packageDir, "index");
    return index ? real(index) : null;
  }
}

function styleTarget(entry: unknown, depth = 0): string | null {
  if (typeof entry === "string") return entry.startsWith("./") ? entry : null;
  if (!isRecord(entry) || depth >= 32) return null;
  for (const key of ["style", "default"]) {
    const target = styleTarget(entry[key], depth + 1);
    if (target) return target;
  }
  return null;
}

function isPackageFile(file: string): boolean {
  return file.includes("/node_modules/");
}

function stripComments(css: string): string {
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  while (index < css.length) {
    const char = css[index];
    if (char === "/" && css[index + 1] === "*") {
      parts.push(css.slice(start, index));
      const end = css.indexOf("*/", index + 2);
      index = end === -1 ? css.length : end + 2;
      start = index;
    } else if (char === '"' || char === "'") {
      index++;
      while (index < css.length && css[index] !== char) index += css[index] === "\\" ? 2 : 1;
      index++;
    } else if (css.startsWith("url(", index)) {
      const end = css.indexOf(")", index + 4);
      index = end === -1 ? css.length : end + 1;
    } else index++;
  }
  parts.push(css.slice(start));
  return parts.join("");
}

interface Declaration {
  name: string;
  value: string;
  theme: boolean;
}

function parseDeclarations(css: string): Declaration[] {
  const declarations: Declaration[] = [];
  const stripped = stripComments(css);
  const stack: Array<{ theme: boolean; dark: boolean }> = [];
  let start = 0;
  for (let index = 0; index < stripped.length; index++) {
    const char = stripped[index];
    if (char === "{") {
      const prelude = stripped.slice(start, index).trim();
      const outer = stack.at(-1);
      stack.push({
        theme: (outer?.theme ?? false) || /^@theme\b/.test(prelude),
        dark: (outer?.dark ?? false) || darkPrelude.test(prelude),
      });
      start = index + 1;
    } else if (char === "}" || char === ";") {
      const match = /^\s*--((?:[\w-]+\*?)|\*)\s*:\s*([\s\S]+)$/.exec(stripped.slice(start, index));
      const scope = stack.at(-1);
      if (match && !scope?.dark)
        declarations.push({
          name: match[1],
          value: match[2].trimEnd() || match[2],
          theme: scope?.theme ?? false,
        });
      if (char === "}") stack.pop();
      start = index + 1;
    }
  }
  return declarations;
}

function applyTokenDeclarations(declarations: Declaration[], tokens: Set<string>) {
  for (const { name, value, theme } of declarations) {
    if (!theme) continue;
    const reset = value.trim() === "initial";
    if (name === "*") {
      if (reset) tokens.clear();
      continue;
    }
    if (!name.startsWith("color-")) continue;
    const token = name.slice("color-".length);
    if (token === "*") {
      if (reset) tokens.clear();
    } else if (reset) tokens.delete(token);
    else tokens.add(token);
  }
}

function parseImports(css: string): string[] {
  const out: string[] = [];
  const text = stripComments(css);
  const pattern = new RegExp(importHead);
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const end = text.indexOf(";", pattern.lastIndex);
    if (end === -1) break;
    out.push(match[1]);
    pattern.lastIndex = end + 1;
  }
  return out;
}

function parseTailwindPrefix(css: string): string | null {
  const text = stripComments(css);
  const pattern = new RegExp(importHead);
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (!/^tailwindcss(?:\/|$)/.test(match[1])) continue;
    const end = text.indexOf(";", pattern.lastIndex);
    const rest = text.slice(pattern.lastIndex, end === -1 ? text.length : end);
    const prefix = /\bprefix\(\s*([\w-]+)\s*\)/.exec(rest);
    if (prefix) return prefix[1];
    if (end === -1) break;
    pattern.lastIndex = end;
  }
  return null;
}

function parseUtilities(css: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const stripped = stripComments(css);
  for (const match of stripped.matchAll(/@utility\s+([\w-]+\*?)\s*\{/g))
    out.set(match[1], declaredProperties(stripped, match.index + match[0].length));
  return out;
}

function declaredProperties(css: string, start: number): string[] {
  let depth = 1;
  let index = start;
  while (index < css.length && depth > 0) {
    if (css[index] === "{") depth++;
    else if (css[index] === "}") depth--;
    index++;
  }
  const body = css.slice(start, depth === 0 ? index - 1 : css.length);
  const names = new Set<string>();
  for (const [, name] of body.matchAll(/(?:^|[;{}])\s*(-{0,2}[a-zA-Z][\w-]*)\s*:/g))
    names.add(name.toLowerCase());
  return [...names];
}

function parseClassSelectors(css: string): Set<string> {
  const out = new Set<string>();
  const stripped = stripComments(css).replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  for (const match of stripped.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(match[1]);
  return out;
}
