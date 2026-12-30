import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "pathe";
import { createServer, type Logger, type ViteDevServer } from "vite";
import { expect, test, vi } from "vite-plus/test";
import type { Diagnostic, DoctorRunResult } from "../../src/core/index.ts";
import { doctor } from "../../src/plugin.ts";
import { RuntimeDiagnosticReports } from "../../src/plugin-runtime-diagnostics.ts";

const doctorRuns = vi.hoisted(() => [] as Array<Promise<DoctorRunResult | undefined>>);
const warn = vi.fn<Logger["warn"]>();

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

const CODE = "DOC0040";
const entry = `interface Options {
  key: string;
  lazy?: boolean;
}

export function load(options: Options) {
  return useAsyncData(options.key, () => fetchItems());
}
`;

async function withServer(
  run: (server: ViteDevServer, root: string) => Promise<void>,
  captureReport?: (callback: (payload: unknown) => void) => void,
) {
  const root = await mkdtemp(join(tmpdir(), "doctor-runtime-diagnostics-"));
  doctorRuns.length = 0;
  warn.mockClear();
  const silent: Logger = {
    info() {},
    warn,
    warnOnce() {},
    error() {},
    clearScreen() {},
    hasErrorLogged: () => false,
    hasWarned: false,
  };
  let server: ViteDevServer | undefined;
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(join(root, "entry.ts"), entry);
    server = await createServer({
      root,
      configFile: false,
      customLogger: silent,
      plugins: [
        captureReport && {
          name: "capture-runtime-reports",
          configureServer(server) {
            vi.spyOn(server.ws, "on").mockImplementation((event, callback) => {
              if (event === "nostics:report") {
                captureReport((payload) =>
                  callback(payload, {
                    send() {},
                    get socket(): never {
                      throw new Error("No socket in middleware mode");
                    },
                  }),
                );
              }
            });
          },
        },
        doctor({
          run: "serve",
          extends: ["auto", "vite/strict"],
          rules: "vite/env/no-client-secret-pattern",
          cache: false,
        }),
      ],
      server: { port: 0, watch: null, ...(captureReport && { middlewareMode: true, ws: false }) },
      optimizeDeps: { noDiscovery: true },
    });
    if (!captureReport) await server.listen();
    await run(server, root);
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function withLocalReports(
  run: (server: ViteDevServer, root: string, send: (payload: unknown) => void) => Promise<void>,
) {
  let send: ((payload: unknown) => void) | undefined;
  await withServer(
    async (server, root) => {
      await vi.waitFor(() => expect(doctorRuns).toHaveLength(1), { timeout: 15_000 });
      await run(server, root, send!);
    },
    (callback) => {
      send = callback;
    },
  );
}

function origin(server: ViteDevServer) {
  return `http://localhost:${(server.httpServer!.address() as { port: number }).port}`;
}

/** A browser tab connected to the dev server's HMR WebSocket. */
async function connectClient(server: ViteDevServer) {
  const socket = new WebSocket(`${origin(server).replace("http", "ws")}/`, "vite-hmr");
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  return {
    send(data: unknown) {
      socket.send(JSON.stringify({ type: "custom", event: "nostics:report", data }));
    },
    close: () => socket.close(),
  };
}

async function latestRun(): Promise<DoctorRunResult> {
  const results = await Promise.all(doctorRuns);
  return results.findLast((result) => result !== undefined)!;
}

async function runtimeDiagnostics(): Promise<Diagnostic[]> {
  return (await latestRun()).diagnostics.filter((diagnostic) => diagnostic.code === CODE);
}

async function waitForRuntimeDiagnostics(count: number): Promise<Diagnostic[]> {
  let diagnostics: Diagnostic[] = [];
  await vi.waitFor(
    async () => {
      diagnostics = await runtimeDiagnostics();
      expect(diagnostics).toHaveLength(count);
    },
    { timeout: 15_000, interval: 100 },
  );
  return diagnostics;
}

/** The line and column, both 1-based, of `needle` in the code Vite serves for `path`. */
async function servedPosition(server: ViteDevServer, path: string, needle: string) {
  const code = server.config.server.middlewareMode
    ? (await server.transformRequest(path))!.code
    : await (await fetch(`${origin(server)}${path}`)).text();
  const lines = code.split("\n");
  const line = lines.findIndex((text) => text.includes(needle));
  return { line: line + 1, column: lines[line]!.indexOf(needle) + 1 };
}

const asyncDataReport = (source?: string) => ({
  name: "NUXT_E3004",
  why: "`useAsyncData` was called with the key `items` and a different handler.",
  fix: "Use a unique key for each `useAsyncData` call.",
  docs: "https://nuxt.com/docs/4.x/errors/e3004",
  sources: source ? [source] : undefined,
  stack: "Error: `useAsyncData` was called with the key `items`",
});

test("a nostics report from the browser becomes a DOC0040 Diagnostic at the source call site", async () => {
  await withServer(async (server, root) => {
    await vi.waitFor(() => expect(doctorRuns).toHaveLength(1), { timeout: 15_000 });
    expect(await runtimeDiagnostics()).toEqual([]);

    const { line, column } = await servedPosition(server, "/entry.ts", "useAsyncData(");
    // The served code drops the interface, so only the source map leads back to line 7.
    expect(line).not.toBe(7);
    const client = await connectClient(server);
    try {
      client.send(asyncDataReport(`${origin(server)}/entry.ts:${line}:${column}`));
      const [diagnostic] = await waitForRuntimeDiagnostics(1);
      expect(diagnostic).toMatchObject({
        ruleId: "doctor/runtime/framework-diagnostic",
        severity: "warn",
        confidence: "runtime-backed",
        file: join(root, "entry.ts"),
        range: { line: 7, column: 10 },
        sources: [`${join(root, "entry.ts")}:7:10`],
      });
      expect(diagnostic!.message).toContain("NUXT_E3004");
      expect(diagnostic!.message).toContain("a different handler");
      expect(diagnostic!.suggestion).toContain("Use a unique key");
      expect(diagnostic!.suggestion).toContain("https://nuxt.com/docs/4.x/errors/e3004");
    } finally {
      client.close();
    }
  });
});

test("a report without a call site Doctor can map stays at the project root with partial location evidence", async () => {
  await withServer(async (server, root) => {
    await vi.waitFor(() => expect(doctorRuns).toHaveLength(1), { timeout: 15_000 });
    const client = await connectClient(server);
    try {
      client.send({
        name: "NUXT_E4007",
        why: "Your project has layouts but the `<NuxtLayout />` component has not been used.",
        fix: "Add `<NuxtLayout />` to `app.vue`.",
      });
      client.send(asyncDataReport(`${origin(server)}/missing.ts:3:1`));
      const diagnostics = await waitForRuntimeDiagnostics(2);
      for (const diagnostic of diagnostics) {
        expect(diagnostic.file).toBe(root);
        expect(diagnostic.range).toBeUndefined();
        expect(diagnostic.evidence?.map((item) => item.summary).join("\n")).toMatch(
          /did not map|no call site/,
        );
      }
      const unmapped = diagnostics.find((diagnostic) => diagnostic.message.includes("NUXT_E3004"));
      expect(unmapped?.evidence?.map((item) => item.summary).join("\n")).toContain(
        "/missing.ts:3:1",
      );
    } finally {
      client.close();
    }
  });
});

test("malformed nostics payloads report nothing", async () => {
  await withServer(async (server) => {
    await vi.waitFor(() => expect(doctorRuns).toHaveLength(1), { timeout: 15_000 });
    const client = await connectClient(server);
    try {
      for (const payload of [
        undefined,
        "NUXT_E3004",
        { why: "missing name" },
        { name: 3004, why: "numeric name" },
        { name: "NUXT_E3004" },
        { name: "NUXT_E3004", why: "bad sources", sources: "entry.ts:1:1" },
        { name: "NUXT_E3004", why: "bad fix", fix: 1 },
        { name: "not a code", why: "spaces in the name" },
      ])
        client.send(payload);
      client.send({
        name: "NUXT_E4011",
        why: "Your project has pages but `<NuxtPage />` is unused.",
      });
      const [diagnostic] = await waitForRuntimeDiagnostics(1);
      expect(diagnostic!.message).toContain("NUXT_E4011");
    } finally {
      client.close();
    }
  });
});

test("a repeated nostics report is reported once", async () => {
  await withServer(async (server) => {
    await vi.waitFor(() => expect(doctorRuns).toHaveLength(1), { timeout: 15_000 });
    const { line, column } = await servedPosition(server, "/entry.ts", "useAsyncData(");
    const client = await connectClient(server);
    try {
      for (const timestamp of [1700000000001, 1700000000002, 1700000000003])
        client.send(asyncDataReport(`${origin(server)}/entry.ts?t=${timestamp}:${line}:${column}`));
      client.send({
        name: "NUXT_E4011",
        why: "Your project has pages but `<NuxtPage />` is unused.",
      });
      const diagnostics = await waitForRuntimeDiagnostics(2);
      expect(diagnostics.map((diagnostic) => diagnostic.message.split(":")[0]).sort()).toEqual([
        "NUXT_E3004",
        "NUXT_E4011",
      ]);
    } finally {
      client.close();
    }
  });
});

test("saving the reported file drops its runtime report until the runtime reports it again", async () => {
  await withServer(async (server, root) => {
    await vi.waitFor(() => expect(doctorRuns).toHaveLength(1), { timeout: 15_000 });
    const { line, column } = await servedPosition(server, "/entry.ts", "useAsyncData(");
    const client = await connectClient(server);
    try {
      client.send(asyncDataReport(`${origin(server)}/entry.ts:${line}:${column}`));
      await waitForRuntimeDiagnostics(1);
      server.watcher.emit("change", join(root, "entry.ts"));
      await waitForRuntimeDiagnostics(0);
    } finally {
      client.close();
    }
  });
});

test("an old browser call site is not traced through a replacement transform", async () => {
  await withLocalReports(async (server, root, send) => {
    const previous = await servedPosition(server, "/entry.ts", "useAsyncData(");
    const module = (await server.environments.client.moduleGraph.getModuleByUrl("/entry.ts"))!;
    const file = join(root, "entry.ts");
    await writeFile(file, `\n\n${entry.replace("useAsyncData", "replacement")}`);
    server.watcher.emit("change", file);
    await vi.waitFor(() => expect(module.lastHMRTimestamp).toBeGreaterThan(0));
    const refreshed = `/entry.ts?t=${module.lastHMRTimestamp}`;
    const current = await servedPosition(server, refreshed, "replacement(");
    expect(current).toEqual(previous);
    send(asyncDataReport(`/entry.ts:${previous.line}:${previous.column}`));
    const [stale] = await waitForRuntimeDiagnostics(1);
    expect(stale).toMatchObject({ file });
    expect(stale!.range).toBeUndefined();
    expect(stale!.evidence?.some(({ summary }) => summary.includes("Partial location:"))).toBe(
      true,
    );

    send(asyncDataReport(`${refreshed}:${current.line}:${current.column}`));
    const diagnostics = await waitForRuntimeDiagnostics(2);
    expect(diagnostics.find(({ range }) => range)).toMatchObject({
      file,
      range: { line: 9, column: 10 },
    });
  });
});

test("non-positive or unsafe generated coordinates remain partial evidence", async () => {
  await withLocalReports(async (server, root, send) => {
    await servedPosition(server, "/entry.ts", "useAsyncData(");
    for (const coordinates of ["1:0", "0:1", "1:9007199254740992"])
      send(asyncDataReport(`/entry.ts:${coordinates}`));
    const diagnostics = await waitForRuntimeDiagnostics(3);
    expect(diagnostics.every(({ file, range }) => file === join(root, "entry.ts") && !range)).toBe(
      true,
    );
  });
});

test("distinct generated sites in an unmapped module survive successive serve deltas", async () => {
  await withLocalReports(async (server, root, send) => {
    const file = join(root, "plain.js");
    await writeFile(file, "export function load() {\n  warn();\n  warn();\n}\n");
    await servedPosition(server, "/plain.js", "warn(");
    send(asyncDataReport(`/plain.js:2:3`));
    const [first] = await waitForRuntimeDiagnostics(1);
    expect(first).toMatchObject({ file });
    expect(first!.range).toBeUndefined();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));

    send(asyncDataReport(`/plain.js?t=1700000000001:2:3`));
    send(asyncDataReport(`/plain.js:3:3`));
    const diagnostics = await waitForRuntimeDiagnostics(2);
    expect(diagnostics.every((diagnostic) => diagnostic.file === file && !diagnostic.range)).toBe(
      true,
    );
    expect(new Set(diagnostics.map(({ fingerprint }) => fingerprint)).size).toBe(2);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("1 new Diagnostic"));
  });
});

test("a burst of reports decodes an unchanged source map once and follows every map change", async () => {
  const mapped = (file: string, line: number) => ({
    version: 3,
    names: [],
    sources: [file],
    // Generated lines 1 and 2 map to source lines `line` and `line + 1`.
    mappings: `${line === 1 ? "AAAA" : "AACA"};AACA`,
  });
  const first = mapped("/app/a.vue", 1);
  let decodes = 0;
  // `TraceMap` reads the version once, when it is constructed.
  Object.defineProperty(first, "version", { get: () => (decodes++, 3) });
  const modules = new Map(
    [first, mapped("/app/b.vue", 1), { ...mapped("/app/broken.vue", 1), sources: null }].map(
      (map, index) => {
        const file = ["/app/a.vue", "/app/b.vue", "/app/broken.vue"][index]!;
        return [
          file.replace("/app", ""),
          { file, lastHMRTimestamp: 0, lastInvalidationTimestamp: 0, transformResult: { map } },
        ] as const;
      },
    ),
  );
  let send: ((payload: unknown) => void) | undefined;
  const server = {
    config: { base: "/" },
    ws: { on: (_event: string, callback: typeof send) => (send = callback) },
    environments: {
      client: { moduleGraph: { getModuleByUrl: async (url: string) => modules.get(url) } },
    },
    // Only the parts of the dev server that a report reads.
  } as unknown as ViteDevServer;
  const reports = new RuntimeDiagnosticReports(
    server,
    (file) => file,
    () => {},
  );
  reports.listen();
  const locations = async (...sources: string[]) => {
    const known = reports.list().length;
    for (const source of sources) send!(asyncDataReport(source));
    await new Promise((resolve) => setImmediate(resolve));
    return reports
      .list()
      .slice(known)
      .map(({ location }) => location);
  };

  expect(await locations("/a.vue:2:1", "/a.vue:1:1", "/a.vue:2:1")).toEqual([
    { file: "/app/a.vue", line: 2, column: 1 },
    { file: "/app/a.vue", line: 1, column: 1 },
  ]);
  expect(decodes).toBe(1);

  await locations("/b.vue:1:1", "/a.vue:1:2", "/b.vue:1:2", "/a.vue:2:2");
  expect(decodes).toBe(1);

  expect(await locations("/b.vue:2:1", "/broken.vue:2:1", "/broken.vue:1:1")).toEqual([
    { file: "/app/b.vue", line: 2, column: 1 },
    { file: "/app/broken.vue" },
    { file: "/app/broken.vue" },
  ]);

  await locations("/a.vue:1:1");
  first.mappings = mapped("/app/a.vue", 2).mappings;
  expect(await locations("/b.vue:1:3", "/a.vue:2:1", "/b.vue:2:3", "/a.vue:1:3")).toEqual([
    { file: "/app/a.vue", line: 3, column: 1 },
  ]);
  expect(decodes).toBe(2);
  first.sources[0] = "/app/other.vue";
  expect(await locations("/a.vue:2:1")).toEqual([{ file: "/app/a.vue" }]);
});

/** Reports held at 200, from modules whose source map counts how often it is decoded. */
function reportsAtCapacity() {
  let decodes = 0;
  let lookup = Promise.resolve();
  const mapped = (file: string) => {
    const map = { names: [], sources: [file], mappings: "AAAA;AACA" };
    // `TraceMap` reads the version once, when it is constructed.
    Object.defineProperty(map, "version", { get: () => (decodes++, 3) });
    return { file, lastHMRTimestamp: 0, lastInvalidationTimestamp: 0, transformResult: { map } };
  };
  const modules = new Map(["a", "b"].map((name) => [`/${name}.vue`, mapped(`/app/${name}.vue`)]));
  let send: ((payload: unknown) => void) | undefined;
  const server = {
    config: { base: "/" },
    ws: { on: (_event: string, callback: typeof send) => (send = callback), off() {} },
    environments: {
      client: {
        moduleGraph: {
          getModuleByUrl: (url: string) => lookup.then(() => modules.get(url)),
          getModulesByFile: () => [],
        },
      },
    },
    // Only the parts of the dev server that a report reads.
  } as unknown as ViteDevServer;
  const reported = vi.fn();
  const reports = new RuntimeDiagnosticReports(server, (file) => file, reported);
  reports.listen();
  const warning = (file: string, why: string) =>
    send!({ name: "NUXT_E3004", why, sources: [`/${file}.vue:2:1`] });
  // `a` holds one report and `b` the other 199.
  warning("a", "a");
  for (let index = 0; index < 199; index++) warning("b", `b ${index}`);
  return {
    reports,
    reported,
    warning,
    decodes: () => decodes,
    /** Holds every module lookup until the returned function is called. */
    delayLookups: () => {
      const delay = Promise.withResolvers<void>();
      lookup = delay.promise;
      return delay.resolve;
    },
  };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("reports past the limit decode no source map, and a save makes room again", async () => {
  const { reports, reported, warning, decodes } = reportsAtCapacity();
  // The burst is over the limit before the first lookup resolves.
  for (let index = 0; index < 50; index++) warning(index % 2 ? "a" : "b", `extra ${index}`);
  await settled();
  const kept = reports.list();
  expect(kept).toHaveLength(200);
  expect(decodes()).toBe(2);

  for (let index = 0; index < 50; index++) warning(index % 2 ? "a" : "b", `later ${index}`);
  await settled();
  expect(reports.list()).toEqual(kept);
  expect(decodes()).toBe(2);
  expect(reported).toHaveBeenCalledTimes(200);

  expect(reports.forget("/app/a.vue")).toBe(true);
  warning("a", "after the save");
  warning("b", "over the limit again");
  await settled();
  expect(reports.list().at(-1)).toMatchObject({
    why: "after the save",
    location: { file: "/app/a.vue", line: 2, column: 1 },
  });
  expect(reports.list()).toHaveLength(200);
});

test("a report whose lookup is pending at the limit takes the room a save makes", async () => {
  const { reports, warning, delayLookups } = reportsAtCapacity();
  await settled();
  const resume = delayLookups();
  warning("b", "pending 1");
  warning("b", "pending 2");
  reports.forget("/app/a.vue");
  expect(reports.list()).toHaveLength(199);
  resume();
  await settled();
  expect(reports.list()).toHaveLength(200);
  expect(reports.list().at(-1)).toMatchObject({
    why: "pending 1",
    location: { file: "/app/b.vue", line: 2, column: 1 },
  });
});

test("a report whose lookup is pending when the dev server closes is dropped", async () => {
  const { reports, reported, warning, delayLookups } = reportsAtCapacity();
  await settled();
  reports.forget("/app/a.vue");
  const resume = delayLookups();
  warning("a", "pending");
  reports.close();
  resume();
  await settled();
  expect(reports.list()).toHaveLength(199);
  expect(reported).toHaveBeenCalledTimes(200);
});
