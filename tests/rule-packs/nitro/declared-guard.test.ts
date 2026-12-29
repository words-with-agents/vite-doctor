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
      // requireAdminUser() may call requireAdmin(), so Doctor cannot prove it missing.
      ["NITRO0039", "server/api/admin/helper.get.ts", 2, "heuristic-medium"],
      // readBody() runs before requireAdmin().
      ["NITRO0039", "server/api/admin/invite.post.ts", 3, "proven"],
      // No requireAdmin() call at all. users.get.ts awaits it first, alias.get.ts through a
      // renamed import and member-call.get.ts as auth.requireAdmin(), and all stay quiet.
      ["NITRO0038", "server/api/admin/stats.get.ts", 1, "proven"],
      // Only middleware behind a path check calls requireBilling(): partial evidence.
      ["NITRO0039", "server/api/billing/invoices.get.ts", 1, "heuristic-medium"],
      // Middleware calls requireOps() behind a header check, not a path check: partial evidence.
      ["NITRO0039", "server/api/ops/jobs.get.ts", 1, "heuristic-medium"],
      // /api/legacy/** matches no route. /api/team/** is covered by unconditional middleware.
      ["NITRO0040", "doctor.config.json", 7, "proven"],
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

test("one middleware can answer differently for each route and guard", async () => {
  const handler = "export default defineEventHandler(() => 1);";
  const { diagnostics } = await runProjectFixture({
    framework: "nitro",
    dependencies: { nitropack: "2.12.0" },
    files: {
      "nitro.config.ts": "export default defineNitroConfig({ srcDir: 'server' })",
      "server/utils/user.ts": "export async function requireUser(event) { return event; }",
      "server/middleware/auth.ts": `import { requireUser } from "../utils/user";
export default defineEventHandler(async (event) => {
  await requireUser(event);
  if (event.path.startsWith("/api/admin")) await requireAdmin(event);
});`,
      "server/api/admin/a.get.ts": handler,
      "server/api/billing/b.get.ts": handler,
      "server/api/admin/c.get.ts": handler,
    },
    rules: [requireDeclaredGuard],
    config: {
      guards: [
        { routes: "/api/**", guard: "requireUser" },
        { routes: "/api/**", guard: "requireAdmin" },
      ],
    },
  });
  expect(diagnostics.map(({ code, file }) => [file.split("/").at(-1), code]).sort()).toEqual([
    ["a.get.ts", "NITRO0039"],
    ["b.get.ts", "NITRO0038"],
    ["c.get.ts", "NITRO0039"],
  ]);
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
  [undefined, undefined, []],
  [2, "/", []],
  [3, "/**", []],
  [2, "/**", ["NITRO0038"]],
  // Nitro 3 matches `/**` as a pattern, Nitro 2 as a literal prefix: without the version it may run.
  [undefined, "/**", ["NITRO0039"]],
  [3, "/api/other/**", ["NITRO0038"]],
  [undefined, null, ["NITRO0038"]],
  [2, "/api/admin", []],
  [3, "/api/admin/**", []],
  [2, "/api/billing", ["NITRO0038"]],
  [undefined, "/api/admin", ["NITRO0039"]],
] as const)(
  "checks module-registered handlers with Nitro %s and a middleware mount of %s",
  async (nitroMajorVersion, middlewareRoute, codes) => {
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
    ).toEqual(codes);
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

const AUTH_UTILS = `export async function requireAdmin(event) {
  if (!event.context.user?.admin) throw createError({ statusCode: 403 })
}
export async function requireAdminUser(event) {
  await requireAdmin(event)
  return event.context.user
}
export const auth = { requireAdmin }
`;

async function guardDiagnostics(files: Record<string, string>) {
  const result = await runProjectFixture({
    framework: "nitro",
    dependencies: { nitropack: "2.12.0" },
    files: {
      "nitro.config.ts": "export default defineNitroConfig({ srcDir: 'server' })",
      "server/utils/auth.ts": AUTH_UTILS,
      ...files,
    },
    rules: [requireDeclaredGuard],
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
  });
  return result.diagnostics.map(({ code, confidence, why }) => ({ code, confidence, why }));
}

test.each([
  [
    "member call",
    'import { auth } from "../../utils/auth"\nexport default defineEventHandler(async (event) => {\n  await auth.requireAdmin(event)\n  return useStorage("data").getItem("a")\n})',
  ],
  [
    "aliased import",
    'import { requireAdmin as guard } from "../../utils/auth"\nexport default defineEventHandler(async (event) => {\n  await guard(event)\n  return useStorage("data").getItem("a")\n})',
  ],
  [
    "aliased import in a request hook",
    'import { requireAdmin as guard } from "../../utils/auth"\nexport default defineEventHandler({ onRequest: [guard], handler: (event) => readBody(event) })',
  ],
])("credits the declared guard through a %s", async (_name, text) => {
  expect(await guardDiagnostics({ "server/api/admin/users.post.ts": text })).toEqual([]);
});

test.each([
  [
    "auto-imported helper",
    'export default defineEventHandler(async (event) => {\n  const user = await requireAdminUser(event)\n  return useStorage("data").getItem(user.id)\n})',
    "requireAdminUser()",
  ],
  [
    "imported helper object",
    'import { checks } from "../../utils/checks"\nexport default defineEventHandler(async (event) => {\n  await checks.admin(event)\n  return readBody(event)\n})',
    "checks.admin()",
  ],
  [
    "local helper",
    "async function check(event) { await requireAdmin(event) }\nexport default defineEventHandler(async (event) => {\n  await check(event)\n  return readBody(event)\n})",
    "check()",
  ],
  [
    "helper before a late guard",
    "export default defineEventHandler(async (event) => {\n  await loadUser(event)\n  const body = await readBody(event)\n  await requireAdmin(event)\n  return body\n})",
    "loadUser()",
  ],
  [
    "helper as a request hook",
    'import { checkAdmin } from "../../utils/checks"\nexport default defineEventHandler({ onRequest: [checkAdmin], handler: (event) => readBody(event) })',
    "checkAdmin()",
  ],
])("a guard that may run inside a project helper is partial: %s", async (_name, text, helper) => {
  const diagnostics = await guardDiagnostics({ "server/api/admin/users.post.ts": text });
  expect(diagnostics.map(({ code, confidence }) => [code, confidence])).toEqual([
    ["NITRO0039", "heuristic-medium"],
  ]);
  expect(diagnostics[0]!.why).toContain(`requireAdmin() may run inside ${helper}`);
});

test("framework calls and helpers after the first read leave the guard proven missing", async () => {
  const diagnostics = await guardDiagnostics({
    "server/api/admin/users.post.ts":
      "export default defineEventHandler(async (event) => {\n  const { id } = getQuery(event)\n  const body = await readBody(event)\n  await notifyTeam(id, body)\n  return JSON.stringify(body)\n})",
  });
  expect(diagnostics.map(({ code, confidence }) => [code, confidence])).toEqual([
    ["NITRO0038", "proven"],
  ]);
  expect(diagnostics[0]!.why).toContain(
    "nor a project function that could call it before the route reads",
  );
});

test.each([
  [
    "a header check",
    'if (getHeader(event, "authorization")?.startsWith("Bearer ")) await requireAdmin(event)',
    "NITRO0039",
  ],
  [
    "a path check or a header check",
    'if (event.path.startsWith("/api/billing") || getHeader(event, "x-admin")?.startsWith("1")) await requireAdmin(event)',
    "NITRO0039",
  ],
  [
    "a startsWith on a query value",
    'if (String(getQuery(event).next).startsWith("/api/billing")) await requireAdmin(event)',
    "NITRO0039",
  ],
  [
    "a path const that excludes the route",
    'const path = event.path\n  if (path.startsWith("/api/billing")) await requireAdmin(event)',
    "NITRO0038",
  ],
  [
    "a raw URL check that excludes the route",
    'if (event.node.req.url?.startsWith("/api/billing")) await requireAdmin(event)',
    "NITRO0038",
  ],
  [
    "a path check with a start position",
    'if (event.path.startsWith("/users", "/api/admin".length)) await requireAdmin(event)',
    "NITRO0039",
  ],
  [
    "a raw URL check that includes the query",
    'if (event.node.req.url?.startsWith("/api/admin/users?")) await requireAdmin(event)',
    "NITRO0039",
  ],
  [
    "a path check and a header check that exclude the route",
    'if (event.path.startsWith("/api/billing") && getHeader(event, "x-admin")) await requireAdmin(event)',
    "NITRO0038",
  ],
])("middleware behind %s", async (_name, body, code) => {
  const diagnostics = await guardDiagnostics({
    "server/middleware/admin.ts": `export default defineEventHandler(async (event) => {\n  ${body}\n})`,
    "server/api/admin/users.post.ts":
      "export default defineEventHandler(async (event) => readBody(event))",
  });
  expect(diagnostics.map(({ code }) => code)).toEqual([code]);
});

test.each([
  ['import { getRequestURL as requestURL } from "h3"', "requestURL", "NITRO0038", "proven"],
  [
    'import { getRequestURL as requestURL } from "#imports"',
    "requestURL",
    "NITRO0039",
    "heuristic-medium",
  ],
  ["// Nitro auto-import", "getRequestURL", "NITRO0039", "heuristic-medium"],
  [
    'const requestURL = () => ({ pathname: "/api/billing" })',
    "requestURL",
    "NITRO0039",
    "heuristic-medium",
  ],
])(
  "middleware path recognition respects the request URL binding: %s",
  async (binding, callee, code, confidence) => {
    const diagnostics = await guardDiagnostics({
      "server/utils/getRequestURL.ts":
        'export const getRequestURL = () => ({ pathname: "/api/billing" })',
      "server/middleware/admin.ts": `${binding}\nexport default defineEventHandler(async (event) => {
  const path = ${callee}(event).pathname
  if (path.startsWith("/api/billing")) await requireAdmin(event)
})`,
      "server/api/admin/users.post.ts":
        "export default defineEventHandler(async (event) => readBody(event))",
    });
    expect(diagnostics.map(({ code, confidence }) => [code, confidence])).toEqual([
      [code, confidence],
    ]);
  },
);

test("middleware that config registers stays partial until Doctor can read the registration", async () => {
  const diagnostics = await guardDiagnostics({
    "nitro.config.ts":
      "export default defineNitroConfig({ srcDir: 'server', handlers: [{ middleware: true, route: '/api/admin/**', handler: './admin-guard.ts' }] })",
    "server/admin-guard.ts":
      "export default defineEventHandler(async (event) => { await requireAdmin(event) })",
    "server/api/admin/users.post.ts":
      "export default defineEventHandler(async (event) => readBody(event))",
  });
  expect(diagnostics.map(({ code, confidence }) => [code, confidence])).toEqual([
    ["NITRO0039", "heuristic-medium"],
  ]);
  expect(diagnostics[0]!.why).toContain("handlers");
});

test.each([
  "export default defineEventHandler(async (event) => {\n  await auth?.requireAdmin(event)\n  return readBody(event)\n})",
  "export default defineEventHandler({ onRequest: [auth?.requireAdmin], handler: (event) => readBody(event) })",
])("a guard method behind an optional receiver is partial: %s", async (text) => {
  const diagnostics = await guardDiagnostics({
    "server/api/admin/users.post.ts": `import { auth } from "../../utils/auth"\n${text}`,
  });
  expect(diagnostics.map(({ code }) => code)).toEqual(["NITRO0039"]);
});

const GUARD_MIDDLEWARE =
  "export default defineEventHandler(async (event) => { await requireAdmin(event) })";

async function manifestRun(
  nitroMajorVersion: number,
  route: string,
  middleware: Array<{ route: string; method?: string; text: string }>,
) {
  const result = await runProjectFixture({
    framework: "nuxt",
    files: {
      "modules/runtime/admin.ts": "export default defineEventHandler(() => [])",
      ...Object.fromEntries(middleware.map(({ text }, index) => [`server/mw/${index}.ts`, text])),
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: "2100-01-01T00:00:00.000Z",
        nitroMajorVersion,
        resolvedServerHandlers: [
          { file: "modules/runtime/admin.ts", route, method: "post" },
          ...middleware.map(({ route, method }, index) => ({
            file: `server/mw/${index}.ts`,
            middleware: true,
            route,
            method,
          })),
        ],
      }),
    },
    rules: [requireDeclaredGuard],
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
  });
  return result.diagnostics.map(({ code }) => code);
}

test("Nitro 2 strips a trailing slash from a middleware mount", async () => {
  expect(
    await manifestRun(2, "/api/admin", [{ route: "/api/admin/", text: GUARD_MIDDLEWARE }]),
  ).toEqual([]);
});

test("Nitro 3 may dispatch a method-specific middleware instead of the one with the guard", async () => {
  expect(
    await manifestRun(3, "/api/admin/users", [
      { route: "/api/admin/**", text: GUARD_MIDDLEWARE },
      {
        route: "/api/admin/**",
        method: "post",
        text: "export default defineEventHandler(() => {})",
      },
    ]),
  ).toEqual(["NITRO0039"]);
});

test("path checks inside prefix-mounted middleware see the path after the mount", async () => {
  expect(
    await manifestRun(2, "/api/admin/users", [
      {
        route: "/api/admin",
        text: 'export default defineEventHandler(async (event) => { if (event.path.startsWith("/users")) await requireAdmin(event) })',
      },
    ]),
  ).toEqual(["NITRO0039"]);
});

test.each([
  [
    "a helper that calls it",
    "export async function authenticate(event) { await requireAdmin(event) }",
    "NITRO0039",
    "heuristic-medium",
  ],
  [
    "a helper that calls one that does",
    "export async function authenticate(event) { await inner(event) }\nasync function inner(event) { await requireAdmin(event) }",
    "NITRO0039",
    "heuristic-medium",
  ],
  [
    "a helper that never reaches it",
    "export async function authenticate(event) { return event.context.user }",
    "NITRO0038",
    "proven",
  ],
  [
    "a helper with a guard in a default parameter",
    "export function authenticate(event, user = requireAdmin(event)) { return user }",
    "NITRO0039",
    "heuristic-medium",
  ],
  [
    "a helper exposed through a re-export",
    "export { authenticate } from '../auth'",
    "NITRO0039",
    "heuristic-medium",
    "import { authenticate } from '../utils/session'; export default defineEventHandler(event => authenticate(event))",
  ],
  [
    "a server auto-import renamed by the middleware",
    "export function authenticate(event) { requireAdmin(event) }",
    "NITRO0039",
    "heuristic-medium",
    "import { authenticate as auth } from '#imports'; export default defineEventHandler(event => auth(event))",
  ],
  [
    "a renamed server auto-import that never reaches it",
    "export function authenticate(event) { return event.context.user }",
    "NITRO0038",
    "proven",
    "import { authenticate as auth } from '#imports'; export default defineEventHandler(event => auth(event))",
  ],
  [
    "a helper from an onRequest hook",
    "export function authenticate(event) { requireAdmin(event) }",
    "NITRO0039",
    "heuristic-medium",
    "export default defineEventHandler({ onRequest: [authenticate], handler: () => {} })",
  ],
])(
  "middleware that never names the guard but calls %s",
  async (_name, helper, code, confidence, middleware?) => {
    const result = await runProjectFixture({
      framework: "nitro",
      dependencies: { nitropack: "2.12.0" },
      files: {
        "nitro.config.ts": "export default defineNitroConfig({ srcDir: 'server' })",
        "server/utils/session.ts": helper,
        "server/auth.ts": "export function authenticate(event) { requireAdmin(event) }",
        "server/middleware/auth.ts":
          middleware ??
          "export default defineEventHandler(async (event) => { await authenticate(event) })",
        "server/api/admin/users.post.ts":
          "export default defineEventHandler(async (event) => readBody(event))",
      },
      rules: [requireDeclaredGuard],
      config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
    });
    expect(result.diagnostics.map((item) => [item.code, item.confidence])).toEqual([
      [code, confidence],
    ]);
  },
);

test.each([
  [
    "middleware handler",
    "export default defineEventHandler(({ user = requireAdmin() }) => user)",
    "NITRO0039",
    "heuristic-medium",
  ],
  [
    "onRequest callback",
    "export default defineEventHandler({ onRequest: (event = requireAdmin()) => event, handler: () => {} })",
    "NITRO0039",
    "heuristic-medium",
  ],
  [
    "uncalled function stored by a default parameter",
    "export default defineEventHandler((event, callback = () => requireAdmin(event)) => {})",
    "NITRO0038",
    "proven",
  ],
])("checks parameter evaluation in a %s", async (_name, middleware, code, confidence) => {
  const result = await runProjectFixture({
    framework: "nitro",
    dependencies: { nitropack: "2.12.0" },
    files: {
      "nitro.config.ts": "export default defineNitroConfig({ srcDir: 'server' })",
      "server/middleware/auth.ts": middleware,
      "server/api/admin/users.post.ts": "export default defineEventHandler(() => {})",
    },
    rules: [requireDeclaredGuard],
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
  });
  expect(result.diagnostics.map(({ code, confidence }) => [code, confidence])).toEqual([
    [code, confidence],
  ]);
});

test.each([
  [
    "a synchronous guard",
    "export function requireAdmin(event) { if (!event.context.user) throw createError({ statusCode: 401 }) }",
    [],
  ],
  [
    "an async guard",
    "export async function requireAdmin(event) { if (!event.context.user) throw createError({ statusCode: 401 }) }",
    ["NITRO0039"],
  ],
  [
    "a guard that returns a promise",
    "export function requireAdmin(event) { return check(event) }",
    ["NITRO0039"],
  ],
  [
    "an explicitly imported async guard with a synchronous auto-import of the same name",
    "export function requireAdmin(event) {}",
    ["NITRO0039"],
    "import { requireAdmin } from '../../utils/explicit';",
  ],
  [
    "an async auto-import with a nested synchronous function of the same name",
    "export async function requireAdmin(event) {} function other() { function requireAdmin() {} }",
    ["NITRO0039"],
  ],
])("an unawaited call to %s", async (_name, definition, codes, imports = "") => {
  const result = await runProjectFixture({
    framework: "nuxt",
    dependencies: { nuxt: "4.0.0" },
    files: {
      ".nuxt/doctor.manifest.json": JSON.stringify({
        generatedAt: new Date(Date.now() + 10_000).toISOString(),
        nuxtVersion: "4.5.2",
        appDir: "app",
        components: [],
        layers: [],
        nitroAutoImportEnabled: true,
        nitroAutoImports: [{ name: "requireAdmin", from: "server/utils/auth.ts" }],
        resolvedServerHandlers: [
          { file: "server/api/admin/users.post.ts", route: "/api/admin/users", method: "post" },
        ],
      }),
      "server/utils/auth.ts": definition,
      "server/utils/explicit.ts": "export async function requireAdmin(event) {}",
      "server/api/admin/users.post.ts": `${imports}
        export default defineEventHandler(async (event) => { requireAdmin(event); return readBody(event) })`,
    },
    rules: [requireDeclaredGuard],
    config: { guards: [{ routes: "/api/admin/**", guard: "requireAdmin" }] },
  });
  expect(result.diagnostics.map(({ code }) => code)).toEqual(codes);
});
