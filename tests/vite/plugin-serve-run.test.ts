import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import {
  build,
  createServer,
  type InlineConfig,
  type Logger,
  type Plugin,
  type ViteDevServer,
} from "vite";
import { expect, test, vi } from "vite-plus/test";
import type { DoctorExtension } from "../../src/extension.ts";
import type { SurfaceReportInput } from "../../src/plugin-run.ts";
import { doctor, type ViteDoctorSurfaceOptions } from "../../src/plugin.ts";
import { stubReaderEnv } from "../report-reader-env.ts";
import { withFixture } from "../rule-packs/nuxt/nuxt-modern-rules-fixture.ts";

const doctorRuns = vi.hoisted(() => [] as Promise<unknown>[]);

vi.mock("../../src/doctor.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/doctor.ts")>();
  return {
    ...original,
    runViteDoctor(...args: Parameters<typeof original.runViteDoctor>) {
      const run = original.runViteDoctor(...args);
      doctorRuns.push(run.catch(() => undefined));
      return run;
    },
  };
});

const secretRule = "vite/env/no-client-secret-pattern";

async function withProject(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "doctor-plugin-serve-"));
  doctorRuns.length = 0;
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(
      join(root, "entry.ts"),
      "export const secret = import.meta.env.VITE_API_SECRET;\n",
    );
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function captureLogger() {
  const logs = { info: [] as string[], warn: [] as string[], error: [] as string[] };
  const logger: Logger = {
    info: (message) => void logs.info.push(message),
    warn: (message) => void logs.warn.push(message),
    warnOnce: (message) => void logs.warn.push(message),
    error: (message) => void logs.error.push(message),
    clearScreen() {},
    hasErrorLogged: () => false,
    hasWarned: false,
  };
  const doctorLogs = () =>
    [...logs.info, ...logs.warn, ...logs.error].filter((message) =>
      /Doctor|vite\/env\//.test(message),
    );
  return { logger, logs, doctorLogs };
}

/** Holds the Doctor Run inside Project Inventory until released, recording when it started. */
function gatedInventory() {
  const entered: Array<{ listening: boolean | undefined }> = [];
  const gates: Array<ReturnType<typeof Promise.withResolvers<void>>> = [];
  let server: ViteDevServer | undefined;
  const extension: DoctorExtension = {
    name: "fixture/serve-gate",
    setup(api) {
      api.registerProjectInventoryContributor({
        name: "fixture-serve-gate",
        async contribute() {
          entered.push({ listening: server?.httpServer?.listening });
          const gate = Promise.withResolvers<void>();
          gates.push(gate);
          await gate.promise;
          return {};
        },
      });
    },
  };
  return {
    extension,
    entered,
    attach(target: ViteDevServer) {
      server = target;
    },
    release(index: number) {
      gates[index]!.resolve();
    },
  };
}

function serveConfig(
  root: string,
  logger: Logger,
  options: ViteDoctorSurfaceOptions,
  extra: InlineConfig = {},
): InlineConfig {
  return {
    root,
    configFile: false,
    customLogger: logger,
    plugins: [
      doctor({
        run: "serve",
        extends: ["auto", "vite/strict"],
        rules: secretRule,
        cache: false,
        ...options,
      }),
    ],
    server: { port: 0, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    ...extra,
  };
}

test("a serve-mode Doctor Run starts after the dev server listens and logs Diagnostics", async () => {
  await withProject(async (root) => {
    const { logger, logs } = captureLogger();
    const gate = gatedInventory();
    const server = await createServer(serveConfig(root, logger, { extensions: [gate.extension] }));
    gate.attach(server);
    try {
      await server.listen();
      await vi.waitFor(() => expect(gate.entered).toHaveLength(1), { timeout: 15_000 });
      expect(gate.entered[0]!.listening).toBe(true);
      expect(logs.error).toEqual([]);

      gate.release(0);
      await vi.waitFor(() => expect(logs.error.join("\n")).toContain(secretRule), {
        timeout: 15_000,
      });
      const address = server.httpServer!.address() as { port: number };
      const response = await fetch(`http://localhost:${address.port}/entry.ts`);
      expect(response.status).toBe(200);
    } finally {
      await server.close();
    }
  });
});

test("a save that fixes a computed Nuxt layout restores DS0008 evidence", async () => {
  const pageSource = (layout: string) =>
    `<script setup>definePageMeta({ layout: ${layout} })</script><template><main /></template>`;
  await withFixture(
    {
      "nuxt.config.ts": "export default defineNuxtConfig({})",
      "app/app.vue": "<template><NuxtPage /></template>",
      "app/pages/index.vue": pageSource("name"),
    },
    {},
    async (root) => {
      const { logger, logs } = captureLogger();
      const messages = () => [...logs.info, ...logs.warn, ...logs.error].join("\n");
      const page = join(root, "app/pages/index.vue");
      const server = await createServer(
        serveConfig(
          root,
          logger,
          {
            framework: "nuxt",
            rules: "design-system/limit-per-view",
            config: {
              rules: {
                "design-system/limit-per-view": [
                  "warn",
                  {
                    contracts: {
                      AppButton: {
                        limits: [{ max: 1, why: "Limit clutter", fix: "Remove a button" }],
                      },
                    },
                  },
                ],
              },
            },
          },
          { server: { middlewareMode: true, ws: false, watch: null } },
        ),
      );
      try {
        await vi.waitFor(() => expect(messages()).toContain("DS0008 did not count"), {
          timeout: 15_000,
        });
        await writeFile(page, pageSource('"default"'));
        server.watcher.emit("change", page);
        await vi.waitFor(() => expect(messages()).toContain("Evidence restored:"), {
          timeout: 3_000,
        });
        expect(messages()).toMatch(/^Now: .*\b0 info$/m);
      } finally {
        await server.close();
      }
    },
  );
});

test.each([true, false])(
  "the built serve worker uses the host stdout TTY state (%s)",
  async (tty) => {
    // Typed from source: `pnpm ready` builds without declarations.
    const built = "vite-doctor/plugin";
    const { doctor: builtDoctor }: typeof import("../../src/plugin.ts") = await import(built);
    await withProject(async (root) => {
      const { logger, doctorLogs } = captureLogger();
      const previousTty = process.stdout.isTTY;
      stubReaderEnv({ CURSOR_TRACE_ID: "1" });
      vi.stubEnv("CI", undefined);
      vi.stubEnv("GITHUB_ACTIONS", undefined);
      process.stdout.isTTY = tty;
      try {
        const server = await createServer(
          serveConfig(
            root,
            logger,
            {},
            {
              plugins: [
                builtDoctor({
                  run: "serve",
                  extends: ["auto", "vite/strict"],
                  rules: secretRule,
                  cache: false,
                }),
              ],
              server: { middlewareMode: true, ws: false, watch: null },
            },
          ),
        );
        try {
          const report = await vi.waitFor(
            () => {
              const report = doctorLogs().find((message) => message.includes(secretRule));
              expect(report).toBeDefined();
              return report!;
            },
            { timeout: 15_000 },
          );
          if (tty) expect(report).not.toMatch(/^\s*\{/);
          else expect(JSON.parse(report).schema).toBe("vite-doctor.agent/v3");
        } finally {
          await server.close();
        }
      } finally {
        process.stdout.isTTY = previousTty;
        vi.unstubAllEnvs();
      }
    });
  },
);

test("the built serve worker enables the compile cache and reports before it writes the store", async () => {
  await withProject(async (root) => {
    // Runs before the worker and announces its calls. Only the store write flushes a file to disk.
    const announceCalls = `
      import fs from "node:fs";
      import module, { syncBuiltinESMExports } from "node:module";
      import { parentPort } from "node:worker_threads";
      parentPort.on("message", (reply) => {
        if (reply === "flush") parentPort.postMessage({ acknowledged: true });
      });
      for (const [owner, name] of [[module, "enableCompileCache"], [fs, "fsyncSync"]]) {
        const original = owner[name];
        owner[name] = (...args) => {
          parentPort.postMessage({ [name]: true });
          return original(...args);
        };
      }
      syncBuiltinESMExports();`;
    const input: SurfaceReportInput = {
      options: { root, framework: "auto", extends: ["auto", "vite/strict"], rules: secretRule },
      vite: { inventory: { root }, evidence: {} },
      presentation: { format: "json", reader: "agent" },
    };
    const worker = new Worker(new URL("../../dist/plugin-worker.mjs", import.meta.url), {
      workerData: input,
      execArgv: ["--import", `data:text/javascript,${encodeURIComponent(announceCalls)}`],
    });
    const messages: string[] = [];
    worker.on("message", (message: object) => {
      messages.push(...Object.keys(message));
      if ("outcome" in message) worker.postMessage("flush");
    });
    await once(worker, "exit");

    expect(messages).toEqual(["enableCompileCache", "outcome", "acknowledged", "fsyncSync"]);
  });
});

test("a serve-mode Doctor Run resolves imports without adding packages to the dependency optimizer", async () => {
  await withProject(async (root) => {
    await mkdir(join(root, "node_modules/tool-only"), { recursive: true });
    await writeFile(
      join(root, "node_modules/tool-only/package.json"),
      JSON.stringify({ name: "tool-only", version: "1.0.0", type: "module", main: "index.js" }),
    );
    await writeFile(
      join(root, "node_modules/tool-only/index.js"),
      "export const parse = (text) => JSON.parse(text);\n",
    );
    await cp(join(root, "node_modules/tool-only"), join(root, "node_modules/shadowed"), {
      recursive: true,
    });
    await writeFile(join(root, "boundary.ts"), "export const boundary = (v: unknown) => v;\n");
    await writeFile(
      join(root, "tool.ts"),
      [
        'import { parse } from "tool-only";',
        'import { boundary } from "@/boundary";',
        'import { parse as delegated } from "#tool";',
        'import { shadowed } from "shadowed";',
        'import { hidden } from "#app/hidden";',
        "interface Config { port: number }",
        "export const read = (text: string) => parse(text) as Config;",
        "export const cast = (input: unknown) => boundary(input) as Config;",
        "export const readMore = (text: string) => delegated(text) as Config;",
        "export const castShadow = (input: unknown) => shadowed(input) as Config;",
        "export const castHidden = (input: unknown) => hidden(input) as Config;",
        "",
      ].join("\n"),
    );
    await writeFile(join(root, "hidden.ts"), "export const hidden = (v: unknown) => v;\n");
    await writeFile(join(root, "shadow.ts"), "export const shadowed = (v: unknown) => v;\n");
    const scanSkippingAlias: Plugin = {
      name: "fixture-scan-skipping-alias",
      enforce: "pre",
      resolveId(source, _importer, options) {
        if ("scan" in options && options.scan) return;
        if (source === "#tool") return this.resolve("tool-only", _importer);
        if (source === "shadowed") return join(root, "shadow.ts");
        if (source === "#app/hidden") return join(root, "hidden.ts");
      },
    };
    const rule = "typescript/evidence/no-identity-helper-assertion";
    const { logger, logs } = captureLogger();
    const config = serveConfig(
      root,
      logger,
      { rules: rule, config: { rules: { [rule]: "error" } }, format: "text" },
      { optimizeDeps: {}, resolve: { alias: { "@": root } } },
    );
    config.plugins!.unshift(scanSkippingAlias);
    const server = await createServer(config);
    try {
      await server.listen();
      const report = () => [...logs.warn, ...logs.error].join("\n");
      await vi.waitFor(() => expect(report()).toContain("`boundary`"), { timeout: 15_000 });
      expect(report()).toContain("`hidden`");
      expect.soft(report()).toContain("`shadowed`");
      const { metadata } = server.environments.client.depsOptimizer!;
      expect(Object.keys({ ...metadata.optimized, ...metadata.discovered })).toEqual([]);
      await server.environments.client.pluginContainer.resolveId("#tool", join(root, "tool.ts"));
      expect({ ...metadata.optimized, ...metadata.discovered }).toHaveProperty("tool-only");
    } finally {
      await server.close();
    }
  });
});

test("warn mode logs serve-mode Diagnostics as warnings", async () => {
  await withProject(async (root) => {
    const { logger, logs } = captureLogger();
    const server = await createServer(serveConfig(root, logger, { mode: "warn" }));
    try {
      await server.listen();
      await vi.waitFor(() => expect(logs.warn.join("\n")).toContain(secretRule), {
        timeout: 15_000,
      });
      expect(logs.error).toEqual([]);
    } finally {
      await server.close();
    }
  });
});

test("a failing serve-mode Doctor Run is logged without stopping the dev server", async () => {
  await withProject(async (root) => {
    const { logger, logs } = captureLogger();
    const failing: DoctorExtension = {
      name: "fixture/failing-inventory",
      setup(api) {
        api.registerProjectInventoryContributor({
          name: "fixture-failing-inventory",
          contribute() {
            throw new Error("fixture inventory exploded");
          },
        });
      },
    };
    const server = await createServer(serveConfig(root, logger, { extensions: [failing] }));
    try {
      await server.listen();
      await vi.waitFor(
        () => expect(logs.error.join("\n")).toContain("fixture inventory exploded"),
        {
          timeout: 15_000,
        },
      );
      const address = server.httpServer!.address() as { port: number };
      expect((await fetch(`http://localhost:${address.port}/entry.ts`)).status).toBe(200);
    } finally {
      await server.close();
    }
  });
});

test("closing the dev server drops its in-flight serve-mode Doctor Run", async () => {
  await withProject(async (root) => {
    const { logger, doctorLogs } = captureLogger();
    const gate = gatedInventory();
    const server = await createServer(serveConfig(root, logger, { extensions: [gate.extension] }));
    gate.attach(server);
    await server.listen();
    await vi.waitFor(() => expect(gate.entered).toHaveLength(1), { timeout: 15_000 });

    await server.close();
    gate.release(0);
    await Promise.all(doctorRuns);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(doctorLogs()).toEqual([]);
  });
});

test("a dev server closed before it listens never starts a Doctor Run", async () => {
  await withProject(async (root) => {
    const { logger, doctorLogs } = captureLogger();
    const server = await createServer(serveConfig(root, logger, {}));
    await server.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(doctorRuns).toHaveLength(0);
    expect(doctorLogs()).toEqual([]);
  });
});

test("a restarted dev server supersedes the previous serve-mode Doctor Run", async () => {
  await withProject(async (root) => {
    const { logger, logs } = captureLogger();
    const gate = gatedInventory();
    const server = await createServer(serveConfig(root, logger, { extensions: [gate.extension] }));
    gate.attach(server);
    try {
      await server.listen();
      await vi.waitFor(() => expect(gate.entered).toHaveLength(1), { timeout: 15_000 });

      await server.restart();
      await vi.waitFor(() => expect(gate.entered).toHaveLength(2), { timeout: 15_000 });
      gate.release(1);
      await vi.waitFor(() => expect(logs.error.join("\n")).toContain(secretRule), {
        timeout: 15_000,
      });

      gate.release(0);
      await Promise.all(doctorRuns);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(doctorRuns).toHaveLength(2);
      expect(logs.error.filter((message) => message.includes(secretRule))).toHaveLength(1);
    } finally {
      await server.close();
    }
  });
});

test("middleware-mode dev servers return before their Doctor Run finishes", async () => {
  await withProject(async (root) => {
    const { logger, logs } = captureLogger();
    const gate = gatedInventory();
    const options = { extensions: [gate.extension] };
    const plugin = doctor({
      run: "serve",
      extends: ["auto", "vite/strict"],
      rules: secretRule,
      cache: false,
      ...options,
    });
    const shared = {
      root,
      configFile: false as const,
      customLogger: logger,
      plugins: [plugin],
      appType: "custom" as const,
      optimizeDeps: { noDiscovery: true },
    };
    const client = await createServer({
      ...shared,
      server: { middlewareMode: true, ws: false, watch: null },
    });
    const ssr = await createServer({
      ...shared,
      server: { middlewareMode: true, ws: false, watch: null },
      build: { ssr: join(root, "entry.ts") },
    });
    try {
      await vi.waitFor(() => expect(gate.entered).toHaveLength(1), { timeout: 15_000 });
      gate.release(0);
      await vi.waitFor(() => expect(logs.error.join("\n")).toContain(secretRule), {
        timeout: 15_000,
      });
      await Promise.all(doctorRuns);
      expect(doctorRuns).toHaveLength(1);
    } finally {
      await ssr.close();
      await client.close();
    }
  });
});

test("serve-mode support keeps build-mode failures in the host build", async () => {
  await withProject(async (root) => {
    await expect(
      build({
        root,
        configFile: false,
        logLevel: "silent",
        plugins: [
          doctor({
            run: "both",
            extends: ["auto", "vite/strict"],
            rules: secretRule,
            cache: false,
          }),
        ],
        build: { write: false, lib: { entry: join(root, "entry.ts"), formats: ["es"] } },
      }),
    ).rejects.toThrow(secretRule);
  });
});
