import { parseSync, rawTransferSupported, type ParseResult, type ParserOptions } from "oxc-parser";

export type ScriptParseLang = "js" | "jsx" | "ts" | "tsx";
import type { ScriptProgram } from "../syntax-types.js";

let rawTransfer: boolean | undefined;

export function parseScriptSync(
  file: string,
  source: string,
  options: ParserOptions = {},
): ParseResult {
  options = { sourceType: "unambiguous", ...options };
  rawTransfer ??= rawTransferSupported();
  if (rawTransfer && fitsRawTransfer(source)) {
    try {
      return parseSync(file, source, { ...options, rawTransfer: true });
    } catch {
      // Raw transfer reserves 6 GiB of virtual memory per buffer; hosts that refuse that reservation
      // keep working on the slower JSON transfer path.
      rawTransfer = false;
    }
  }
  return parseSync(file, source, options);
}

// Raw transfer reserves room in its 2 GiB buffer for every import declaration times every imported
// name, and aborts the process when that runs out. An abort cannot be caught, so a source that could
// reach it, counting a name for every two characters, takes the JSON transfer path.
const RAW_TRANSFER_IMPORT_BUDGET = 16_000_000;

function fitsRawTransfer(source: string): boolean {
  if (source.length ** 2 <= RAW_TRANSFER_IMPORT_BUDGET) return true;
  let imports = 0;
  for (let at = source.indexOf("import"); at !== -1; at = source.indexOf("import", at + 6))
    imports++;
  return imports * source.length <= RAW_TRANSFER_IMPORT_BUDGET;
}

export function parseScript(
  file: string,
  source: string,
  lang = langFromFile(file),
): ScriptProgram | null {
  return parseScriptResult(file, source, lang).ast;
}

export function parseScriptResult(
  file: string,
  source: string,
  lang = langFromFile(file),
  options: Pick<ParserOptions, "astType" | "range"> = {},
): { ast: ScriptProgram | null; errors: string[]; incomplete: boolean } {
  try {
    const result = parseScriptSync(file, source, { sourceType: "module", lang, ...options });
    const errors = result.errors
      .filter((error) => error.severity === "Error")
      .map((error) => error.message);
    const incomplete =
      errors.length > 0 &&
      hasDiscardedSource(source, [
        ...result.program.body,
        ...result.comments,
        ...(result.program.hashbang ? [result.program.hashbang] : []),
      ]);
    return {
      ast: { ...result.program, comments: result.comments },
      errors,
      incomplete,
    };
  } catch (error) {
    return {
      ast: null,
      errors: [error instanceof Error ? error.message : String(error)],
      incomplete: true,
    };
  }
}

function hasDiscardedSource(source: string, ranges: { start: number; end: number }[]): boolean {
  // Recovered statements can coexist with discarded source; parser errors alone do not prove loss.
  ranges.sort((left, right) => left.start - right.start);
  let coveredUntil = 0;
  for (const range of ranges) {
    if (source.slice(coveredUntil, range.start).trim()) return true;
    coveredUntil = Math.max(coveredUntil, range.end);
  }
  return Boolean(source.slice(coveredUntil).trim());
}

export function langFromFile(file: string): ScriptParseLang {
  return file.endsWith(".tsx")
    ? "tsx"
    : file.endsWith(".jsx")
      ? "jsx"
      : file.endsWith(".ts") ||
          file.endsWith(".mts") ||
          file.endsWith(".cts") ||
          file.endsWith(".vue")
        ? "ts"
        : "js";
}
