import { createRule, type DoctorRule, type RuleContext } from "../../../core/index.js";
import type { DesignSystemRuleOptions } from "./shared.js";

export function createDesignSystemRule(options: DesignSystemRuleOptions): DoctorRule {
  return createRule({
    meta: {
      id: options.id,
      title: options.title,
      description: options.description,
      category: "ui",
      severity: options.severity ?? "warn",
      confidence: options.confidence,
      fixable: "suggestion",
      docsUrl: options.docsUrl,
      examples: options.examples,
      sourceKinds: ["app", "layer"],
      execution: "file",
      cost: "medium",
      cacheScope: "none",
      requires: { crossFile: true },
      determinism: "env-dependent",
    },
    async create(ctx: RuleContext) {
      const { runDesignSystemRule } = await import("./shared.js");
      return runDesignSystemRule(ctx, options);
    },
  });
}
