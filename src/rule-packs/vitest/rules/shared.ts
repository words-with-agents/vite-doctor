import {
  codeForRuleId,
  diagnosticForCode,
  type Confidence,
  type RuleContext,
} from "../../../core/index.js";
import { doctorInternalDiagnostics } from "../../../core/internal-diagnostic-handles.js";
import type { Node } from "../../../core/ast.js";
import { diagnosticCodesByRuleId, diagnostics } from "../diagnostics.js";

export function report(
  ctx: RuleContext,
  node: Node,
  ruleId: string,
  why: string,
  fix: string,
  options: { category?: string; confidence?: Confidence } = {},
) {
  const code = codeForRuleId(diagnosticCodesByRuleId, ruleId);
  if (!code) throw doctorInternalDiagnostics.DOC0013({ ruleId });
  const diagnostic = diagnosticForCode(diagnostics, code);
  if (!diagnostic) throw doctorInternalDiagnostics.DOC0013({ ruleId, code });
  ctx.helpers.report(ctx, node, diagnostic({ why, fix }), {
    ruleId,
    severity: ctx.severity,
    category: options.category ?? "mocks",
    confidence: options.confidence,
  });
}
