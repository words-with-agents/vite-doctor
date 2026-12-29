import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { diagnose, withPackage } from "./fixture.js";
import { runViteDoctor } from "../../../src/doctor.js";
import type { RuleContext } from "../../../src/core/primitives.js";
import { docReferences, missingPaths } from "../../../src/rule-packs/package/agent-docs.js";

const RULE = "package/no-stale-agent-docs";
const scripts = { build: "tsdown", "test:core": "vitest run tests/core" };
const escapedQuoteCommand = String.raw`echo "x\"; npm run phantom; y"`;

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

test("reports required references despite nearby example or creation wording", async () => {
  const result = await stale({
    "AGENTS.md": [
      "Run `pnpm run lint` before submitting a new PR.",
      "For example, `docs/optional.md` can be a draft. Read `docs/policy.md` first.",
      "To create a release, follow [the checklist](docs/checklist.md).",
      "Read `docs/rules.md` before adding examples.",
      "To prepare a new release:\n\n- Run `pnpm run publish`.",
    ].join("\n\n"),
    "docs/exists.md": "",
  });
  expect(result.map((diagnostic) => diagnostic.message)).toEqual([
    expect.stringContaining('script "lint"'),
    expect.stringContaining('"docs/policy.md"'),
    expect.stringContaining('"docs/checklist.md"'),
    expect.stringContaining('"docs/rules.md"'),
    expect.stringContaining('script "publish"'),
  ]);
});

test("reports required scripts that resemble optional commands or npm built-ins", async () => {
  const result = await stale({
    "AGENTS.md": [
      "`pnpm run env`, `npm run lint --if-present=false` and `pnpm run format --if-present`.",
      "`npm run typecheck -- --if-present=TRUE`.",
    ].join("\n"),
  });
  expect(result.map((diagnostic) => diagnostic.message)).toEqual([
    expect.stringContaining('script "env"'),
    expect.stringContaining('script "lint"'),
    expect.stringContaining('script "format"'),
    expect.stringContaining('script "typecheck"'),
  ]);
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
  ["a blockquoted fence", "> ```\n> `docs/gone.md`\n> ```"],
  ["a four-backtick fence around a three-backtick line", "````md\n```\n`docs/gone.md`\n```\n````"],
  ["a link inside a code span", "`[guide](docs/gone.md)`"],
  ["an optional script", "`npm run lint --if-present` and `pnpm --if-present run lint`"],
  [
    "npm's less common optional flag forms",
    "`npm run lint --if-present=TRUE` and `npm run format --no-if-present=false`",
  ],
  ["a built-in npm script", "`npm run env`"],
  [
    "a command named inside a quoted argument",
    "`pnpm run test:core -- --grep 'x; npm run example; y'`",
  ],
  ["a command named after an escaped quote", `\`${escapedQuoteCommand}\``],
  ["an example path", "For example, `docs/my-guide.md` or `docs/gone.md` in a new area."],
  ["an explicitly hypothetical command", "For example, run `pnpm run lint`."],
  ["a path to create", "Create a new file at [the guide path](docs/guide.md)."],
  ["a placeholder file name", "`docs/example-guide.md` and `docs/foo.md`"],
  ["an example list", "Such as:\n\n- `docs/gone.md`\n- `src/gone.ts`"],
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

test("looks in every package only for a path whose first directory exists", () => {
  const looked: string[] = [];
  const packages = ["a", "b", "c"].map((name) => ({ file: `/repo/packages/${name}/package.json` }));
  const ctx = {
    cache: { get: () => ({ root: "/repo", packages }) },
    fs: {
      readText: () => undefined,
      exists: (path: string) => {
        looked.push(path);
        return false;
      },
      stat: (path: string) => (path === "/repo/src" ? { isDirectory: () => true } : undefined),
    },
  } as unknown as RuleContext;
  const doc = { file: "/repo/AGENTS.md", text: "Rebase `origin/main`, then read `src/gone.ts`.\n" };

  const missing = missingPaths(ctx, doc, docReferences(doc.text));

  expect(missing.map((reference) => reference.target)).toEqual(["src/gone.ts"]);
  expect(looked).toEqual([
    "/repo/src/gone.ts",
    "/repo/packages/a/src/gone.ts",
    "/repo/packages/b/src/gone.ts",
    "/repo/packages/c/src/gone.ts",
  ]);
});

test("resolves a link against the doc's directory, not the workspace", async () => {
  await withPackage(
    { private: true },
    {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/a/package.json": JSON.stringify({ name: "a" }),
      "packages/a/docs/other.md": "",
      "packages/b/package.json": JSON.stringify({ name: "b" }),
      "packages/b/docs/guide.md": "",
      "packages/a/AGENTS.md": "[guide](docs/guide.md) and `docs/guide.md`.\n",
    },
    async (root) => {
      const result = await runViteDoctor({
        root,
        framework: "vite",
        cache: false,
        extends: ["package/strict"],
      });
      const found = result.diagnostics.filter((d) => d.ruleId === RULE);
      expect(found).toHaveLength(1);
      expect(found[0]!.range!.start).toBe("[guide](".length);
    },
  );
});

test("reports a package-local run on that package, not on the workspace doc", async () => {
  await withPackage(
    { private: true },
    {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/app/package.json": JSON.stringify({ name: "app", scripts }),
      "packages/app/docs/a.md": "",
      "packages/app/AGENTS.md": "`docs/gone.md`\n",
      "docs/b.md": "",
      "AGENTS.md": "`docs/gone.md`\n",
    },
    async (root) => {
      const result = await runViteDoctor({
        root: join(root, "packages/app"),
        framework: "vite",
        cache: false,
        extends: ["package/strict"],
      });
      const found = result.diagnostics.filter((d) => d.ruleId === RULE);
      expect(found.map((d) => d.file)).toEqual([join(root, "packages/app/AGENTS.md")]);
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

test.each([
  "npm run lint --if-present",
  "npm run lint --if-present=TRUE",
  "npm run lint --no-if-present=false",
  "pnpm --if-present run lint",
  "pnpm run --if-present lint",
  "npm run env",
  "echo 'x; npm run example; y'",
  escapedQuoteCommand,
])("PKG0013 stays silent for a check that requires no script: %s", async (check) => {
  expect(await areas([{ ...core, check }], files)).toEqual([]);
});

test("PKG0013 checks pnpm's env script against the manifest", async () => {
  const result = await areas([{ ...core, check: "pnpm run env" }], files);
  expect(result.map((diagnostic) => diagnostic.message)).toEqual([
    expect.stringContaining('no package.json defines its check script "env"'),
  ]);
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

test("PKG0013 counts a directory as neither a doc nor a file", async () => {
  const result = await areas([{ ...core, doc: "docs/guide" }], {
    ...files,
    "docs/guide/page.md": "",
  });
  expect(result.map((diagnostic) => diagnostic.message)).toEqual([
    expect.stringContaining('its doc "docs/guide" does not exist'),
  ]);
  // The glob still returns `src/core/nested`, a directory whose only content is a hidden file.
  const emptied = await areas([core], { "src/core/nested/.keep": "", "docs/core.md": "" });
  expect(emptied.map((diagnostic) => diagnostic.message)).toEqual([
    expect.stringContaining('its paths "src/core/**" match no file'),
  ]);
  expect(await areas([core], { "src/core/nested/a.ts": "", "docs/core.md": "" })).toEqual([]);
});

test("PKG0013 resolves a package-local area map in the selected package", async () => {
  await withPackage(
    { private: true },
    {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/app/package.json": JSON.stringify({ name: "app", scripts }),
      "packages/app/src/core/a.ts": "",
      "packages/app/docs/core.md": "",
      "packages/app/AGENTS.md": "No references.\n",
    },
    async (root) => {
      const run = (path: string) =>
        runViteDoctor({
          root: join(root, path),
          framework: "vite",
          cache: false,
          config: { rules: { [AREAS]: ["warn", { areas: [core] }] } },
        });
      const local = await run("packages/app");
      expect(local.diagnostics.filter((d) => d.ruleId === AREAS)).toEqual([]);
      const wrong = await run(".");
      expect(wrong.diagnostics.filter((d) => d.ruleId === AREAS)).toHaveLength(1);
    },
  );
});

test.each([
  ["not an array", "core"],
  ["an area without a doc", [{ name: "core", paths: ["src/**"], check: "test" }]],
  ["an empty paths list", [{ ...core, paths: [] }]],
])("PKG0013 rejects %s", async (_name, map) => {
  await expect(areas(map, files)).rejects.toThrow(/package\/agent-areas/);
});
