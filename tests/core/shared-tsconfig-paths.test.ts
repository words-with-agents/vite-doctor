import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "pathe";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createRule, runDoctor, type ImportGraph } from "../../src/core/index.ts";
import { installProjectTypeScript } from "../project-typescript.ts";
import { fixtureExtension } from "./fixture-extension.ts";

const baseReads = vi.hoisted(() => vi.fn());
const parsed = vi.hoisted(() => [] as string[]);
vi.mock("../../src/core/internal/typescript-config.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/core/internal/typescript-config.ts")>();
  return {
    ...original,
    parseTypeConfig: (...args: Parameters<typeof original.parseTypeConfig>) => {
      parsed.push(args[1]);
      const host = args[2];
      args[2] = {
        ...host,
        readFile(file) {
          if (file.endsWith("/base.json")) baseReads();
          return host.readFile(file);
        },
      };
      return original.parseTypeConfig(...args);
    },
  };
});

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "doctor-shared-tsconfig-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

const tsconfig = (target: string, extra = {}) =>
  JSON.stringify({ ...extra, compilerOptions: { paths: { "@/*": [target] } } });

// `one` and `two` use the root tsconfig, `own` has its own.
const workspace = {
  "package.json": JSON.stringify({ private: true, devDependencies: { vite: "^8.0.0" } }),
  "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
  "vite.config.ts": "export default { resolve: { tsconfigPaths: true } };",
  "tsconfig.json": tsconfig("./lib/*"),
  "lib/value.ts": "export {};",
  "next/value.ts": "export {};",
  ...Object.fromEntries(
    ["one", "two", "own"].flatMap((name) => [
      [`packages/${name}/package.json`, JSON.stringify({ name: `@demo/${name}` })],
      [`packages/${name}/src/entry.ts`, 'import "./main";'],
      [`packages/${name}/src/main.ts`, 'import "@/value";'],
      [`packages/${name}/src/other.ts`, 'import "@/value";'],
    ]),
  ),
  "packages/own/tsconfig.json": tsconfig("./src/*"),
  "packages/own/src/value.ts": "export {};",
};

// The run and the capturing rule each build a graph.
const onePerGraph = ["packages/own/tsconfig.json", "tsconfig.json"].flatMap((file) => [file, file]);

async function run() {
  parsed.length = 0;
  let graph: ImportGraph | undefined;
  const rule = createRule({
    meta: {
      id: "test/import-graph",
      title: "Capture the import graph",
      category: "architecture",
      severity: "info",
      execution: "workspace",
      cacheScope: "none",
    },
    create: (ctx) => ({
      async onWorkspaceEnd() {
        graph = await ctx.inventory.importGraph();
      },
    }),
  });
  const { project } = await runDoctor({
    root,
    framework: "vite",
    cache: false,
    extensions: [fixtureExtension("fixture", rule)],
  });
  const targets = Object.fromEntries(
    graph!.edges
      .filter((edge) => edge.specifier === "@/value")
      .map((edge) => [relative(root, edge.from), edge.to && relative(root, edge.to)]),
  );
  return {
    main: ["one", "two", "own"].map((name) => targets[`packages/${name}/src/main.ts`]),
    parsed: parsed.map((file) => relative(root, file)).sort(),
    gaps: project.evidenceGaps?.find((gap) => gap.source === "vite-doctor/typescript")?.files,
  };
}

test("packages share one parse of the root tsconfig, and the next run reads it again", async () => {
  installProjectTypeScript(root);
  write(workspace);
  expect(await run()).toEqual({
    main: ["lib/value.ts", "lib/value.ts", "packages/own/src/value.ts"],
    parsed: onePerGraph,
    gaps: undefined,
  });
  write({ "tsconfig.json": tsconfig("./next/*") });
  expect((await run()).main).toEqual([
    "next/value.ts",
    "next/value.ts",
    "packages/own/src/value.ts",
  ]);
});

test("an unreadable root tsconfig leaves every package that uses it unresolved", async () => {
  installProjectTypeScript(root);
  write({ ...workspace, "tsconfig.json": tsconfig("./lib/*", { extends: "./missing.json" }) });
  expect(await run()).toEqual({
    main: [undefined, undefined, "packages/own/src/value.ts"],
    parsed: onePerGraph,
    gaps: undefined,
  });
});

test("a package Vite alias wins without hiding the shared tsconfig from the others", async () => {
  installProjectTypeScript(root);
  write({
    ...workspace,
    "packages/one/vite.config.ts": `import { resolve } from "node:path";
export default { resolve: { alias: { "@": resolve(__dirname, "../../next") } } };`,
  });
  expect((await run()).main).toEqual([
    "next/value.ts",
    "lib/value.ts",
    "packages/own/src/value.ts",
  ]);
});

test("without TypeScript, the first aliased file of every package is an evidence gap", async () => {
  write(workspace);
  expect(await run()).toEqual({
    main: [undefined, undefined, undefined],
    parsed: [],
    gaps: ["one", "own", "two"].map((name) => `packages/${name}/src/main.ts`),
  });
});

test("packages extending one base share its parse within each graph", async () => {
  installProjectTypeScript(root);
  const child = JSON.stringify({ extends: "../../base.json" });
  write({
    ...workspace,
    "packages/one/tsconfig.json": child,
    "packages/two/tsconfig.json": child,
    "base.json": tsconfig("./lib/*"),
  });
  baseReads.mockClear();
  expect((await run()).main).toEqual(["lib/value.ts", "lib/value.ts", "packages/own/src/value.ts"]);
  expect(baseReads).toHaveBeenCalledTimes(2);
  write({ "base.json": tsconfig("./next/*") });
  expect((await run()).main).toEqual([
    "next/value.ts",
    "next/value.ts",
    "packages/own/src/value.ts",
  ]);
  write({ "base.json": tsconfig("./lib/*", { extends: "./missing.json" }) });
  expect((await run()).main).toEqual([undefined, undefined, "packages/own/src/value.ts"]);
});
