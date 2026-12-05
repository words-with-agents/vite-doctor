import type { DoctorConfig } from "../config.js";
import type { Diagnostic, DoctorSeverity } from "../primitives.js";
import { DEFAULT_WEIGHTS } from "./utils.js";

type Weights = typeof DEFAULT_WEIGHTS;

export function scoreDiagnostics(diagnostics: Diagnostic[], config: DoctorConfig) {
  const weights = { ...DEFAULT_WEIGHTS, ...config.score?.weights };
  const summary = {
    blocker: diagnostics.filter((d) => d.severity === "blocker").length,
    error: diagnostics.filter((d) => d.severity === "error").length,
    warn: diagnostics.filter((d) => d.severity === "warn").length,
    info: diagnostics.filter((d) => d.severity === "info").length,
    fixable: diagnostics.filter((d) => d.fix?.kind === "safe").length,
  };
  const categories: Record<string, Diagnostic[]> = {};
  for (const diagnostic of diagnostics) {
    categories[diagnostic.category] ??= [];
    categories[diagnostic.category].push(diagnostic);
  }
  const categoryScores = Object.fromEntries(
    Object.entries(categories).map(([category, items]) => [category, score(items, weights)]),
  );
  return {
    score: score(diagnostics, weights),
    categoryScores,
    summary,
  };
}

/**
 * 100 × e^(−penalty / 100). The first Diagnostic of a Rule costs its severity's full weight and
 * repeats of that Rule cost log2(1 + n) times it, so the score counts kinds of problem more than
 * copies, keeps falling as findings grow, and never divides by project size.
 */
function score(diagnostics: Diagnostic[], weights: Weights) {
  const counts = new Map<string, { severity: DoctorSeverity; count: number }>();
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.ruleId}\0${diagnostic.severity}`;
    const group = counts.get(key);
    if (group) group.count++;
    else counts.set(key, { severity: diagnostic.severity, count: 1 });
  }
  let penalty = 0;
  for (const { severity, count } of counts.values())
    penalty += weights[severity] * Math.log2(1 + count);
  return Math.round(100 * Math.exp(-penalty / 100));
}
