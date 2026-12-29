import { createRule } from "../../../core/index.js";
import { findModuleMocks } from "../module-mocks.js";
import { ownModuleOf } from "../module-owner.js";
import { report } from "./shared.js";

const ruleId = "vitest/mocks/no-own-module-mock";

export const noOwnModuleMock = createRule({
  meta: {
    id: ruleId,
    title: "Test the project's own modules, not mocks of them",
    description:
      "Reports `vi.mock`, `vi.doMock`, `vitest.mock`, and `mockNuxtImport` calls that replace a file of this project or a module of one of its workspace packages. Opt-in: no Preset turns it on.",
    why: "A mock of the project's own module keeps the test passing after the real module changes. The test then checks the mock's contract, and the caller and the module can disagree in production without a failing test. Mocks of external packages, Node built-ins and the network are not reported, because the project does not own them. Doctor reports a mock only when it can place the specifier: a relative or absolute path to a project file, a workspace package name, or a Nuxt alias or auto-import when a Nuxt manifest is available. It does not report mocks through tsconfig `paths`, Vite aliases such as `@/`, package `imports`, or virtual modules, and it skips `vi.mock(path, { spy: true })`, which keeps the real implementation.",
    recommendedReplacement:
      "Run the real module, pass a fake as an argument, or move the dependency behind a parameter the test can supply. When a mock is unavoidable, keep it to the boundary the project does not own.",
    examples: [
      {
        title: "Pass the dependency as an argument",
        language: "ts",
        filename: "tests/checkout.test.ts",
        files: {
          "package.json": '{ "type": "module", "devDependencies": { "vitest": "^3.0.0" } }',
          "src/prices.ts": "export const priceOf = (sku: string) => (sku === 'a' ? 10 : 0)\n",
        },
        invalid:
          "import { expect, vi } from 'vitest'\n\nvi.mock('../src/prices', () => ({ priceOf: () => 10 }))\nexpect(total({ items: [{ sku: 'a', quantity: 1 }] })).toBe(10)",
        valid:
          "import { expect } from 'vitest'\n\nexpect(total({ items: [{ sku: 'a', quantity: 1 }] }, () => 10)).toBe(10)",
      },
    ],
    category: "mocks",
    severity: "warn",
    confidence: "proven",
    fixable: false,
    includeTestFiles: true,
    requires: { script: true },
    docsUrl: "https://vitest.dev/api/vi.html#vi-mock",
    prefilter: { names: ["mock", "doMock", "mockNuxtImport"] },
  },
  create(ctx) {
    return {
      Program(program) {
        for (const mock of findModuleMocks(ctx, program)) {
          const owner = ownModuleOf(ctx, mock);
          if (!owner) continue;
          report(
            ctx,
            mock.call,
            ruleId,
            `${mock.kind}(${JSON.stringify(mock.target)}) replaces a module this project owns: ${owner.evidence}.`,
            "Use the real module, or pass the dependency as an argument and give the test a fake. Keep mocks for modules outside the project.",
          );
        }
      },
    };
  },
});
