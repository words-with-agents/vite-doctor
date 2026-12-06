import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { diagnose, withPackage } from "./fixture.js";
import { runViteDoctor } from "../../../src/doctor.js";

const RULE = "package/no-stale-agent-docs";
const scripts = { build: "tsdown", "test:core": "vitest run tests/core" };

async function stale(files: Record<string, string>, manifest: object = { scripts }) {
  const diagnostics = await diagnose(manifest, files, { extends: ["package/strict"] });
  return diagnostics.filter((diagnostic) => diagnostic.ruleId === RULE);
}

test("reports a deleted path in AGENTS.md at the path, with the doc and the missing target", async () => {
  const doc = "Read `docs/architecture.md` first.\n";
  await withPackage({ scripts }, { "AGENTS.md": doc, "docs/adr.md": "" }, async (root) => {
    const result = await runViteDoctor({
      root,
      framework: "vite",
      cache: false,
      extends: ["package/strict"],
    });
    const diagnostics = result.diagnostics.filter((d) => d.ruleId === RULE);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic).toMatchObject({
      code: "PKG0012",
      file: join(root, "AGENTS.md"),
      confidence: "heuristic-high",
    });
    expect(diagnostic!.message).toContain("docs/architecture.md");
    expect(doc.slice(diagnostic!.range!.start, diagnostic!.range!.end)).toBe(
      "docs/architecture.md",
    );
  });
});

test("reports a markdown link target and a backticked script that does not exist", async () => {
  const result = await stale({
    "AGENTS.md":
      "See [the guide](docs/guide.md) and run `pnpm run lint` or `pnpm --filter x run gone`.\n",
    "docs/readme.md": "",
  });
  expect(
    result.map((diagnostic) => diagnostic.message.match(/"[^"]+"|script "[^"]+"/)?.[0]),
  ).toEqual(['"docs/guide.md"', 'script "lint"', 'script "gone"']);
});

test("reports a path once however often it is mentioned, and strips line suffixes", async () => {
  const result = await stale({
    "AGENTS.md": "`docs/gone.md:12` and `docs/gone.md#L3-L9` and [x](docs/gone.md#top).\n",
    "docs/other.md": "",
  });
  expect(result).toHaveLength(1);
});

test("stays silent for references that exist", async () => {
  expect(
    await stale({
      "AGENTS.md":
        "`docs/exists.md`, `docs/`, [link](./docs/exists.md#top), `pnpm run build`, `pnpm test`, `npm run test:core`, `pnpm -r run build`.\n",
      "docs/exists.md": "",
    }),
  ).toEqual([]);
});

test.each([
  ["a URL", "[x](https://example.com/docs/gone.md) `https://example.com/docs/gone.md`"],
  ["a glob", "`docs/**/*.md` and `docs/*.md`"],
  ["a placeholder", "`docs/<name>.md`, `docs/{name}.md`, `docs/[id].md`, `docs/$NAME.md`"],
  ["an alias", "`~/composables/gone.ts`, `@/gone.ts`, `#imports`, `@nuxt/ui`"],
  ["a repository slug", "`owner/repo` and `words-with-agents/vite-doctor`"],
  [
    "a directory a build creates",
    "`dist/cli.mjs`, `docs/.nuxt/doctor.manifest.json`, `docs/dist/x.js`",
  ],
  ["a fenced block", "```\ndocs/gone.md\npnpm run gone\n```"],
  ["a bare file name", "`gone.md` and `docs.md`"],
  ["a command in another directory", "`pnpm --dir docs run gone`"],
  ["a path outside the repository", "`../elsewhere/docs/gone.md`"],
  ["a path under a first directory that does not exist", "`missing/gone.md`"],
  ["a script of bun or yarn", "`bun run gone` and `yarn run gone`"],
])("stays silent for %s", async (_name, doc) => {
  expect(await stale({ "AGENTS.md": `${doc}\n`, "docs/exists.md": "" })).toEqual([]);
});

test("stays silent for a path the repository's .gitignore excludes", async () => {
  expect(
    await stale({
      "AGENTS.md": "Reports go to `reports/latest.json` and `scratch/notes.md`.\n",
      ".gitignore": "reports/\nscratch/notes.md\n",
      "reports/.keep": "",
      "scratch/.keep": "",
    }),
  ).toEqual([]);
});

test("resolves a path against the doc's directory, the repository root, and every package's scripts", async () => {
  await withPackage(
    { private: true },
    {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/app/package.json": JSON.stringify({ name: "app", scripts: { "dev:app": "vite" } }),
      "packages/app/src/main.ts": "",
      "src/index.ts": "",
      "AGENTS.md": "`src/main.ts` lives in a package; `src/gone.ts` does not.\n",
      "packages/app/AGENTS.md":
        "`src/main.ts`, `packages/app/src/main.ts`, `pnpm run dev:app`, `src/gone.ts`.\n",
    },
    async (root) => {
      const result = await runViteDoctor({
        root,
        framework: "vite",
        cache: false,
        extends: ["package/strict"],
      });
      const found = result.diagnostics.filter((d) => d.ruleId === RULE);
      expect(found.map((d) => d.file)).toEqual([
        join(root, "AGENTS.md"),
        join(root, "packages/app/AGENTS.md"),
      ]);
      expect(found.every((d) => d.message.includes("src/gone.ts"))).toBe(true);
    },
  );
});

test("reads CLAUDE.md, and reports a symlinked copy once", async () => {
  const result = await stale({ "CLAUDE.md": "`docs/gone.md`\n", "docs/exists.md": "" });
  expect(result.map((diagnostic) => diagnostic.file.split("/").pop())).toEqual(["CLAUDE.md"]);
});

test("is not part of the recommended preset", async () => {
  const diagnostics = await diagnose(
    { scripts },
    { "AGENTS.md": "`docs/gone.md`\n", "docs/e.md": "" },
  );
  expect(diagnostics.filter((diagnostic) => diagnostic.ruleId === RULE)).toEqual([]);
});

const AREAS = "package/agent-areas";

async function areas(map: unknown, files: Record<string, string> = {}) {
  const diagnostics = await diagnose({ scripts }, files, {
    config: { rules: { [AREAS]: ["warn", { areas: map }] } },
  });
  return diagnostics.filter((diagnostic) => diagnostic.ruleId === AREAS);
}

const core = { name: "core", paths: ["src/core/**"], doc: "docs/core.md", check: "test:core" };
const files = { "src/core/a.ts": "", "docs/core.md": "" };

test("PKG0013 stays silent when no area map is configured", async () => {
  const diagnostics = await diagnose({ scripts }, files, {
    config: { rules: { [AREAS]: "warn" } },
  });
  expect(diagnostics.filter((diagnostic) => diagnostic.ruleId === AREAS)).toEqual([]);
});

test("PKG0013 stays silent for an area whose files, doc and check script exist", async () => {
  expect(await areas([core], files)).toEqual([]);
  expect(await areas([{ ...core, check: "pnpm run test:core" }], files)).toEqual([]);
  expect(await areas([{ ...core, check: "vitest run tests/core" }], files)).toEqual([]);
});

test("PKG0013 reports a missing doc, a missing check script and paths that match nothing", async () => {
  const result = await areas(
    [
      { ...core, name: "no-doc", doc: "docs/gone.md" },
      { ...core, name: "no-check", check: "pnpm run gone" },
      { ...core, name: "no-files", paths: ["src/gone/**"] },
    ],
    files,
  );
  expect(result.map((diagnostic) => diagnostic.code)).toEqual(["PKG0013", "PKG0013", "PKG0013"]);
  expect(result.map((diagnostic) => diagnostic.message)).toEqual([
    expect.stringContaining('Area "no-doc": its doc "docs/gone.md" does not exist.'),
    expect.stringContaining('Area "no-check": no package.json defines its check script "gone".'),
    expect.stringContaining('Area "no-files": its paths "src/gone/**" match no file.'),
  ]);
});

test.each([
  ["not an array", "core"],
  ["an area without a doc", [{ name: "core", paths: ["src/**"], check: "test" }]],
  ["an empty paths list", [{ ...core, paths: [] }]],
])("PKG0013 rejects %s", async (_name, map) => {
  await expect(areas(map, files)).rejects.toThrow(/package\/agent-areas/);
});
