import ignore from "ignore";
import { fromMarkdown } from "mdast-util-from-markdown";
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
  /** A Markdown link target, which resolves against the doc's directory alone. */
  link?: true;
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

const EXAMPLE_LIST = /^(?:for (?:example|instance)|such as|e\.g\.|examples?|samples?)\s*:$/i;
const EXAMPLE_INTRO =
  /^(?:(?:for (?:example|instance)|such as|e\.g\.)[\s,:]|(?:examples?|samples?)\s*:)/i;
const CREATE_PATH =
  /^(?:please\s+)?(?:create|scaffold|generate)\s+(?:(?:a\s+)?(?:new\s+)?(?:file|directory|folder)\s+(?:(?:at|named|called)\s+)?)?$/i;
const PLACEHOLDER_SEGMENT =
  /^(?:foo|bar|baz|qux|example|sample|demo|my|your|new|name|something|xxx|filename)(?:[-_.]|$)/i;
const PATH_CHARACTERS = /^[\w.@+/-]+$/;
const SCRIPT_NAME = /^[\w:.-]+$/;
const VALUE_FLAGS = new Set(["--filter", "-F", "--workspace", "-w"]);
const CHANGES_DIRECTORY = new Set(["--dir", "-C", "--prefix", "--cwd"]);
const IF_PRESENT = /^--(?:no-)?if-present(?:=|$)/;

/** `AGENTS.md` and `CLAUDE.md` of the repository root and of each package in the run. */
export function agentDocs(ctx: RuleContext): AgentDoc[] {
  const workspace = packageWorkspace(ctx);
  // A package-local run reports on that package's docs; the workspace root's doc is evidence only.
  const directories = new Set(
    [workspace.root, ...workspace.packages.map((item) => dirname(item.file))].filter(
      (directory) => {
        const path = relative(ctx.project.root, directory);
        return path !== ".." && !path.startsWith("../");
      },
    ),
  );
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

/** Splits a shell command line into the words of each command, honoring quotes. */
function shellCommands(line: string): string[][] {
  const commands: string[][] = [[]];
  let word: string | undefined;
  let quote: string | undefined;
  const endWord = () => {
    if (word !== undefined) commands.at(-1)!.push(word);
    word = undefined;
  };
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    const next = line.at(index + 1);
    if (char === "\\" && (!quote || (quote === '"' && /["\\$`\n]/.test(next ?? "")))) {
      if (next === undefined) return [];
      if (next !== "\n") word = (word ?? "") + next;
      index++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= "";
    } else if (/\s/.test(char)) {
      endWord();
    } else if (char === "&" || char === "|" || char === ";") {
      endWord();
      if (commands.at(-1)!.length) commands.push([]);
    } else {
      word = (word ?? "") + char;
    }
  }
  if (quote) return [];
  endWord();
  return commands;
}

/** Script names a `pnpm run <name>` or `npm run <name>` command in `command` requires. */
export function runScripts(command: string): string[] {
  const names: string[] = [];
  for (const words of shellCommands(command)) {
    const manager = words.shift();
    if (manager !== "pnpm" && manager !== "npm") continue;
    const end = words.indexOf("--");
    const tokens = end === -1 ? words : words.slice(0, end);
    if (tokens.some((token) => CHANGES_DIRECTORY.has(token.split("=")[0]))) continue;
    const mayBeOptional = (scriptIndex: number) => {
      if (manager === "npm") {
        return tokens.some((token) => IF_PRESENT.test(token) && token !== "--if-present=false");
      }
      const flag = tokens.slice(0, scriptIndex).findLast((token) => IF_PRESENT.test(token));
      return flag === "--if-present" || flag === "--if-present=true";
    };
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      if (token === "run" || token === "run-script") {
        let scriptIndex = index + 1;
        while (scriptIndex < tokens.length && IF_PRESENT.test(tokens[scriptIndex])) scriptIndex++;
        const name = tokens.at(scriptIndex);
        if (
          name !== undefined &&
          SCRIPT_NAME.test(name) &&
          !name.startsWith("-") &&
          !mayBeOptional(scriptIndex) &&
          !(manager === "npm" && name === "env")
        )
          names.push(name);
        break;
      }
      if (token.startsWith("-")) {
        if (VALUE_FLAGS.has(token)) index++;
        continue;
      }
      // pnpm runs an unknown command as an executable, so only a namespaced name is surely a script.
      if (
        manager === "pnpm" &&
        token.includes(":") &&
        SCRIPT_NAME.test(token) &&
        !mayBeOptional(index)
      )
        names.push(token);
      break;
    }
  }
  return names;
}

interface MarkdownNode {
  type: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  value?: string;
  url?: string;
}

/**
 * Inline code and link targets that Markdown itself parses, so fenced blocks of any shape and
 * links inside code spans are not read. A reference that is a URL, glob, placeholder, alias, generated
 * directory or example is not returned.
 */
export function docReferences(text: string): DocReference[] {
  const references: DocReference[] = [];
  const visit = (node: MarkdownNode, exampleList = false, blockStart?: number) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (["paragraph", "heading", "tableRow"].includes(node.type)) blockStart = start;
    if (!exampleList && start !== undefined && end !== undefined) {
      const prefix = blockStart === undefined ? "" : text.slice(blockStart, start);
      const introduction = prefix
        .split(/(?<!\be\.g)[.!?;]\s+/i)
        .at(-1)!
        .trimStart();
      const source = text.slice(start, end);
      if (node.type === "inlineCode" && node.value !== undefined) {
        const written = node.value.trim();
        const at = source.indexOf(written);
        const from = start + (at === -1 ? 0 : at);
        const to = at === -1 ? end : from + written.length;
        collect(references, introduction, { written, start: from, end: to });
      } else if (
        (node.type === "link" || node.type === "image" || node.type === "definition") &&
        node.url
      ) {
        const at = source.indexOf(node.url, source.search(/\]\(|\]:/));
        if (at !== -1)
          collect(references, introduction, {
            written: node.url,
            start: start + at,
            end: start + at + node.url.length,
            link: true,
          });
      }
    }
    const kids = node.children ?? [];
    let previous: MarkdownNode | undefined;
    for (const child of kids) {
      const followsExampleLabel =
        child.type === "list" && previous?.type === "paragraph"
          ? EXAMPLE_LIST.test(
              text.slice(previous.position?.start.offset, previous.position?.end.offset).trim(),
            )
          : false;
      visit(child, exampleList || followsExampleLabel, blockStart);
      previous = child;
    }
  };
  visit(fromMarkdown(text));
  return references;
}

function collect(
  references: DocReference[],
  introduction: string,
  found: { written: string; start: number; end: number; link?: true },
) {
  if (EXAMPLE_INTRO.test(introduction)) return;
  const { written, start, end, link } = found;
  if (!link)
    for (const name of runScripts(written))
      references.push({ kind: "script", target: name, written, start, end });
  const path = cleanPath(written, !link);
  if (
    path &&
    !CREATE_PATH.test(introduction) &&
    !path.split("/").some((segment) => PLACEHOLDER_SEGMENT.test(segment))
  )
    references.push({ kind: "path", target: path, written, start, end, ...(link && { link }) });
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
 * Doc paths that do not exist. A backticked path resolves against the doc's directory, the
 * repository root or any workspace package, because a root doc often names a file by its
 * package-relative path; a link target resolves against the doc's directory alone. It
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
  const documentDirectory = [dirname(doc.file)];
  const wideAnchors = [...new Set([dirname(doc.file), root])];
  const wideBases = [...new Set([...wideAnchors, ...packages.map((item) => dirname(item.file))])];
  return references.filter((reference) => {
    if (reference.kind !== "path") return false;
    const anchors = reference.link ? documentDirectory : wideAnchors;
    // Most slash-separated words name no directory, so this skips the lookup in every package.
    const first = reference.target.split("/")[0];
    if (first === ".." || !anchors.some((base) => ctx.fs.stat(resolve(base, first))?.isDirectory()))
      return false;
    const bases = reference.link ? documentDirectory : wideBases;
    for (const base of bases) {
      const absolute = resolve(base, reference.target);
      const inRepository = relative(root, absolute);
      if (inRepository.startsWith("..")) continue;
      if (ctx.fs.exists(absolute)) return false;
      if (ignored.ignores(inRepository) || ignored.ignores(`${inRepository}/`)) return false;
    }
    return true;
  });
}
