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
  colors: Rgb[];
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
  const markdown = ctx.fs.readText(join(dir, "DESIGN.md"));
  if (markdown === undefined) return undefined;
  const tokens = frontmatter(markdown)?.colors;
  const values = colorLeaves(tokens);
  const sidecar = ctx.fs.readJson(join(dir, "DESIGN.json"));
  const extensions = isRecord(sidecar) ? sidecar.extensions : undefined;
  const meta = isRecord(extensions) ? extensions.colorMeta : undefined;
  if (isRecord(meta))
    for (const entry of Object.values(meta)) if (isRecord(entry)) values.push(entry.canonical);
  return {
    colors: values
      .map((value) => {
        if (typeof value !== "string") return undefined;
        return parseRgb(namedColorHex(value) ?? value);
      })
      .filter((rgb): rgb is Rgb => rgb !== undefined),
  };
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

function frontmatter(markdown: string): Record<string, unknown> | undefined {
  const yaml = /^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1];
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
