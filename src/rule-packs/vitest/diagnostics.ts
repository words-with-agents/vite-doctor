import { defineDoctorDiagnostics } from "../../core/diagnostics.js";

export const vitestDiagnosticEntries = [
  { code: "VITEST0001", ruleId: "vitest/mocks/no-own-module-mock" },
  { code: "VITEST0002", ruleId: "vitest/mocks/max-module-mocks" },
  { code: "VITEST0003", ruleId: "vitest/tests/no-assertionless-test" },
  { code: "VITEST0004", ruleId: "vitest/tests/no-self-fulfilling-expect" },
] as const;

const vitestDiagnosticRegistry = defineDoctorDiagnostics(vitestDiagnosticEntries);

export const diagnostics = vitestDiagnosticRegistry.diagnostics;
export const diagnosticCodesByRuleId = vitestDiagnosticRegistry.codesByRuleId;
