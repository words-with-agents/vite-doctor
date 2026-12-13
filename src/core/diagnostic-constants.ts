import { DOCTOR_DOCS_URL } from "./docs-url.js";

export const DOCTOR_DIAGNOSTICS_DOCS_BASE = `${DOCTOR_DOCS_URL}/diagnostics`;

// Bump whenever fingerprint inputs or occurrence numbering change, so baselines written with the
// previous scheme are reported instead of silently turning recorded findings into new ones.
export const FINGERPRINT_SCHEME = 6;

export const RESERVED_DIAGNOSTIC_CODE_PREFIXES: readonly string[] = [
  "DOC",
  "DS",
  "H3",
  "MCP",
  "NITRO",
  "NUXT",
  "PINIA",
  "PKG",
  "TS",
  "VITE",
  "VITEST",
  "VUE",
];

/** Codes is-mcp-ok reports. Doctor never assigns them, so a code names one check across both tools. */
export const IS_MCP_OK_DIAGNOSTIC_CODES: ReadonlySet<string> = new Set([
  "MCP0005",
  "MCP0006",
  "MCP0007",
  "MCP0008",
  "MCP0009",
  "MCP0010",
]);

/**
 * Diagnostics whose one cause shows up at several related sites, such as an import cycle or state
 * written from many places. Each one's `fix` names the single fix and the mechanical move that only
 * hides the cause; tests/core/structural-fix-guidance.test.ts checks that for every code listed here.
 */
export const STRUCTURAL_DIAGNOSTIC_CODES: readonly string[] = [
  "DOC0001",
  "NUXT0097",
  "PINIA0003",
  "VITE0029",
  "VUE0048",
];

const DIAGNOSTIC_CODE_PATTERN = /^([A-Z][A-Z0-9]*?)(\d{4})$/;

export function diagnosticCodePrefix(code: string): string | undefined {
  return DIAGNOSTIC_CODE_PATTERN.exec(code)?.[1];
}

export function isReservedDiagnosticCode(code: string): boolean {
  const prefix = diagnosticCodePrefix(code);
  return prefix !== undefined && RESERVED_DIAGNOSTIC_CODE_PREFIXES.includes(prefix);
}
