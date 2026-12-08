import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type InlineConfig } from "vite";
import { expect, test, vi } from "vite-plus/test";
import { doctor } from "../../src/plugin.ts";
import { runViteDoctor } from "../../src/doctor.ts";

const rule = "vite/env/no-client-secret-pattern";
const codeListKey = "VITE_SERVICE_EXPIRED_TOKEN_CODES";

async function withProject(name: string, run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "doctor-env-exposure-"));
  try {
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(join(root, "entry.ts"), `export const exposed = import.meta.env.${name};\n`);
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function hostBuild(root: string, options: InlineConfig = {}, ssr = false) {
  return build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [doctor({ extends: ["auto", "vite/strict"], rules: rule, cache: false })],
    ...options,
    build: ssr
      ? { write: false, ssr: join(root, "entry.ts") }
      : { write: false, lib: { entry: join(root, "entry.ts"), formats: ["es"] } },
  });
}

test.each([
  [undefined, "DB_PASSWORD", false],
  [undefined, "VITE_API_SECRET", true],
  ["PUBLIC_", "PRIVATE_API_SECRET", false],
  ["PUBLIC_", "VITE_API_SECRET", false],
  ["PUBLIC_", "PUBLIC_API_SECRET", true],
  [["PUBLIC_", "APP_"], "PRIVATE_API_SECRET", false],
  [["PUBLIC_", "APP_"], "APP_API_SECRET", true],
  [["PUBLIC_", "APP_"], "PUBLIC_API_SECRET", true],
  [[], "VITE_API_SECRET", false],
] satisfies Array<[string | string[] | undefined, string, boolean]>)(
  "uses resolved prefix %j for %s with exposure %s",
  async (envPrefix, name, exposed) => {
    await withProject(name, async (root) => {
      const result = hostBuild(root, { envPrefix });
      if (exposed) await expect(result).rejects.toThrow(rule);
      else await expect(result).resolves.toBeDefined();
    });
  },
);

test.each(["PRIVATE_API_SECRET", "PUBLIC_API_SECRET"])(
  "keeps public exposure evidence during SSR for %s",
  async (name) => {
    await withProject(name, async (root) => {
      const result = hostBuild(root, { envPrefix: "PUBLIC_" }, true);
      if (name.startsWith("PUBLIC_")) await expect(result).rejects.toThrow(rule);
      else await expect(result).resolves.toBeDefined();
    });
  },
);

test.each([
  { "import.meta.env.PRIVATE_API_SECRET": '"fixture-value"' },
  { "import.meta.env": { PRIVATE_API_SECRET: "fixture-value" } },
  { "import.meta": { env: { PRIVATE_API_SECRET: "fixture-value" } } },
])("retains explicit or whole-object define exposure: %j", async (define) => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    await expect(hostBuild(root, { envPrefix: "PUBLIC_", define })).rejects.toThrow(rule);
  });
});

test("retains environment-specific define exposure", async () => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    await expect(
      hostBuild(root, {
        envPrefix: "PUBLIC_",
        environments: {
          client: { define: { "import.meta.env.PRIVATE_API_SECRET": '"fixture-value"' } },
        },
      }),
    ).rejects.toThrow(rule);
  });
});

test("does not treat server-only environment defines as client exposure", async () => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    await expect(
      hostBuild(root, {
        envPrefix: "PUBLIC_",
        environments: {
          server: { define: { "import.meta.env.PRIVATE_API_SECRET": '"fixture-value"' } },
        },
      }),
    ).resolves.toBeDefined();
  });
});

test.each([
  ["browser", "client", true],
  ["client", "server", false],
] as const)("uses the resolved consumer for %s (%s)", async (environment, consumer, exposed) => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    const result = hostBuild(root, {
      envPrefix: "PUBLIC_",
      environments: {
        ssr: {},
        [environment]: {
          consumer,
          define: { "import.meta.env.PRIVATE_API_SECRET": '"fixture-value"' },
        },
      },
    });
    if (exposed) await expect(result).rejects.toThrow(rule);
    else await expect(result).resolves.toBeDefined();
  });
});

test("keeps unresolved environment consumers conservative", async () => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    let clearConsumer: () => void;
    await expect(
      hostBuild(root, {
        envPrefix: "PUBLIC_",
        environments: { browser: { consumer: "client" } },
        plugins: [
          {
            name: "fixture/unresolved-consumer",
            configResolved(config) {
              clearConsumer = () => {
                Object.assign(config.environments.browser, { consumer: undefined });
              };
            },
            buildStart() {
              clearConsumer();
            },
          },
          doctor({ extends: ["auto", "vite/strict"], rules: rule, cache: false }),
        ],
      }),
    ).rejects.toThrow(rule);
  });
});

test("lets Vite reject an empty public prefix before the Doctor Run", async () => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    await expect(hostBuild(root, { envPrefix: "" })).rejects.toThrow(/envPrefix/);
  });
});

test("keeps runs without host evidence conservative", async () => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    const result = await runViteDoctor({
      root,
      extends: ["auto", "vite/strict"],
      rules: rule,
      cache: false,
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0009"]);
  });
});

test("accepts a resolved list of response codes, and reports it at info from a CLI scan", async () => {
  await withProject(codeListKey, async (root) => {
    await writeFile(join(root, ".env"), `${codeListKey}=9999,9998,3333 # response codes\n`);
    await expect(hostBuild(root)).resolves.toBeDefined();
    const result = await runViteDoctor({
      root,
      extends: ["auto", "vite/strict"],
      rules: rule,
      cache: false,
    });
    expect(result.diagnostics.map(({ code, severity }) => [code, severity])).toEqual([
      ["VITE0009", "info"],
    ]);
    expect(result.diagnostics[0]?.confidence).toBe("heuristic-low");
    expect(result.diagnostics[0]?.message).toContain("not a secret");
  });
});

test.each([
  ["a non-list value", { ".env": `${codeListKey}=fixture-value\n` }],
  ["a single code", { ".env": `${codeListKey}=1001\n` }],
  [
    "one file that is not a list",
    { ".env": `${codeListKey}=1001,1002\n`, ".env.production": `${codeListKey}=fixture-value\n` },
  ],
  [
    "a mode-local override",
    {
      ".env": `${codeListKey}=1001,1002\n`,
      ".env.production.local": `${codeListKey}=fixture-value\n`,
    },
  ],
  [
    "assignment-like text in a multiline value",
    { ".env": `${codeListKey}=fixture-value\nVITE_BANNER="hello\n${codeListKey}=1001,1002\n"\n` },
  ],
  ["only an env template", { ".env.example": `${codeListKey}=1001,1002\n` }],
  ["no dotenv value", { ".env": "VITE_OTHER=1\n" }],
] as const)("keeps the CLI report at error severity with %s", async (_name, files) => {
  await withProject(codeListKey, async (root) => {
    for (const [file, text] of Object.entries(files)) await writeFile(join(root, file), text);
    const result = await runViteDoctor({
      root,
      extends: ["auto", "vite/strict"],
      rules: rule,
      cache: false,
    });
    expect(result.diagnostics.map(({ code, severity }) => [code, severity])).toEqual([
      ["VITE0009", "error"],
    ]);
  });
});

test("parses duplicate assignments, comments, and quoted values in checkout dotenv files", async () => {
  await withProject(codeListKey, async (root) => {
    await writeFile(
      join(root, ".env"),
      `${codeListKey}=fixture-value\n${codeListKey}=1001,1002# codes\n`,
    );
    await writeFile(join(root, ".env.local"), `${codeListKey}="2001, 2002"\n`);
    const result = await runViteDoctor({
      root,
      extends: ["auto", "vite/strict"],
      rules: rule,
      cache: false,
    });
    expect(result.diagnostics.map(({ severity }) => severity)).toEqual(["info"]);
    expect(result.diagnostics[0]?.message).toContain("local checkout");
  });
});

test("does not borrow the scan root's dotenv files for an unlisted nested app", async () => {
  await withProject(codeListKey, async (root) => {
    const app = join(root, "nested-app");
    await mkdir(app);
    await writeFile(join(root, "entry.ts"), "export {};\n");
    await writeFile(join(root, ".env"), `${codeListKey}=1001,1002\n`);
    await writeFile(join(app, "package.json"), '{"devDependencies":{"vite":"*"}}');
    await writeFile(
      join(app, "entry.ts"),
      `export const exposed = import.meta.env.${codeListKey};\n`,
    );
    const result = await runViteDoctor({
      root,
      extends: ["auto", "vite/strict"],
      rules: rule,
      cache: false,
    });
    expect(result.diagnostics.map(({ severity }) => severity)).toEqual(["error"]);
  });
});

test.each([
  ["1001,1002", "fixture-value", "error"],
  ["1001,1002", undefined, "error"],
  ["fixture-value", "1001,1002", "info"],
] as const)(
  "uses the owning Vite app's dotenv files (%s at root, %s in app)",
  async (parent, value, severity) => {
    await withProject(codeListKey, async (root) => {
      const app = join(root, "apps", "web");
      await mkdir(app, { recursive: true });
      await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: ["apps/*"] }));
      await writeFile(join(root, "entry.ts"), "export {};\n");
      await writeFile(join(root, ".env"), `${codeListKey}=${parent}\n`);
      await writeFile(
        join(app, "package.json"),
        JSON.stringify({ devDependencies: { vite: "*" } }),
      );
      await writeFile(
        join(app, "entry.ts"),
        `export const exposed = import.meta.env.${codeListKey};\n`,
      );
      if (value !== undefined) await writeFile(join(app, ".env"), `${codeListKey}=${value}\n`);
      for (const scanRoot of [root, app]) {
        const result = await runViteDoctor({
          root: scanRoot,
          extends: ["auto", "vite/strict"],
          rules: rule,
          cache: false,
        });
        expect(result.diagnostics.map(({ severity }) => severity)).toEqual([severity]);
      }
    });
  },
);

test.each([
  ["VITE_ADMIN_PASSWORD", "123456"],
  ["VITE_AUTH_TOKEN", "1234,5678"],
  [codeListKey, "1001"],
  [codeListKey, "true"],
  [codeListKey, "1001;1002"],
])("still reports %s when its value is %s", async (name, value) => {
  await withProject(name, async (root) => {
    await writeFile(join(root, ".env"), `${name}=${value}\n`);
    await expect(hostBuild(root)).rejects.toThrow(rule);
  });
});

test("uses the effective assignment when a dotenv file repeats a key", async () => {
  await withProject(codeListKey, async (root) => {
    await writeFile(join(root, ".env"), `${codeListKey}=1001,1002\n${codeListKey}=fixture-value\n`);
    await expect(hostBuild(root)).rejects.toThrow(rule);
  });
});

test("uses the resolved mode and env directory", async () => {
  await withProject(codeListKey, async (root) => {
    const envDir = join(root, "config");
    await mkdir(envDir);
    await writeFile(join(envDir, ".env"), `${codeListKey}=fixture-value\n`);
    await writeFile(join(envDir, ".env.staging"), `${codeListKey}="1001, 1002"\n`);
    await expect(hostBuild(root, { envDir, mode: "staging" })).resolves.toBeDefined();
    await expect(hostBuild(root, { envDir, mode: "production" })).rejects.toThrow(rule);
  });
});

test("does not infer a resolved value from an env template", async () => {
  await withProject(codeListKey, async (root) => {
    await writeFile(join(root, ".env.example"), `${codeListKey}=1001,1002\n`);
    await expect(hostBuild(root)).rejects.toThrow(rule);
  });
});

test("respects a process environment override", async () => {
  await withProject(codeListKey, async (root) => {
    await writeFile(join(root, ".env"), `${codeListKey}=1001,1002\n`);
    vi.stubEnv(codeListKey, "fixture-value");
    try {
      await expect(hostBuild(root)).rejects.toThrow(rule);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

test.each([
  { define: { [`import.meta.env.${codeListKey}`]: '"fixture-value"' } },
  { define: { "import.meta.env": { [codeListKey]: "fixture-value" } } },
  { define: { "import.meta": { env: { [codeListKey]: "fixture-value" } } } },
  {
    environments: { client: { define: { [`import.meta.env.${codeListKey}`]: '"fixture-value"' } } },
  },
] satisfies InlineConfig[])(
  "does not exempt a code list with a client define: %j",
  async (config) => {
    await withProject(codeListKey, async (root) => {
      await writeFile(join(root, ".env"), `${codeListKey}=1001,1002\n`);
      await expect(hostBuild(root, config)).rejects.toThrow(rule);
    });
  },
);

test.each([
  null,
  [],
  {},
  { root: undefined, prefixes: ["PUBLIC_"], defineKeys: [], hasObjectDefine: false },
  { root: "/other", prefixes: ["PUBLIC_"], defineKeys: [], hasObjectDefine: false },
  { prefixes: "PUBLIC_", defineKeys: [], hasObjectDefine: false },
  { prefixes: ["PUBLIC_", null], defineKeys: [], hasObjectDefine: false },
  { prefixes: Object.assign([], { length: 1 }), defineKeys: [], hasObjectDefine: false },
  { prefixes: ["PUBLIC_"], defineKeys: "PRIVATE_API_SECRET", hasObjectDefine: false },
  { prefixes: ["PUBLIC_"], defineKeys: [null], hasObjectDefine: false },
  { prefixes: ["PUBLIC_"], defineKeys: Object.assign([], { length: 1 }), hasObjectDefine: false },
  { prefixes: ["PUBLIC_"], defineKeys: [], hasObjectDefine: "false" },
])("does not use malformed or unrelated exposure evidence: %j", async (envExposure) => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    const result = await runViteDoctor({
      root,
      extends: ["auto", "vite/strict"],
      rules: rule,
      cache: false,
      extensions: [
        {
          name: "fixture/exposure",
          setup(api) {
            api.registerRuntimeEvidenceContributor({
              name: "vite",
              contribute: () => ({
                envExposure:
                  envExposure && typeof envExposure === "object" && !Array.isArray(envExposure)
                    ? { root, ...envExposure }
                    : envExposure,
              }),
            });
          },
        },
      ],
    });
    expect(result.diagnostics.map(({ code }) => code)).toEqual(["VITE0009"]);
  });
});

test("records prefix and define names without resolved values", async () => {
  await withProject("VITE_API_SECRET", async (root) => {
    let evidence: unknown;
    await writeFile(
      join(root, ".env"),
      `VITE_API_SECRET=private-env-marker\n${codeListKey}=9999,9998,3333\n`,
    );
    const surface = doctor({
      extends: ["auto", "vite/strict"],
      rules: rule,
      mode: "warn",
      cache: false,
      extensions: [
        {
          name: "fixture/observe",
          setup(api) {
            api.registerRuntimeEvidenceContributor({
              name: "fixture",
              contribute(project) {
                evidence = project.runtimeEvidence?.vite;
                return {};
              },
            });
          },
        },
      ],
    });
    await hostBuild(root, {
      define: { "import.meta.env.OTHER_SECRET": '"private-define-marker"' },
      plugins: [surface],
    });
    expect(evidence).toMatchObject({
      envExposure: {
        root,
        prefixes: ["VITE_"],
        defineKeys: ["OTHER_SECRET"],
        hasObjectDefine: false,
        responseCodeKeys: [codeListKey],
      },
    });
    expect(JSON.stringify(evidence)).not.toContain("private-env-marker");
    expect(JSON.stringify(evidence)).not.toContain("private-define-marker");
    expect(JSON.stringify(evidence)).not.toContain("9999,9998,3333");
  });
});

test("keeps executable Doctor config disabled in the host", async () => {
  await withProject("PRIVATE_API_SECRET", async (root) => {
    await writeFile(join(root, "doctor.config.mjs"), 'throw new Error("must-not-execute");');
    await expect(hostBuild(root, { envPrefix: "PUBLIC_" })).resolves.toBeDefined();
  });
});
