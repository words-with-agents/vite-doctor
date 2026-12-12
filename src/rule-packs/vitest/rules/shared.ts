import { ruleReporter } from "../../../core/index.js";
import { vitestDiagnosticRegistry } from "../diagnostics.js";

export const report = ruleReporter(vitestDiagnosticRegistry);
