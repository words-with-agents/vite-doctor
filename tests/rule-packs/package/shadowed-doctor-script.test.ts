import { join } from "pathe";
import { expect, test } from "vite-plus/test";
import { runViteDoctor } from "../../../src/doctor.js";
import { diagnose, withPackage } from "./fixture.js";

const RULE = "package/no-shadowed-doctor-script";
const scripts = { doctor: "vite-doctor . --extends auto" };

async function shadowed(manifest: object, files: Record<string, string> = {}) {
  const diagnostics = await diagnose(manifest, files);
  return diagnostics.filter((diagnostic) => diagnostic.ruleId === RULE);
}

test("reports a doctor script in a pnpm project at the script, with the built-in it loses to", async () => {
  const manifest = { scripts };
  await withPackage(manifest, { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, async (root) => {
    const result = await runViteDoctor({
      root,
      framework: "vite",
      cache: false,
      extends: ["package/recommended"],
    });
    const diagnostics = result.diagnostics.filter((d) => d.ruleId === RULE);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic).toMatchObject({
      code: "PKG0010",
      file: join(root, "package.json"),
      confidence: "heuristic-medium",
    });
    expect(diagnostic!.message).toContain("`pnpm doctor` runs pnpm's built-in");
    expect(diagnostic!.message).toContain("pnpm-lock.yaml");
    const text = JSON.stringify({ name: "example-library", ...manifest });
    expect(text.slice(diagnostic!.range!.start, diagnostic!.range!.end)).toBe(
      '"doctor":"vite-doctor . --extends auto"',
    );
  });
});

test.each([
  ["a pnpm lockfile", {}, { "pnpm-lock.yaml": "" }],
  ["a package-lock.json", {}, { "package-lock.json": "{}" }],
  ["a packageManager field", { packageManager: "pnpm@11.20.0" }, {}],
  ["the first pnpm pin with doctor", { packageManager: "pnpm@7.14.0" }, {}],
  ["the restored pnpm doctor", { packageManager: "pnpm@11.14.0+sha512.abc" }, {}],
  ["an npm packageManager field", { packageManager: "npm@11.0.0" }, {}],
])("reports through %s", async (_name, extra, files) => {
  expect(await shadowed({ scripts, ...extra }, files)).toMatchObject([{ code: "PKG0010" }]);
});

test.each([
  ["a bun lockfile", {}, { "bun.lock": "" }],
  ["a binary bun lockfile", {}, { "bun.lockb": "" }],
  ["a yarn lockfile", {}, { "yarn.lock": "" }],
  ["a bun packageManager field", { packageManager: "bun@1.2.0" }, {}],
  [
    "a packageManager field over a pnpm lockfile",
    { packageManager: "bun@1.2.0" },
    { "pnpm-lock.yaml": "" },
  ],
  ["no declared package manager", {}, {}],
  ["lockfiles of two managers", {}, { "pnpm-lock.yaml": "", "package-lock.json": "{}" }],
  ["an unknown packageManager field", { packageManager: "vlt@1.0.0" }, { "pnpm-lock.yaml": "" }],
  ["an unreadable packageManager field", { packageManager: false }, { "pnpm-lock.yaml": "" }],
  ["an older pnpm pin", { packageManager: "pnpm@6.35.1" }, { "pnpm-lock.yaml": "" }],
  ["a pnpm pin before doctor returned", { packageManager: "pnpm@11.13.0" }, {}],
])("stays silent with %s", async (_name, extra, files) => {
  expect(await shadowed({ scripts, ...extra }, files)).toEqual([]);
});

test("stays silent when the script is named so no built-in shadows it", async () => {
  expect(
    await shadowed({ scripts: { "check:doctor": "vite-doctor ." } }, { "pnpm-lock.yaml": "" }),
  ).toEqual([]);
});

test("reads a valid doctor script despite a non-string sibling", async () => {
  expect(
    await shadowed({ packageManager: "npm@11.0.0", scripts: { ...scripts, other: false } }),
  ).toMatchObject([{ code: "PKG0010" }]);
});

test.each([
  [
    "pnpm",
    { packageManager: "pnpm@11.20.0" },
    { "pnpm-workspace.yaml": "packages:\n  - packages/*\n  - '!packages/excluded'\n" },
  ],
  ["npm", { packageManager: "npm@11.0.0", workspaces: ["packages/*", "!/packages/excluded"] }, {}],
])("inherits a %s workspace declaration only for its members", async (_name, manifest, files) => {
  const member = JSON.stringify({ private: true, scripts });
  await withPackage(
    { ...manifest, scripts },
    {
      ...files,
      "packages/app/package.json": member,
      "packages/sibling/package.json": member,
      "packages/excluded/package.json": member,
      "examples/standalone/package.json": member,
    },
    async (root) => {
      for (const [directory, expected] of [
        ["packages/app", [join(root, "packages/app/package.json")]],
        ["packages/excluded", []],
        ["examples/standalone", []],
      ] as const) {
        const result = await runViteDoctor({
          root: join(root, directory),
          framework: "vite",
          cache: false,
          extends: ["package/recommended"],
        });
        expect(result.diagnostics.filter((d) => d.ruleId === RULE).map((d) => d.file)).toEqual(
          expected,
        );
      }
    },
  );
});

test.each([
  [
    "does not cross a nearer pnpm workspace marker",
    { packageManager: "pnpm@11.20.0" },
    {
      "pnpm-workspace.yaml": "packages: ['team/apps/*']\n",
      "team/pnpm-workspace.yaml": "packages: ['libs/*']\n",
      "team/package.json": JSON.stringify({ packageManager: "pnpm@11.13.1" }),
    },
    "team/apps/app",
    false,
  ],
  [
    "does not treat a settings-only pnpm workspace as including every package",
    { packageManager: "pnpm@11.20.0" },
    { "pnpm-workspace.yaml": "sharedWorkspaceLockfile: true\n", "packages/app/bun.lock": "" },
    "packages/app",
    false,
  ],
  [
    "uses npm workspace patterns even alongside a pnpm marker",
    { packageManager: "npm@11.0.0", workspaces: ["packages/*"] },
    { "pnpm-workspace.yaml": "packages: ['other/*']\n" },
    "packages/app",
    true,
  ],
  [
    "does not use npm workspace patterns to inherit pnpm evidence",
    { packageManager: "pnpm@11.20.0", workspaces: ["packages/*"] },
    {},
    "packages/app",
    false,
  ],
  [
    "lets a later npm pattern cancel an earlier exclusion",
    { packageManager: "npm@11.0.0", workspaces: ["packages/*", "!packages/app", "/packages/app"] },
    {},
    "packages/app",
    true,
  ],
  [
    "keeps an npm exclusion when a later broader pattern does not cancel it",
    { packageManager: "npm@11.0.0", workspaces: ["!packages/app", "packages/*"] },
    {},
    "packages/app",
    false,
  ],
] as const)("%s", async (_name, manifest, files, directory, expected) => {
  await withPackage(
    manifest,
    { ...files, [`${directory}/package.json`]: JSON.stringify({ scripts }) },
    async (root) => {
      const result = await runViteDoctor({
        root: join(root, directory),
        framework: "vite",
        cache: false,
        extends: ["package/recommended"],
      });
      expect(result.diagnostics.filter((d) => d.ruleId === RULE).map((d) => d.file)).toEqual(
        expected ? [join(root, directory, "package.json")] : [],
      );
    },
  );
});

test("reports private packages and reads the root's package manager from a workspace package", async () => {
  await withPackage(
    { private: true, packageManager: "pnpm@11.20.0" },
    {
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/app/package.json": JSON.stringify({ name: "app", private: true, scripts }),
      "packages/lib/package.json": JSON.stringify({
        name: "lib",
        scripts: { doctor: "vite-doctor ." },
      }),
      "packages/other/package.json": JSON.stringify({ name: "other", scripts: { test: "vitest" } }),
    },
    async (root) => {
      const result = await runViteDoctor({
        root,
        framework: "vite",
        cache: false,
        extends: ["package/recommended"],
      });
      expect(
        result.diagnostics
          .filter((d) => d.ruleId === RULE)
          .map((d) => d.file)
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual([join(root, "packages/app/package.json"), join(root, "packages/lib/package.json")]);
    },
  );
});
