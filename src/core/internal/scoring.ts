import type { DoctorConfig } from "../config.js";
import type { Diagnostic } from "../primitives.js";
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
 * 100 × e^(−penalty / 100). Give each Rule's highest weights the largest logarithmic increments
 * so a lighter Diagnostic never costs more just because it has a different severity.
 */
function score(diagnostics: Diagnostic[], weights: Weights) {
  const countsByRule = new Map<string, Map<number, number>>();
  for (const diagnostic of diagnostics) {
    let counts = countsByRule.get(diagnostic.ruleId);
    if (!counts) {
      counts = new Map();
      countsByRule.set(diagnostic.ruleId, counts);
    }
    const weight = Math.max(0, weights[diagnostic.severity]);
    counts.set(weight, (counts.get(weight) ?? 0) + 1);
  }
  let penalty = 0;
  for (const counts of countsByRule.values()) {
    let repeats = 0;
    for (const [weight, count] of [...counts].sort(([left], [right]) => right - left)) {
      penalty += weight * (Math.log2(1 + repeats + count) - Math.log2(1 + repeats));
      repeats += count;
    }
  }
  return Math.round(100 * Math.exp(-penalty / 100));
}
