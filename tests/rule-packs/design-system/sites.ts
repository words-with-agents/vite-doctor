import { expect } from "vite-plus/test";
import type { Diagnostic } from "../../../src/core/index.ts";

/** Every site a grouped finding covers, in file and offset order. A related site reads its label as `why`. */
export function sites(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics
    .flatMap((diagnostic) => [
      diagnostic,
      ...(diagnostic.related ?? []).map(({ file, range, message }) => ({
        ...diagnostic,
        file,
        range,
        why: message,
        suggestion: undefined,
        fix: null,
        related: undefined,
      })),
    ])
    .toSorted(
      (a, b) => a.file.localeCompare(b.file) || (a.range?.start ?? 0) - (b.range?.start ?? 0),
    );
}

/** The finding that reports `className`, at its own site or at a related one. */
export function findingFor(diagnostics: Diagnostic[], className: string): Diagnostic | undefined {
  return diagnostics.find((diagnostic) =>
    [diagnostic.why, ...(diagnostic.related ?? []).map(({ message }) => message)].some((text) =>
      text.startsWith(`"${className}"`),
    ),
  );
}

/** A related site states its own suggestion after its label, so each expected suggestion is matched as contained text. */
export function withLabels(rows: Array<[number, string]>) {
  return rows.map(([line, suggestion]) => [line, expect.stringContaining(suggestion)]);
}
