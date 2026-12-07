import { fromMarkdown } from "mdast-util-from-markdown";
import { join } from "pathe";
import { parseDocument } from "yaml";
import type { RuleContext } from "../../core/index.js";
import { isRecord } from "../../core/internal/utils.js";
import { ownerRoot } from "./rules/inventory.js";
import { namedColorHex, parseRgb, type Rgb } from "./rules/paint.js";

/**
 * What a design doc in the DESIGN.md format declares: its YAML frontmatter holds the tokens, and a
 * `DESIGN.json` sidecar can add each color's canonical value under `extensions.colorMeta`.
 */
export interface DesignDoc {
  path: string;
  colors: Rgb[];
  /** Arbitrary-value classes the prose tells you to write, keyed by utility and value. */
  arbitraryClasses: string[];
  /** Top-level color tokens by name, such as `slate-600`, with their raw and parsed values. */
  named: ReadonlyMap<string, { text: string; rgb: Rgb }>;
}

/** The design doc of the file's workspace package, or else of the project root. */
export function designDoc(ctx: RuleContext): DesignDoc | undefined {
  for (const root of new Set([ownerRoot(ctx), "."])) {
    const key = `design-system:design-doc:${root}`;
    let doc = ctx.cache.get<DesignDoc | null>(key);
    if (doc === undefined) {
      doc = readDesignDoc(ctx, join(ctx.project.root, root)) ?? null;
      ctx.cache.set(key, doc);
    }
    if (doc) return doc;
  }
  return undefined;
}

function readDesignDoc(ctx: RuleContext, dir: string): DesignDoc | undefined {
  const path = join(dir, "DESIGN.md");
  const markdown = ctx.fs.readText(path);
  if (markdown === undefined) return undefined;
  const tokens = frontmatter(markdown)?.colors;
  const values = colorLeaves(tokens);
  const named = new Map<string, { text: string; rgb: Rgb }>();
  if (isRecord(tokens))
    for (const [name, text] of Object.entries(tokens)) {
      const rgb = typeof text === "string" ? colorRgb(text) : undefined;
      if (typeof text === "string" && rgb) named.set(name, { text, rgb });
    }
  const sidecar = ctx.fs.readJson(join(dir, "DESIGN.json"));
  const extensions = isRecord(sidecar) ? sidecar.extensions : undefined;
  const meta = isRecord(extensions) ? extensions.colorMeta : undefined;
  if (isRecord(meta))
    for (const entry of Object.values(meta)) if (isRecord(entry)) values.push(entry.canonical);
  return {
    path,
    arbitraryClasses: prescribedArbitraryClasses(markdown.replace(yamlFrontmatter, "")),
    colors: values
      .map((value) => (typeof value === "string" ? colorRgb(value) : undefined))
      .filter((rgb): rgb is Rgb => rgb !== undefined),
    named,
  };
}

function colorRgb(value: string): Rgb | undefined {
  return parseRgb(namedColorHex(value) ?? value);
}

function colorLeaves(tokens: unknown): unknown[] {
  const values: string[] = [];
  const seen = new Set<object>();
  const pending = isRecord(tokens) ? Object.values(tokens) : [];
  while (pending.length) {
    const token = pending.pop();
    if (typeof token === "string") values.push(token);
    else if (isRecord(token) && !seen.has(token)) {
      seen.add(token);
      for (const child of Object.values(token)) pending.push(child);
    }
  }
  return values;
}

const arbitraryClass = /^-?[a-z][\w-]*-\[[^\]\s]+\]$/;
const prohibition = /\b(?:don['’]?t|do not|never|avoid|instead of|wrong|forbidden)\b/i;
const avoidHeading = /\b(?:don['’]?ts?|avoid|anti-?patterns?)\b/i;
const tableDelimiter = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The key a prescribed class matches by: hex digits fold case, custom property names keep it. */
export function arbitraryClassKey(className: string): string {
  const token =
    /\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\burl\((?:\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)"'\\])*\)|(?<=[[,(\s_]|^-?[a-z][\w-]*-\[color:)#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?=[\]),\s_])/gi;
  return className.replace(token, (part) => (part.startsWith("#") ? part.toLowerCase() : part));
}

type MarkdownBlock = ReturnType<typeof fromMarkdown>["children"][number];
type InlineNode = { type: string; value?: string; children?: InlineNode[] };

function inlineProse(nodes: InlineNode[], code: string[]): string {
  return nodes
    .map((node) => {
      if (node.type === "inlineCode") return `\uFFFC${code.push(node.value ?? "") - 1}\uFFFC`;
      if (node.type === "text") return node.value ?? "";
      return node.children ? inlineProse(node.children, code) : " ";
    })
    .join("");
}

/**
 * A code span such as `bg-[#0D102C]` in a sentence or table row that calls it an arbitrary value
 * to use, outside fenced code and outside a Don'ts section and its subsections. A sentence that
 * forbids it does not count.
 */
function prescribedArbitraryClasses(markdown: string): string[] {
  const found: string[] = [];
  const read = (nodes: InlineNode[], row = false) => {
    const code: string[] = [];
    const prose = inlineProse(nodes, code).replace(/\s+/g, " ");
    for (const unit of row ? [prose] : prose.split(/(?<!\be\.g\.|\bi\.e\.)(?<=[.!?])\s+/i)) {
      if (!/\barbitrary\b/i.test(unit) || prohibition.test(unit)) continue;
      for (const [, index] of unit.matchAll(/\uFFFC(\d+)\uFFFC/g)) {
        const span = code[Number(index)];
        if (span && arbitraryClass.test(span)) found.push(arbitraryClassKey(span));
      }
    }
  };
  const visit = (blocks: MarkdownBlock[]) => {
    let avoidedLevel = 0;
    for (const block of blocks) {
      if (block.type === "heading") {
        if (avoidedLevel && block.depth <= avoidedLevel) avoidedLevel = 0;
        if (!avoidedLevel && avoidHeading.test(inlineProse(block.children, [])))
          avoidedLevel = block.depth;
      } else if (avoidedLevel) continue;
      else if (block.type === "blockquote") visit(block.children);
      else if (block.type === "list") {
        for (const item of block.children) visit(item.children);
      } else if (block.type === "paragraph") {
        const lines = markdown
          .slice(block.position?.start.offset, block.position?.end.offset)
          .split(/\r?\n/);
        const header = lines.at(0);
        const delimiter = lines.at(1);
        if (header?.includes("|") && delimiter?.includes("|") && tableDelimiter.test(delimiter)) {
          for (const line of [header, ...lines.slice(2)]) {
            const row = fromMarkdown(line).children.at(0);
            if (row?.type === "paragraph") read(row.children, true);
          }
        } else read(block.children);
      }
    }
  };
  visit(fromMarkdown(markdown).children);
  return found;
}

const yamlFrontmatter = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function frontmatter(markdown: string): Record<string, unknown> | undefined {
  const yaml = yamlFrontmatter.exec(markdown)?.[1];
  if (yaml === undefined) return undefined;
  const document = parseDocument(yaml);
  if (document.errors.length) return undefined;
  try {
    const value: unknown = document.toJS();
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
