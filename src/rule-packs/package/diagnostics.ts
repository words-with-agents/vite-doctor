import { defineDoctorDiagnostics, ruleReporter } from "../../core/diagnostics.js";

export const packageDiagnosticEntries = [
  { code: "PKG0001", ruleId: "package/no-phantom-dependencies" },
  { code: "PKG0002", ruleId: "package/no-phantom-dependencies" },
  { code: "PKG0003", ruleId: "package/no-required-optional-peer" },
  { code: "PKG0004", ruleId: "package/optional-peer-import-in-try" },
  { code: "PKG0005", ruleId: "package/no-pinned-singleton" },
  { code: "PKG0006", ruleId: "package/no-pinned-singleton" },
  { code: "PKG0007", ruleId: "package/no-unforwarded-peer" },
  { code: "PKG0008", ruleId: "package/no-duplicate-singleton" },
  { code: "PKG0009", ruleId: "package/no-condition-after-default" },
  { code: "PKG0010", ruleId: "package/no-shadowed-doctor-script" },
  { code: "PKG0012", ruleId: "package/no-stale-agent-docs" },
  { code: "PKG0013", ruleId: "package/agent-areas" },
  { code: "PKG0014", ruleId: "package/chokepoints" },
  { code: "PKG0015", ruleId: "package/chokepoints" },
  { code: "PKG0016", ruleId: "package/boundaries" },
  { code: "PKG0017", ruleId: "package/boundaries" },
  { code: "PKG0018", ruleId: "package/no-migrated-import" },
  { code: "PKG0019", ruleId: "package/no-invalid-catalog" },
  { code: "PKG0020", ruleId: "package/no-unused-catalog-entry" },
  { code: "PKG0021", ruleId: "package/no-duplicate-catalog-entry" },
  { code: "PKG0022", ruleId: "package/prefer-named-catalogs" },
] as const;

const packageDiagnosticRegistry = defineDoctorDiagnostics(packageDiagnosticEntries);

export const diagnostics = packageDiagnosticRegistry.diagnostics;
export const report = ruleReporter(packageDiagnosticRegistry);
