import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noGuardAfterValidation } from "../../../src/rule-packs/h3/rules/no-guard-after-validation.ts";
import { requireDeclaredGuard } from "../../../src/rule-packs/nitro/index.ts";
import { noRouteMiddlewareApiSecurity } from "../../../src/rule-packs/nuxt/rules/nuxt/no-route-middleware-api-security.ts";

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const app = fileURLToPath(new URL("../../fixtures/apps/declared-guard", import.meta.url));

test.skipIf(!existsSync(cli))(
  "proves the declared guard on every matching route of the fixture app",
  () => {
    const run = spawnSync(process.execPath, [cli, app, "--format", "json", "--no-cache"], {
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0" },
    });
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{
        code: string;
        confidence?: string;
        location?: { path?: string; line?: number };
      }>;
    };
    const guards = report.diagnostics
      .filter(({ code }) => /^NITRO00(?:38|39|40)$/.test(code))
      .map(({ code, confidence, location }) => [code, location?.path, location?.line, confidence]);
    expect(guards).toEqual([
      // readBody() runs before requireAdmin().
      ["NITRO0039", "server/api/admin/invite.post.ts", 3, "proven"],
      // No requireAdmin() call at all. users.get.ts awaits it first and stays quiet.
      ["NITRO0038", "server/api/admin/stats.get.ts", 1, "proven"],
      // Only middleware behind a path check calls requireBilling(): partial evidence.
      ["NITRO0039", "server/api/billing/invoices.get.ts", 1, "heuristic-medium"],
      // /api/legacy/** matches no route. /api/team/** is covered by unconditional middleware.
      ["NITRO0040", "doctor.config.json", 6, "proven"],
    ]);
  },
  60_000,
);

async function nitroRun(files: Record<string, string>, rules = [requireDeclaredGuard]) {
  const result = await runProjectFixture({
    framework: "nitro",
    dependencies: { nitropack: "2.12.0" },
    files: {
      "nitro.config.ts": "export default defineNitroConfig({ srcDir: 'server' })",
      ...files,
    },
    rules,
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin", methods: ["POST"] }] },
  });
  return result.diagnostics.map(({ code }) => code);
}

test("a declaration covers only the methods it lists", async () => {
  expect(
    await nitroRun({
      "server/api/admin/users.get.ts": "export default defineEventHandler(() => [])",
      "server/api/admin/users.post.ts":
        "export default defineEventHandler(async (event) => useStorage('data').setItem('u', await readBody(event)))",
    }),
  ).toEqual(["NITRO0038"]);
});

test("a guard that runs only on one branch of the handler is partial", async () => {
  expect(
    await nitroRun({
      "server/api/admin/users.post.ts": `export default defineEventHandler(async (event) => {
  if (getQuery(event).strict) await requireAdmin(event)
  return readBody(event)
})`,
    }),
  ).toEqual(["NITRO0039"]);
});

test("middleware whose path check excludes the route does not cover it", async () => {
  expect(
    await nitroRun({
      "server/middleware/admin.ts": `export default defineEventHandler(async (event) => {
  if (event.path.startsWith('/api/billing')) await requireAdmin(event)
})`,
      "server/api/admin/users.post.ts":
        "export default defineEventHandler(async (event) => readBody(event))",
    }),
  ).toEqual(["NITRO0038"]);
});

test("rejects a guard declaration without a route glob", async () => {
  await expect(
    runProjectFixture({
      framework: "nitro",
      files: {},
      rules: [requireDeclaredGuard],
      // @ts-expect-error -- the declaration is invalid on purpose.
      config: { guards: [{ guard: "requireAdmin" }] },
    }),
  ).rejects.toThrow(/guards\[0\]/);
});

test("the h3 guard rule recognizes a declared guard", async () => {
  const result = await runProjectFixture({
    framework: "vite",
    dependencies: { h3: "2.0.8" },
    files: {
      "src/server.ts":
        'import { defineValidatedHandler } from "h3"; export default defineValidatedHandler({ validate: { query: Query }, handler: async (event) => { await requireAdmin(event); return {} } })',
    },
    rules: [noGuardAfterValidation],
    config: { guards: [{ routes: "/api/**", guard: "requireAdmin" }] },
    run: { runtimeTarget: { h3: "2.0.8" } },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(["H30021"]);
});

test("NUXT0037 leaves routes with a declared guard to the Nitro rule", async () => {
  const files = {
    "app/middleware/auth.ts":
      "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
    "server/api/admin/users.get.ts": "export default defineEventHandler(() => [])",
  };
  const run = (guards?: Array<{ routes: string; guard: string }>) =>
    runProjectFixture({
      framework: "nuxt",
      files,
      rules: [noRouteMiddlewareApiSecurity],
      config: guards ? { guards } : undefined,
    }).then((result) => result.diagnostics.map(({ code }) => code));
  expect(await run()).toEqual(["NUXT0037"]);
  expect(await run([{ routes: "/api/admin/**", guard: "requireAdmin" }])).toEqual([]);
});
