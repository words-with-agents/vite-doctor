import { expect, test } from "vite-plus/test";
import { runRuleFixture } from "../../../src/core/testkit.ts";
import { noUseRouteInMiddleware } from "../../../src/rule-packs/nuxt/rules/nuxt/no-use-route-in-middleware.ts";

test.each([
  ["", "useRoute()", 1],
  ["import { useRoute as current } from '#app'", "current()", 1],
  ["import * as app from 'nuxt/app'", "app.useRoute()", 1],
  ["import { useRoute } from 'vue-router'", "useRoute()", 1],
  ["import { useRoute } from './metrics'", "useRoute()", 0],
  ["function useRoute() {}", "useRoute()", 0],
  ["import { useRoute } from '#app'", "((useRoute) => useRoute())(log)", 0],
] as const)("checks the route composable binding (%s %s)", async (imports, call, count) => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noUseRouteInMiddleware,
    files: {
      "app/middleware/auth.ts": `${imports}\nexport default defineNuxtRouteMiddleware(() => { ${call} })`,
    },
  });
  expect(result.diagnostics).toHaveLength(count);
});

test("uses the runtime auto-import even when the file never spells useRoute", async () => {
  const runtimeAutoImports = [
    { name: "useRoute", as: "current", from: "#app/composables/router" },
    { name: "useRoute", from: "./app/utils/metrics" },
  ];
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noUseRouteInMiddleware,
    files: {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date().toISOString(),
        autoImportEnabled: true,
        autoImports: runtimeAutoImports,
        runtimeAutoImports,
      }),
      "app/middleware/auth.ts": "export default defineNuxtRouteMiddleware(() => current())",
      "app/middleware/log.ts": "export default defineNuxtRouteMiddleware(() => useRoute())",
    },
  });
  expect(result.diagnostics.map((item) => item.file)).toEqual([expect.stringMatching(/auth\.ts$/)]);
});

test("does not suggest route arguments in Nitro middleware", async () => {
  const result = await runRuleFixture({
    framework: "nuxt",
    rule: noUseRouteInMiddleware,
    files: {
      "server/middleware/log.ts": "export default defineEventHandler(event => useRoute(event))",
    },
  });
  expect(result.diagnostics).toHaveLength(0);
});
