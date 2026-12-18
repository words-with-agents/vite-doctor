import { defineDoctorDiagnostics } from "../../core/diagnostics.js";

export const typescriptDiagnosticEntries = [
  { code: "TS0001", ruleId: "typescript/evidence/no-chained-type-assertions" },
  { code: "TS0002", ruleId: "typescript/evidence/no-object-parameters" },
  { code: "TS0003", ruleId: "typescript/evidence/no-unknown-type-aliases" },
  { code: "TS0004", ruleId: "typescript/evidence/no-caller-chosen-result-type" },
  { code: "TS0005", ruleId: "typescript/boundaries/no-unvalidated-deserialization" },
  // TS0006 and TS0007 belonged to removed rules; codes are never reused.
  {
    code: "TS0008",
    ruleId: "typescript/strict/require-safety-comment-for-type-assertion",
  },
  { code: "TS0009", ruleId: "typescript/evidence/no-widen-then-assert" },
  { code: "TS0010", ruleId: "typescript/performance/no-reduce-accumulator-copy" },
  { code: "TS0011", ruleId: "typescript/evidence/no-known-value-widening" },
  { code: "TS0012", ruleId: "typescript/performance/no-array-filter-map" },
  { code: "TS0013", ruleId: "typescript/boundaries/no-cross-realm-web-instanceof" },
  { code: "TS0014", ruleId: "typescript/boundaries/no-cross-realm-prototype-identity" },
  { code: "TS0015", ruleId: "typescript/boundaries/no-inherited-key-lookup" },
  { code: "TS0016", ruleId: "typescript/boundaries/no-cross-realm-builtin-instanceof" },
  { code: "TS0017", ruleId: "typescript/strict/no-comments" },
  { code: "TS0018", ruleId: "typescript/strict/no-repeated-safety-reason" },
  { code: "TS0019", ruleId: "typescript/evidence/no-never-under-safety" },
  { code: "TS0020", ruleId: "typescript/evidence/safety-witness-runs-first" },
  // The gaps before TS0034 belong to rules in open pull requests.
  { code: "TS0021", ruleId: "typescript/evidence/no-identity-helper-assertion" },
  { code: "TS0022", ruleId: "typescript/evidence/no-any-type-aliases" },
  { code: "TS0023", ruleId: "typescript/strict/no-cloned-functions" },
  { code: "TS0024", ruleId: "typescript/strict/no-divergent-guards" },
  { code: "TS0025", ruleId: "typescript/evidence/no-dead-parameter-default" },
  { code: "TS0026", ruleId: "typescript/evidence/no-unpassed-parameter" },
  { code: "TS0027", ruleId: "typescript/evidence/no-caller-proven-guard" },
  { code: "TS0028", ruleId: "typescript/evidence/no-probe-on-owned-value" },
  { code: "TS0029", ruleId: "typescript/evidence/no-realm-probe-on-json" },
  { code: "TS0030", ruleId: "typescript/evidence/no-duplicate-recognizers" },
  { code: "TS0031", ruleId: "typescript/strict/no-wide-constant-catch" },
  { code: "TS0032", ruleId: "typescript/evidence/no-try-that-cannot-throw" },
  { code: "TS0033", ruleId: "typescript/strict/require-catch-reason" },
  { code: "TS0034", ruleId: "typescript/evidence/no-fallback-after-proof" },
  { code: "TS0035", ruleId: "typescript/strict/max-lines" },
  { code: "TS0036", ruleId: "typescript/evidence/no-restated-union" },
  { code: "TS0037", ruleId: "typescript/boundaries/no-unvalidated-file-deserialization" },
  { code: "TS0038", ruleId: "typescript/concurrency/no-awaited-guard-without-loop" },
  { code: "TS0039", ruleId: "typescript/concurrency/no-swallowed-cleanup" },
] as const;

export const typescriptDiagnosticRegistry = defineDoctorDiagnostics(typescriptDiagnosticEntries);
export const diagnostics = typescriptDiagnosticRegistry.diagnostics;
