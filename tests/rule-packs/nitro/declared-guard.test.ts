import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import type { Nuxt } from "nuxt/schema";
import { runProjectFixture } from "../../../src/core/testkit.ts";
import { noGuardAfterValidation } from "../../../src/rule-packs/h3/rules/no-guard-after-validation.ts";
import { requireDeclaredGuard } from "../../../src/rule-packs/nitro/index.ts";
import type { NitroInstanceView } from "../../../src/rule-packs/nuxt/module/evidence.ts";
import { setupNuxtDoctor } from "../../../src/rule-packs/nuxt/module/hooks.ts";
import { noRouteMiddlewareApiSecurity } from "../../../src/rule-packs/nuxt/rules/nuxt/no-route-middleware-api-security.ts";

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));
const app = fileURLToPath(new URL("../../fixtures/apps/declared-guard", import.meta.url));

test.each([
  [false, { version: "2.14.0" }, 2],
  [true, { majorVersion: 3 }, 3],
] as const)(
  "captures Nitro runtime evidence and marks configured routes incomplete: %s",
  async (configured, meta, majorVersion) => {
    const root = await mkdtemp(join(tmpdir(), "doctor-nitro-routes-"));
    try {
      let nitroInit: ((nitro: NitroInstanceView) => Promise<void>) | undefined;
      await setupNuxtDoctor({}, {
        options: { rootDir: root },
        hook(name: string, handler: typeof nitroInit) {
          if (name === "nitro:init") nitroInit = handler;
        },
      } as Nuxt);
      if (!nitroInit) throw new Error("Doctor did not register nitro:init");
      await nitroInit({
        meta,
        options: { handlers: [], routes: configured ? { "/api/admin/report": "./report" } : {} },
        scannedHandlers: [],
        hooks: { hook() {} },
      });
      const manifest = JSON.parse(await readFile(join(root, ".nuxt/doctor.manifest.json"), "utf8"));
      expect(manifest.nitroMajorVersion).toBe(majorVersion);
      expect(manifest.nitroRegistrationResolutionIncomplete).toBe(configured || undefined);
      const result = await runProjectFixture({
        framework: "nuxt",
        files: {
          ".nuxt/doctor.manifest.json": JSON.stringify({
            generatedAt: "2100-01-01T00:00:00.000Z",
            resolvedServerHandlers: manifest.resolvedServerHandlers,
            nitroRegistrationResolutionIncomplete: manifest.nitroRegistrationResolutionIncomplete,
          }),
        },
        rules: [requireDeclaredGuard],
        config: { guards: [{ routes: "/api/admin/report", guard: "requireAdmin" }] },
      });
      expect(result.diagnostics.map(({ code }) => code)).toEqual(configured ? [] : ["NITRO0040"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(!existsSync(cli))(
  "proves the declared guard on every matching route of the fixture app",
  () => {
    const run = spawnSync(process.execPath, [cli, app, "--format", "json", "--no-cache"], {
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0" },
    });
    if (run.error) throw run.error;
    expect(run.stdout, run.stderr).not.toBe("");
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

test("a declaration alone does not silence NUXT0037, even without the Nitro rule", async () => {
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
  expect(await run([{ routes: "/api/admin/**", guard: "requireAdmin" }])).toEqual(["NUXT0037"]);
});

test.each([
  [undefined, undefined, true],
  [2, "/", true],
  [3, "/**", true],
  [2, "/**", false],
  [undefined, "/**", false],
  [3, "/api/other/**", false],
  [undefined, null, false],
] as const)(
  "checks module-registered handlers with Nitro %s and a middleware mount of %s",
  async (nitroMajorVersion, middlewareRoute, middlewareCovers) => {
    const result = await runProjectFixture({
      framework: "nuxt",
      files: {
        "app/middleware/auth.ts":
          "export default defineNuxtRouteMiddleware(() => navigateTo('/login'))",
        "modules/runtime/admin.ts": "export default defineEventHandler(() => [])",
        "server/middleware/admin.ts":
          "export default defineEventHandler(async event => { await requireAdmin(event) })",
        ".nuxt/doctor.manifest.json": JSON.stringify({
          generatedAt: "2100-01-01T00:00:00.000Z",
          nitroMajorVersion,
          resolvedServerHandlers: [
            { file: "modules/runtime/admin.ts", route: "/api/admin/users", method: "post" },
            ...(middlewareRoute !== null
              ? [{ file: "server/middleware/admin.ts", middleware: true, route: middlewareRoute }]
              : []),
          ],
        }),
      },
      rules: [requireDeclaredGuard, noRouteMiddlewareApiSecurity],
      config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin", methods: ["POST"] }] },
    });
    expect(
      result.diagnostics.filter(({ code }) => code.startsWith("NITRO")).map(({ code }) => code),
    ).toEqual(middlewareCovers ? [] : ["NITRO0038"]);
    if (middlewareRoute === null || middlewareRoute === "/api/other/**")
      expect(result.diagnostics.some(({ code }) => code === "NUXT0037")).toBe(true);
  },
);

test("custom ignores prevent filesystem middleware from proving guard coverage", async () => {
  expect(
    await nitroRun({
      "nitro.config.ts":
        "export default defineNitroConfig({ srcDir: 'server', ignore: ['middleware/admin.ts'] })",
      "server/middleware/admin.ts":
        "export default defineEventHandler(async (event) => { await requireAdmin(event) })",
      "server/api/admin/users.post.ts": "export default defineEventHandler(() => [])",
    }),
  ).toEqual(["NITRO0039"]);
});

test("Nitro 3 middleware rejected by the filename scanner cannot prove coverage", async () => {
  const result = await runProjectFixture({
    framework: "nitro",
    dependencies: { nitro: "3.0.0" },
    files: {
      "nitro.config.ts": "export default defineNitroConfig({ serverDir: true })",
      "server/middleware/admin.post.ts":
        "export default defineHandler(async event => { await requireAdmin(event) })",
      "server/api/admin/users.post.ts": "export default defineHandler(() => [])",
    },
    rules: [requireDeclaredGuard],
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(["NITRO0038"]);
});

test.each([
  [
    "discarded promise",
    "export default defineEventHandler(event => { requireAdmin(event); return readBody(event) })",
    ["NITRO0039"],
  ],
  [
    "optional call",
    "export default defineEventHandler(async event => { await requireAdmin?.(event); return readBody(event) })",
    ["NITRO0039"],
  ],
  [
    "reference in a hook",
    "export default defineEventHandler({ onRequest: [() => { requireAdmin }], handler: event => readBody(event) })",
    ["NITRO0038"],
  ],
  [
    "unrelated hook",
    "const other = { onRequest: [requireAdmin] }; export default defineEventHandler(event => readBody(event))",
    ["NITRO0038"],
  ],
  [
    "direct hook",
    "export default defineEventHandler({ onRequest: [requireAdmin], handler: event => readBody(event) })",
    [],
  ],
  [
    "returned hook guard",
    "const handle = defineEventHandler({ onRequest: event => requireAdmin(event), handler: event => readBody(event) }); export { handle as default }",
    [],
  ],
  [
    "deferred read",
    "export default defineEventHandler(async event => { const load = () => readBody(event); await requireAdmin(event); return load() })",
    [],
  ],
  [
    "conditional read",
    "export default defineEventHandler(async event => { if (getQuery(event).load) await readBody(event); await requireAdmin(event) })",
    ["NITRO0039"],
  ],
  [
    "read in guard arguments",
    "export default defineEventHandler(async event => { await requireAdmin(event, await readBody(event)) })",
    ["NITRO0039"],
  ],
])("checks execution order: %s", async (_name, text, codes) => {
  expect(await nitroRun({ "server/api/admin/users.post.ts": text })).toEqual(codes);
});

test.each([
  ["[event => readBody(event), requireAdmin]", "proven"],
  ["[event => readBody(event), event => requireAdmin(event)]", "proven"],
  ["[async event => { if (event.path) await readBody(event) }, requireAdmin]", "heuristic-medium"],
  ["[readBody, requireAdmin]", "proven"],
  ["[readBody]", "proven"],
  ["[requireAdmin, event => readBody(event)]", undefined],
  ["[event => { const load = () => readBody(event) }, requireAdmin]", undefined],
  ["undefined", undefined],
  ["void 0", undefined],
  ["void load()", "heuristic-medium"],
])("keeps read evidence across request hooks: %s", async (hooks, confidence) => {
  const result = await runProjectFixture({
    framework: "nitro",
    dependencies: { nitropack: "2.12.0" },
    files: {
      "nitro.config.ts": "export default defineNitroConfig({ srcDir: 'server' })",
      "server/api/admin/users.post.ts": `export default defineEventHandler({ onRequest: ${hooks}, handler: event => requireAdmin(event) })`,
    },
    rules: [requireDeclaredGuard],
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
  });
  expect(result.diagnostics.map(({ code, confidence }) => [code, confidence])).toEqual(
    confidence ? [["NITRO0039", confidence]] : [],
  );
});
