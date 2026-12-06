import { defineRulePack } from "../../core/index.js";
import { vitestRules } from "./rules/index.js";

export { maxModuleMocks, noOwnModuleMock, vitestRules } from "./rules/index.js";
export { diagnostics } from "./diagnostics.js";

export const vitestRulePack = defineRulePack({
  name: "vite-doctor/vitest",
  version: "0.0.0",
  activation: { packages: ["vitest"] },
  rules: vitestRules,
  presets: { recommended: [], strict: [] },
});
