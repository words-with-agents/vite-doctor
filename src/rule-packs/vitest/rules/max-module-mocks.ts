import { createRule } from "../../../core/index.js";
import { invalidRuleOptions } from "../../../core/internal-diagnostic-handles.js";
import { findModuleMocks } from "../module-mocks.js";
import { report } from "./shared.js";

const ruleId = "vitest/mocks/max-module-mocks";
const defaultMax = 10;

export const maxModuleMocks = createRule({
  meta: {
    id: ruleId,
    title: "Cap the module mocks in one test file",
    description:
      "Reports a test file with more than `max` (default 10) `vi.mock` or `vitest.mock` calls, whatever module they replace. `vi.doMock` and `mockNuxtImport` calls are not counted. Opt-in: no Preset turns it on.",
    why: "Every module mock is a place where the test no longer runs the code that ships. A file that mocks many modules is usually testing wiring against a model of its neighbors. The count includes mocks of external packages, so a file cannot stay under the ceiling by mocking Node built-ins.",
    recommendedReplacement:
      "Split the file along the seams its mocks cut, or replace mocks with fakes passed as arguments. Lower `max` as the count falls, so it cannot grow again.",
    examples: [
      {
        title: "Pass fakes instead of mocking each module (with max set to 2)",
        language: "ts",
        filename: "tests/checkout.test.ts",
        files: {
          "package.json": '{ "type": "module", "devDependencies": { "vitest": "^3.0.0" } }',
        },
        options: { max: 2 },
        invalid:
          "import { expect, test, vi } from 'vitest'\n\nvi.mock('./auth')\nvi.mock('./billing')\nvi.mock('./email')\n\ntest('checkout sends a receipt', async () => {\n  await checkout(order)\n  expect(sendEmail).toHaveBeenCalled()\n})",
        valid:
          "import { expect, test } from 'vitest'\n\ntest('checkout sends a receipt', async () => {\n  const sent: Receipt[] = []\n  await checkout(order, {\n    auth: { currentUser: () => user },\n    billing: { charge: async () => ({ ok: true }) },\n    email: { send: async (receipt) => { sent.push(receipt) } },\n  })\n  expect(sent).toHaveLength(1)\n})",
      },
    ],
    category: "mocks",
    severity: "warn",
    confidence: "proven",
    fixable: false,
    includeTestFiles: true,
    requires: { script: true },
    docsUrl: "https://vitest.dev/api/vi.html#vi-mock",
    prefilter: { names: ["mock"] },
  },
  validateOptions: readMax,
  create(ctx) {
    const max = readMax(ctx.options);
    return {
      Program(program) {
        const mocks = findModuleMocks(ctx, program).filter(
          (mock) => mock.kind !== "mockNuxtImport" && mock.kind !== "vi.doMock",
        );
        if (mocks.length <= max) return;
        report(
          ctx,
          mocks[max].call,
          ruleId,
          `This test file has ${mocks.length} module mocks (\`vi.mock\` and \`vitest.mock\`), and the ceiling is ${max}. This is the first call over it.`,
          "Remove mocks until the count is at most the ceiling: run the real module, or pass a fake as an argument.",
        );
      },
    };
  },
});

function readMax(options: unknown): number {
  if (options === undefined) return defaultMax;
  const invalid = invalidRuleOptions(ruleId);
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw invalid("options must be an object with `max`");
  // Boundary: `options` is narrowed to `object`; the checks below validate each field.
  const { max = defaultMax, ...unknown } = options as Record<string, unknown>;
  const extra = Object.keys(unknown);
  if (extra.length) throw invalid(`unknown option ${extra.map((key) => `\`${key}\``).join(", ")}`);
  if (typeof max !== "number" || !Number.isInteger(max) || max < 0)
    throw invalid("`max` must be a non-negative integer");
  return max;
}
