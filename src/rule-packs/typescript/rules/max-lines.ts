import { createRule } from "../../../core/index.js";
import { invalidRuleOptions } from "../../../core/internal-diagnostic-handles.js";
import { lineCount, measuredBudget } from "../../../core/internal/size-budget.js";
import { diagnostics } from "../diagnostics.js";

const ruleId = "typescript/strict/max-lines";
const defaultMaxLines = 1000;

export const maxLines = createRule({
  meta: {
    id: ruleId,
    title: "Report files above a line budget",
    description:
      "Report source files with more lines than `maxLines` (1000 by default). Opt-in: no Preset turns it on. With a baseline and `--new-only`, a file already over the limit passes until it grows, and a file that shrinks lowers its ceiling at the next `--update-baseline`.",
    why: "A file that keeps growing collects unrelated functions, so an agent has to read all of it to change one. A budget stops the growth without a rewrite: the baseline records each oversized file at its current length, and the file passes while it stays at or below that ceiling.",
    recommendedReplacement:
      "Move a group of functions that change together into a new module. Do not raise the limit or the baseline ceiling to fit the change, and do not split the file at arbitrary line counts.",
    examples: [
      {
        title: "Move related functions into their own module (with maxLines set to 6)",
        language: "ts",
        filename: "src/routes.ts",
        options: { maxLines: 6 },
        invalid:
          "export const parse = (url: string) => new URL(url)\nexport const route = (url: string) => parse(url).pathname\nexport const isAuthed = (token?: string) => Boolean(token)\nexport const redirect = (path: string) => `/login?next=${path}`\nexport const render = (path: string) => `<main>${path}</main>`\nexport const handle = (url: string) => render(route(url))\nexport const notFound = () => render('/404')",
        valid:
          "import { isAuthed, redirect } from './route-auth'\n\nexport const parse = (url: string) => new URL(url)\nexport const route = (url: string) => parse(url).pathname\nexport const guard = (token?: string) => (isAuthed(token) ? undefined : redirect('/'))",
      },
    ],
    category: "strict",
    severity: "warn",
    confidence: "proven",
    fixable: false,
    docsUrl: "https://vite-doctor.wordswithagents.com/typescript#cap-file-length",
  },
  validateOptions: readMaxLines,
  create(ctx) {
    const limit = readMaxLines(ctx.options);
    const lines = lineCount(ctx.file.text);
    if (lines <= limit) return;
    ctx.report(
      diagnostics.TS0035({
        why: `This file has ${lines} lines, and the limit is ${limit}.`,
        fix: "Move a group of functions that change together into a new module. A baseline records this file at its current length, so it fails again only when it grows.",
      }),
      {
        range: ctx.range(0, ctx.file.text.length),
        fingerprintAnchor: "file",
        data: { budget: measuredBudget(lines, "file", ctx.file.text) },
      },
    );
  },
});

function readMaxLines(options: unknown): number {
  if (options === undefined) return defaultMaxLines;
  const invalid = invalidRuleOptions(ruleId);
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw invalid("options must be an object with `maxLines`");
  // Boundary: `options` is narrowed to `object`; the checks below validate each field.
  const { maxLines = defaultMaxLines, ...unknown } = options as Record<string, unknown>;
  const extra = Object.keys(unknown);
  if (extra.length) throw invalid(`unknown option ${extra.map((key) => `\`${key}\``).join(", ")}`);
  if (typeof maxLines !== "number" || !Number.isInteger(maxLines) || maxLines < 1)
    throw invalid("`maxLines` must be a positive integer");
  return maxLines;
}
