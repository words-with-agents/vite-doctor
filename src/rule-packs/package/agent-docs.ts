import ignore from "ignore";
import { dirname, normalize, relative, resolve } from "pathe";
import { isRecord } from "../../core/internal/utils.js";
import type { RuleContext } from "../../core/primitives.js";
import { packageWorkspace } from "./manifests.js";

export interface AgentDoc {
  file: string;
  text: string;
}

export interface DocReference {
  kind: "path" | "script";
  /** The path relative to the repository root, or the script name. */
  target: string;
  /** The text as written, for the message. */
  written: string;
  start: number;
  end: number;
}

const DOC_NAMES = ["AGENTS.md", "CLAUDE.md"];

/** Directories a build, install or tool run creates, so a missing one proves nothing. */
const GENERATED = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "output",
  ".output",
  ".nuxt",
  ".next",
  ".cache",
  ".turbo",
  ".vite",
  ".nitro",
  ".data",
  ".wrangler",
  ".vercel",
  ".netlify",
  ".astro",
  ".svelte-kit",
  "coverage",
  "tmp",
  "temp",
  ".tmp",
  ".perf-lab",
]);

const PATH_CHARACTERS = /^[\w.@+/-]+$/;
const SCRIPT_NAME = /^[\w:.-]+$/;
const VALUE_FLAGS = new Set(["--filter", "-F", "--workspace", "-w"]);
const CHANGES_DIRECTORY = new Set(["--dir", "-C", "--prefix", "--cwd"]);

/** `AGENTS.md` and `CLAUDE.md` of the repository root and of each package in the run. */
export function agentDocs(ctx: RuleContext): AgentDoc[] {
  const workspace = packageWorkspace(ctx);
  const directories = new Set([
    workspace.root,
    ...workspace.packages
      .filter((item) => !relative(ctx.project.root, item.file).startsWith("../"))
      .map((item) => dirname(item.file)),
  ]);
  const seen = new Set<string>();
  const docs: AgentDoc[] = [];
  for (const directory of directories)
    for (const name of DOC_NAMES) {
      const file = resolve(directory, name);
      const real = ctx.fs.realpath(file);
      const text = ctx.fs.readText(file);
      if (real === undefined || text === undefined || seen.has(real)) continue;
      seen.add(real);
      docs.push({ file, text });
    }
  return docs;
}

/** Every script name that any package.json in the repository defines. */
export function repositoryScripts(ctx: RuleContext): Set<string> {
  const key = "package:repository-scripts";
  const cached = ctx.cache.get<Set<string>>(key);
  if (cached) return cached;
  const { root, packages } = packageWorkspace(ctx);
  const names = new Set(packages.flatMap((item) => Object.keys(item.manifest.scripts ?? {})));
  for (const file of ctx.fs.glob("**/package.json", {
    cwd: root,
    exclude: ["**/node_modules/**"],
  })) {
    const manifest = ctx.fs.readJson(file);
    if (isRecord(manifest) && isRecord(manifest.scripts))
      for (const name of Object.keys(manifest.scripts)) names.add(name);
  }
  ctx.cache.set(key, names);
  return names;
}

/** Script names a `pnpm run <name>` or `npm run <name>` command in `command` runs. */
export function runScripts(command: string): string[] {
  const names: string[] = [];
  for (const part of command.split(/&&|\|\||;|\|/)) {
    const tokens = part.trim().split(/\s+/);
    const manager = tokens.shift();
    if (manager !== "pnpm" && manager !== "npm") continue;
    if (tokens.some((token) => CHANGES_DIRECTORY.has(token.split("=")[0]))) continue;
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token === "run" || token === "run-script") {
        const name = tokens.at(index + 1);
        if (name !== undefined && SCRIPT_NAME.test(name) && !name.startsWith("-")) names.push(name);
        break;
      }
      if (token.startsWith("-")) {
        if (VALUE_FLAGS.has(token)) index++;
        continue;
      }
      // pnpm runs an unknown command as an executable, so only a namespaced name is surely a script.
      if (manager === "pnpm" && token.includes(":") && SCRIPT_NAME.test(token)) names.push(token);
      break;
    }
  }
  return names;
}

/**
 * Backticked paths, backticked `pnpm run` commands and link targets outside fenced code. A
 * reference that is a URL, glob, placeholder, alias or generated directory is not returned.
 */
export function docReferences(text: string): DocReference[] {
  const references: DocReference[] = [];
  let offset = 0;
  let fence: string | undefined;
  for (const line of text.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (fence === undefined) fence = marker[0].repeat(3);
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    for (const span of line.matchAll(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)) {
      const written = span[2].trim();
      const start =
        lineStart + span.index + span[1].length + (span[2].length - span[2].trimStart().length);
      const end = start + written.length;
      for (const name of runScripts(written))
        references.push({ kind: "script", target: name, written, start, end });
      const path = cleanPath(written, true);
      if (path) references.push({ kind: "path", target: path, written, start, end });
    }
    for (const link of line.matchAll(/!?\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
      const written = link[1];
      const path = cleanPath(written, false);
      const start = lineStart + link.index + link[0].indexOf(written);
      if (path)
        references.push({
          kind: "path",
          target: path,
          written,
          start,
          end: start + written.length,
        });
    }
  }
  return references;
}

function cleanPath(written: string, code: boolean): string | undefined {
  let path = written;
  if (!code) path = path.replace(/[?#].*$/, "");
  else path = path.replace(/#L\d+(?:-L?\d+)?$/, "").replace(/:\d+(?::\d+)?$/, "");
  path = path.replace(/^\.\//, "").replace(/\/+$/, "");
  if (
    !path.includes("/") ||
    !PATH_CHARACTERS.test(path) ||
    path.startsWith("/") ||
    path.startsWith("@") ||
    path.includes("...") ||
    path.includes("//")
  )
    return undefined;
  const normalized = normalize(path);
  return normalized.split("/").some((segment) => GENERATED.has(segment)) ? undefined : normalized;
}

/**
 * Doc paths that do not exist. A path resolves against the doc's directory, the repository root
 * or any workspace package, because a root doc often names a file by its package-relative path. It
 * counts as repository-relative only when its first directory exists in the doc's directory or the
 * root, so `owner/repo`, aliases and examples stay silent.
 */
export function missingPaths(
  ctx: RuleContext,
  doc: AgentDoc,
  references: readonly DocReference[],
): DocReference[] {
  const { root, packages } = packageWorkspace(ctx);
  const ignored = ignore();
  const gitignore = ctx.fs.readText(resolve(root, ".gitignore"));
  if (gitignore !== undefined) ignored.add(gitignore);
  const anchors = [...new Set([dirname(doc.file), root])];
  const bases = [...new Set([...anchors, ...packages.map((item) => dirname(item.file))])];
  return references.filter((reference) => {
    if (reference.kind !== "path") return false;
    for (const base of bases) {
      const absolute = resolve(base, reference.target);
      const inRepository = relative(root, absolute);
      if (inRepository.startsWith("..")) continue;
      if (ctx.fs.exists(absolute)) return false;
      if (ignored.ignores(inRepository) || ignored.ignores(`${inRepository}/`)) return false;
    }
    const first = reference.target.split("/")[0];
    return (
      first !== ".." && anchors.some((base) => ctx.fs.stat(resolve(base, first))?.isDirectory())
    );
  });
}
