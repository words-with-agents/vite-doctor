import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "pathe";
import ts from "typescript";
import { createUnimport } from "unimport";
import { transformWithOxc } from "vite";
import { expect, test } from "vite-plus/test";
import { captureNitroAutoImportScan } from "../../../src/core/internal/nitro-auto-import-scan.js";
import { runViteDoctor } from "../../../src/doctor.js";
import { withPackage } from "./fixture.js";

const RULE = "package/chokepoints";
const db = { protects: "fake-db", through: "server/utils/db.ts" };
const wrapper = 'import { connect } from "fake-db";\nexport const db = connect();\n';

async function check(
  options: unknown,
  files: Record<string, string>,
  framework: "vite" | "nuxt" = "vite",
  manifest?: (root: string) => Promise<string> | string,
  selection?: { include?: string[]; exclude?: string[] },
) {
  return withPackage({ dependencies: { "fake-db": "1.0.0" } }, files, async (root) => {
    if (manifest) {
      mkdirSync(join(root, ".nuxt"), { recursive: true });
      writeFileSync(join(root, ".nuxt/doctor.manifest.json"), await manifest(root));
    }
    const result = await runViteDoctor({
      root,
      framework,
      cache: false,
      config: {
        ...selection,
        rules: { [RULE]: options === undefined ? "error" : ["error", options] },
      },
    });
    return result.diagnostics
      .filter((diagnostic) => diagnostic.ruleId === RULE)
      .map((diagnostic) => ({
        code: diagnostic.code,
        file: relative(root, diagnostic.file),
        line: diagnostic.range?.line,
        confidence: diagnostic.confidence,
        message: diagnostic.message,
      }));
  });
}

test("stays silent until chokepoints are configured", async () => {
  expect(
    await check(undefined, {
      "server/utils/db.ts": wrapper,
      "server/api/users.ts": 'import { connect } from "fake-db";\nexport default connect;\n',
    }),
  ).toEqual([]);
});

test("reports static, subpath, dynamic and re-export bypasses as proven, and spares the chokepoint and type imports", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "server/utils/db.ts": wrapper,
      "server/api/users.ts": 'import { connect } from "fake-db";\nexport default connect;\n',
      "server/api/pg.ts": 'import { pg } from "fake-db/pg";\nexport default pg;\n',
      "server/api/lazy.ts": 'export default () => import("fake-db");\n',
      "server/api/types.ts": 'import type { Client } from "fake-db";\nexport type C = Client;\n',
      "server/utils/raw.ts": 'export { connect } from "fake-db";\n',
      "server/api/ok.ts": 'import { db } from "../utils/db";\nexport default db;\n',
    },
  );
  expect(
    diagnostics.map(({ file, line, code, confidence }) => [file, line, code, confidence]),
  ).toEqual(
    expect.arrayContaining([
      ["server/api/users.ts", 1, "PKG0014", "proven"],
      ["server/api/pg.ts", 1, "PKG0014", "proven"],
      ["server/api/lazy.ts", 1, "PKG0014", "proven"],
      ["server/utils/raw.ts", 1, "PKG0014", "proven"],
    ]),
  );
  expect(diagnostics).toHaveLength(4);
  expect(diagnostics.find((item) => item.file === "server/api/users.ts")?.message).toBe(
    `server/api/users.ts imports 'fake-db', but the ${RULE} config lets only server/utils/db.ts import "fake-db". Code that skips the chokepoint skips whatever it adds around "fake-db".`,
  );
});

test("follows a module that re-exports the protected package to the files that import it", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "server/utils/db.ts": wrapper,
      "server/utils/raw.ts": 'import { connect } from "fake-db";\nexport { connect };\n',
      "server/api/users.ts": 'import { connect } from "../utils/raw";\nexport default connect;\n',
    },
  );
  expect(diagnostics.map(({ file, confidence }) => [file, confidence])).toEqual([
    ["server/utils/raw.ts", "proven"],
    ["server/api/users.ts", "proven"],
  ]);
  expect(diagnostics[1]!.message).toContain(
    "imports 'connect', which server/utils/raw.ts re-exports from 'fake-db'",
  );
});

test("protects a project module by path, including Vue SFC script imports", async () => {
  const diagnostics = await check(
    { chokepoints: [{ protects: "src/db/client.ts", through: "src/db/index.ts" }] },
    {
      "src/db/client.ts": "export const client = {};\n",
      "src/db/index.ts": 'import { client } from "./client";\nexport const query = () => client;\n',
      "src/ui/List.vue":
        '<script setup lang="ts">\nimport { client } from "../db/client";\n</script>\n<template>{{ client }}</template>\n',
      "src/ok.ts": 'import { query } from "./db/index";\nexport default query;\n',
    },
  );
  expect(diagnostics.map(({ file, line, confidence }) => [file, line, confidence])).toEqual([
    ["src/ui/List.vue", 2, "proven"],
  ]);
});

test.each(["src/[!a].ts", "src/../src/b.ts"])(
  "enforces the expanded through files for %s",
  async (through) => {
    const diagnostics = await check(
      { chokepoints: [{ protects: "fake-db", through }] },
      { "src/a.ts": 'import "fake-db";', "src/b.ts": 'import "fake-db";' },
    );
    expect(diagnostics.map(({ code, file }) => [code, file])).toEqual([["PKG0014", "src/a.ts"]]);
    expect(diagnostics[0]?.message).toContain("lets only src/b.ts");
  },
);

test("uses only runtime bindings to check access and follow re-exports", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "server/utils/db.ts": wrapper,
      "src/types.ts":
        'import { type Client } from "fake-db";\nexport { type Config } from "fake-db";\n',
      "src/mixed.ts": 'export { type Client, connect } from "fake-db";',
      "src/local.ts":
        'import { type Client, connect } from "fake-db";\nexport { Client, connect };',
      "src/type-consumer.ts": 'import { type Client } from "./mixed";',
      "src/side-effect.ts": 'import "fake-db";',
    },
  );
  expect(diagnostics.map(({ code, file }) => [code, file])).toEqual([
    ["PKG0014", "src/local.ts"],
    ["PKG0014", "src/mixed.ts"],
    ["PKG0014", "src/side-effect.ts"],
  ]);
});

test("type-only references do not make a declaration useful", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "server/utils/db.ts": 'import type { Client } from "fake-db";',
      "src/types.ts": 'export type { Config } from "fake-db";',
    },
  );
  expect(diagnostics.map(({ code }) => code)).toEqual(["PKG0015"]);
});

test.each(["import", "export"])(
  "does not infer runtime access from an inline type %s",
  async (kind) => {
    const source = `${kind} { type Client } from "fake-db";`;
    const oxc = await transformWithOxc(source, "src/inline.ts", {
      tsconfig: { compilerOptions: { verbatimModuleSyntax: true } },
    });
    if (kind === "import") expect(oxc.code).toContain('import "fake-db"');
    else expect(oxc.code).not.toContain("fake-db");
    const tsc = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
    });
    expect(tsc.outputText).toContain(`${kind} {} from "fake-db"`);

    const diagnostics = await check(
      { chokepoints: [db] },
      {
        "tsconfig.json": '{"compilerOptions":{"verbatimModuleSyntax":true}}',
        "server/utils/db.ts": "export {};",
        "src/inline.ts": source,
      },
    );
    expect(diagnostics).toEqual([]);

    const explicit = await check(
      { chokepoints: [db] },
      { "server/utils/db.ts": "export {};", "src/empty.ts": tsc.outputText },
    );
    expect(explicit.map(({ code, file, confidence }) => [code, file, confidence])).toEqual([
      ["PKG0014", "src/empty.ts", "proven"],
    ]);
  },
);

test("reports the same Vue re-export bypass on cold and warm runs", async () => {
  await withPackage(
    { dependencies: { "fake-db": "1.0.0" } },
    {
      "server/utils/db.ts": wrapper,
      "src/raw.ts": 'export { connect } from "fake-db";',
      "src/page.vue":
        '<script setup lang="ts">\nimport { connect as open } from "./raw";\n</script>',
      "src/types.vue": '<script setup lang="ts">\nimport { type connect } from "./raw";\n</script>',
    },
    async (root) => {
      const scan = async () => {
        const result = await runViteDoctor({
          root,
          framework: "vite",
          rules: RULE,
          cache: true,
          config: { rules: { [RULE]: ["error", { chokepoints: [db] }] } },
        });
        return result.diagnostics.map(({ code, file, range }) => [
          code,
          relative(root, file),
          range?.line,
        ]);
      };
      const expected = [
        ["PKG0014", "src/raw.ts", 1],
        ["PKG0014", "src/page.vue", 2],
      ];
      expect(await scan()).toEqual(expected);
      expect(await scan()).toEqual(expected);
    },
  );
});

test("follows explicit re-exports to script and Vue SFC consumers", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "server/utils/db.ts": wrapper,
      "src/raw.ts":
        'import { connect } from "fake-db";\nexport default connect;\nexport { connect };',
      "src/user.ts": 'import raw from "./raw";',
      "src/page.vue": '<script setup lang="ts">\nimport { connect } from "./raw";\n</script>',
    },
  );
  expect(diagnostics.map(({ file, line }) => [file, line])).toEqual(
    expect.arrayContaining([
      ["src/page.vue", 2],
      ["src/raw.ts", 1],
      ["src/user.ts", 1],
    ]),
  );
  expect(diagnostics).toHaveLength(3);
});

test("reports a wildcard re-export without assuming which bindings it forwards", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "server/utils/db.ts": wrapper,
      "src/barrel.ts": 'export * from "fake-db";\nexport const local = 1;',
      "src/user.ts": 'import { local } from "./barrel";',
    },
  );
  expect(diagnostics.map(({ file, line }) => [file, line])).toEqual([["src/barrel.ts", 1]]);
});

test.each([{ include: ["src/page.ts"] }, { exclude: ["server/utils/db.ts"] }])(
  "does not infer absence from restricted source selection %o",
  async (selection) => {
    const diagnostics = await check(
      { chokepoints: [db, { ...db, through: "absent.ts" }] },
      {
        "server/utils/db.ts": wrapper,
        "src/page.ts": "export const page = true;",
      },
      "vite",
      undefined,
      selection,
    );
    expect(diagnostics.map(({ code }) => code)).toEqual(["PKG0015"]);
    expect(diagnostics[0]?.message).toContain('"absent.ts" matches no file');
    expect(diagnostics[0]?.message).not.toContain("no file imports");
  },
);

test("reports a declaration that matches nothing, so it is never vacuous", async () => {
  const diagnostics = await check(
    {
      chokepoints: [
        { protects: "fake-db", through: "server/utils/gone.ts" },
        { protects: "never-imported", through: "server/utils/db.ts" },
      ],
    },
    { "server/utils/db.ts": wrapper },
  );
  expect(diagnostics.map(({ code, file, message }) => [code, file, message])).toEqual([
    [
      "PKG0015",
      "",
      'Chokepoint for "fake-db": `through` "server/utils/gone.ts" matches no file. The declaration checks nothing until it names a module the project uses at runtime and the module that wraps it.',
    ],
    [
      "PKG0015",
      "",
      'Chokepoint for "never-imported": "never-imported" matches no source file and no file imports it as a package at runtime. The declaration checks nothing until it names a module the project uses at runtime and the module that wraps it.',
    ],
  ]);
});

test("rejects options that are not a list of chokepoints", async () => {
  await expect(check({ chokepoints: [{ protects: "fake-db" }] }, {})).rejects.toThrow(
    /package\/chokepoints/,
  );
});

test("reports a Nitro auto-import of a server util that re-exports the protected package as manifest-backed", async () => {
  const diagnostics = await check(
    { chokepoints: [db] },
    {
      "package.json": JSON.stringify({
        type: "module",
        dependencies: { nuxt: "4.4.6", "fake-db": "1.0.0" },
      }),
      "server/utils/db.ts": wrapper,
      "server/utils/raw.ts": 'export { connect } from "fake-db";\n',
      "server/api/users.ts": "export default defineEventHandler(() => connect());\n",
    },
    "nuxt",
    (root) => nitroManifest(root, [{ name: "connect", from: join(root, "server/utils/raw.ts") }]),
  );
  expect(diagnostics.map(({ file, line, confidence }) => [file, line, confidence])).toEqual([
    ["server/utils/raw.ts", 1, "proven"],
    ["server/api/users.ts", 1, "manifest-backed"],
  ]);
}, 60_000);

test("reports a template that renders a protected component Nuxt registers", async () => {
  const diagnostics = await check(
    {
      chokepoints: [
        { protects: "app/components/RawEditor.vue", through: "app/components/Editor.vue" },
      ],
    },
    {
      "package.json": JSON.stringify({ type: "module", dependencies: { nuxt: "4.4.6" } }),
      "app/components/RawEditor.vue": "<template><textarea /></template>\n",
      "app/components/Editor.vue": "<template><RawEditor /></template>\n",
      "app/pages/index.vue": "<template>\n  <RawEditor />\n</template>\n",
    },
    "nuxt",
    () =>
      JSON.stringify({
        generatedAt: new Date(Date.now() + 10000).toISOString(),
        components: [{ name: "RawEditor", file: "app/components/RawEditor.vue", mode: "all" }],
      }),
  );
  expect(diagnostics.map(({ file, line, confidence }) => [file, line, confidence])).toEqual([
    ["app/pages/index.vue", 2, "manifest-backed"],
  ]);
}, 60_000);

async function nitroManifest(
  root: string,
  nitroAutoImports: Array<{ name: string; from: string }>,
) {
  const imports = { dirs: [join(root, "server/utils/**/*")] };
  const unimport = createUnimport(imports);
  await unimport.init();
  return JSON.stringify({
    nuxtVersion: "4.4.6",
    rootDir: root,
    srcDir: join(root, "app"),
    appDir: join(root, "app"),
    buildDir: join(root, ".nuxt"),
    generatedAt: new Date(Date.now() + 10000).toISOString(),
    autoImportEnabled: true,
    autoImports: [],
    runtimeAutoImports: [],
    nitroAutoImportEnabled: true,
    nitroAutoImportCustomResolver: false,
    nitroAutoImportScan: await captureNitroAutoImportScan(
      await import("unimport"),
      unimport.version,
      imports,
      await unimport.getImportMap(),
    ),
    nitroAutoImportTransform: {
      include: [{ source: String.raw`\.[jt]sx?$`, flags: "" }],
      exclude: [],
      commentsDisable: [],
    },
    nitroAutoImports: [{ name: "defineEventHandler", from: "h3" }, ...nitroAutoImports],
    components: [],
    layers: [{ root, priority: 0, serverDir: join(root, "server") }],
    routeRules: {},
    serverHandlers: [],
    modules: [],
    moduleSources: [],
  });
}

const cli = fileURLToPath(new URL("../../../dist/cli.mjs", import.meta.url));

test.skipIf(!existsSync(cli))(
  "the chokepoint fixture app reports its one bypassing route through the built CLI",
  () => {
    const root = fileURLToPath(new URL("../../fixtures/apps/chokepoint", import.meta.url));
    const run = spawnSync(process.execPath, [cli, root, "--format", "json", "--no-cache"], {
      encoding: "utf8",
      env: { ...process.env, VITE_DOCTOR_SERVER: "0" },
    });
    expect(run.stdout, run.error?.message ?? run.stderr).not.toBe("");
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{
        code: string;
        confidence: string;
        location: { path: string; line: number };
      }>;
    };
    expect(
      report.diagnostics
        .filter((diagnostic) => diagnostic.code === "PKG0014" || diagnostic.code === "PKG0015")
        .map(({ code, location, confidence }) => [code, location.path, location.line, confidence]),
    ).toEqual([["PKG0014", "server/api/users.get.ts", 2, "proven"]]);
  },
  60_000,
);
