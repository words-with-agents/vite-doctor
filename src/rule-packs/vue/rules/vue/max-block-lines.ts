import type { SFCBlock, SFCDescriptor } from "@vue/compiler-sfc";
import { invalidRuleOptions } from "../../../../core/internal-diagnostic-handles.js";
import { measuredBudget } from "../../../../core/internal/size-budget.js";
import { diagnostics } from "../../diagnostics.js";
import { createRule } from "./shared.js";

const RULE_ID = "vue/size/max-block-lines";
const DEFAULT_MAX_LINES = 500;
const BLOCK_KINDS = ["template", "script", "style"] as const;

type BlockKind = (typeof BLOCK_KINDS)[number];
type Limits = Record<BlockKind, number>;

const moves: Record<BlockKind, string> = {
  template: "Move the part of the template that changes on its own into a child component.",
  script: "Move the logic that changes on its own into a composable.",
  style:
    "Move the styles of a part that changes on its own into the child component that renders it.",
};

export const maxBlockLines = createRule({
  meta: {
    id: RULE_ID,
    title: "Report component blocks above a line budget",
    category: "component",
    severity: "warn",
    confidence: "proven",
    fixable: false,
    docsUrl: "https://vite-doctor.wordswithagents.com/vue#cap-block-length",
    requires: { sfc: true },
  },
  validateOptions: readLimits,
  create(ctx) {
    if (!ctx.file.isVueSfc) return;
    const descriptor = ctx.file.sfc?.descriptor as SFCDescriptor | undefined;
    if (!descriptor) return;
    const limits = readLimits(ctx.options);
    const blocks: Array<{ kind: BlockKind; subject: string; block: SFCBlock }> = [];
    if (descriptor.template)
      blocks.push({ kind: "template", subject: "template", block: descriptor.template });
    if (descriptor.script)
      blocks.push({ kind: "script", subject: "script", block: descriptor.script });
    if (descriptor.scriptSetup)
      blocks.push({ kind: "script", subject: "script setup", block: descriptor.scriptSetup });
    descriptor.styles.forEach((block, index) =>
      blocks.push({ kind: "style", subject: `style ${index + 1}`, block }),
    );
    const styleOccurrences = new Map<string, number>();
    for (const { kind, subject, block } of blocks) {
      const group =
        kind === "style"
          ? JSON.stringify(
              Object.keys(block.attrs)
                .sort()
                .map((key) => [key, block.attrs[key]]),
            )
          : undefined;
      let anchor = subject;
      if (group !== undefined) {
        const occurrence = (styleOccurrences.get(group) ?? 0) + 1;
        styleOccurrences.set(group, occurrence);
        anchor = `style:${group}:${occurrence}`;
      }
      const lines = blockLines(block.content);
      const limit = limits[kind];
      if (lines <= limit) continue;
      ctx.report(
        diagnostics.VUE0057({
          why: `The ${subject} block has ${lines} lines, and the limit for a ${kind} block is ${limit}.`,
          fix: `${moves[kind]} A baseline records this block at its current length, so it fails again only when it grows.`,
        }),
        {
          range: ctx.range(block.loc.start.offset, block.loc.end.offset + 1),
          fingerprintAnchor: anchor,
          data: { budget: measuredBudget(lines, subject, block.content, group) },
        },
      );
    }
  },
});

/** Lines between the block's tags, without the line break after the opening tag or the indent before the closing one. */
function blockLines(content: string): number {
  const body = content.replace(/^[ \t]*\r?\n/, "").replace(/\r?\n[ \t]*$/, "");
  return body.trim() ? body.split("\n").length : 0;
}

function readLimits(options: unknown): Limits {
  if (options === undefined) return limitsOf(DEFAULT_MAX_LINES);
  const invalid = invalidRuleOptions(RULE_ID);
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw invalid("options must be an object with `maxLines`");
  // Boundary: `options` is narrowed to `object`; the checks below validate each field.
  const { maxLines = DEFAULT_MAX_LINES, ...unknown } = options as Record<string, unknown>;
  const extra = Object.keys(unknown);
  if (extra.length) throw invalid(`unknown option ${extra.map((key) => `\`${key}\``).join(", ")}`);
  if (isLimit(maxLines)) return limitsOf(maxLines);
  const perKind = maxLines && typeof maxLines === "object" && !Array.isArray(maxLines);
  const entries = perKind ? Object.entries(maxLines) : [];
  if (
    !perKind ||
    entries.some(([kind, limit]) => !BLOCK_KINDS.some((name) => name === kind) || !isLimit(limit))
  )
    throw invalid(
      "`maxLines` must be a positive integer, or an object with `template`, `script` and `style` positive integers",
    );
  return { ...limitsOf(DEFAULT_MAX_LINES), ...Object.fromEntries(entries) };
}

function limitsOf(limit: number): Limits {
  return { template: limit, script: limit, style: limit };
}

function isLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}
