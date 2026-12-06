import { defineRulePack } from "../../core/index.js";
import { vitestRules, vitestTestRules } from "./rules/index.js";

export {
  maxModuleMocks,
  noAssertionlessTest,
  noOwnModuleMock,
  noSelfFulfillingExpect,
  vitestRules,
} from "./rules/index.js";
export { diagnostics } from "./diagnostics.js";

export const vitestRulePack = defineRulePack({
  name: "vite-doctor/vitest",
  version: "0.0.0",
  activation: { packages: ["vitest"] },
  rules: vitestRules,
  presets: { recommended: [], strict: vitestTestRules.map((rule) => rule.meta.id) },
});
